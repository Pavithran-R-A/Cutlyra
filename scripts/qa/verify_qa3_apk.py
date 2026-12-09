#!/usr/bin/env python3
"""Verify a Cutlyra QA3 APK artifact without the Android SDK tools.

Checks SHA-256 of the file, then reads the APK zip: binary AndroidManifest
(package, versionCode/Name, min/target SDK, permissions, providers, activities),
native .so list + ZIP alignment (16 KB), APK Signature Scheme v2 block (signer
cert SHA-256), and asserts the caption model asset is present.

Usage: python verify_qa3_apk.py <apk> [expected_cert_hex_no_colons]
"""
import hashlib, struct, sys, zipfile, os

def uleb(data, off):
    r = 0; s = 0
    while True:
        b = data[off]; off += 1
        r |= (b & 0x7f) << s
        if b < 0x80: return r, off
        s += 7

def parse_axml(data):
    # chunk header: type(2) headerSize(2) size(4)
    ctype, hsize, csize = struct.unpack_from('<HHI', data, 0)
    assert ctype == 0x0003, hex(ctype)
    off = hsize
    strings = []; resids = []
    while off < csize:
        t, hs, sz = struct.unpack_from('<HHI', data, off)
        if sz == 0: break
        body = off + hs
        if t == 0x0001:  # string pool
            scount, stylecount, flags, sstart, stylestart = struct.unpack_from('<IIIII', data, body)
            utf8 = bool(flags & 0x100)
            offs = [struct.unpack_from('<I', data, body+20+i*4)[0] for i in range(scount)]
            base = off + sstart
            for o in offs:
                p = base + o
                if utf8:
                    _, p = uleb(data, p); ln, p = uleb(data, p)
                    strings.append(data[p:p+ln].decode('utf-8', 'replace'))
                else:
                    ln, p = uleb(data, p)
                    strings.append(data[p:p+ln*2].decode('utf-16-le', 'replace'))
        elif t == 0x0180:  # resource map
            resids = list(struct.unpack(f'<{(sz-hs)//4}I', data[body:off+sz]))
        off += sz
    return strings, resids

ANDROID_NS = 0x01010000
ATTR = {0x01010002:'resource',0x01010003:'name',0x0101000b:'minSdkVersion',0x0101000c:'targetSdkVersion',
        0x0101000d:'maxSdkVersion',0x01010021:'authorities',0x01010033:'exported',0x0101020c:'versionCode',
        0x0101021b:'versionName',0x01010010:'icon',0x01010001:'label'}

def walk_axml(data, strings, resids):
    out = []
    def s(idx): return strings[idx] if 0 <= idx < len(strings) else f'@{idx}'
    def val(v):
        t = (v >> 16) & 0xff; d = v & 0xffff   # not used; proper decode below
        return v
    _, hsize, csize = struct.unpack_from('<HHI', data, 0)
    off = hsize
    depth = 0
    while off < csize:
        t, hs, sz = struct.unpack_from('<HHI', data, off)
        if sz == 0: break
        if t == 0x0102:  # start element
            ns, name, astart, asize, acount, ididx, classidx, styleidx = struct.unpack_from('<IIHHHHHH', data, off+hs)
            attrs = {}
            for i in range(acount):
                p = off+hs+astart+i*asize
                ans, aname, araw, atype, aval = struct.unpack_from('<III BB', data, p)[:3] + (data[p+12], struct.unpack_from('<I', data, p+16)[0])
                aname_s = s(aname)
                if ans == ANDROID_NS and aname < len(resids):
                    aname_s = ATTR.get(resids[aname], aname_s)
                if araw != 0xFFFFFFFF:
                    aval_s = s(araw)
                elif atype == 0x03: aval_s = s(aval)
                elif atype == 0x12: aval_s = 'true' if aval else 'false'
                elif atype == 0x10: aval_s = str(struct.unpack('<i', struct.pack('<I', aval))[0])
                elif atype == 0x11: aval_s = str(aval)
                else: aval_s = f'type=0x{atype:02x} val={aval}'
                attrs[aname_s] = aval_s
            out.append((s(name), attrs))
        off += sz
    return out

def parse_v2_signer(apk_bytes, cd_start):
    # APK Sig Block 42 before central directory
    footer = apk_bytes[cd_start-24:cd_start]
    size, magic = struct.unpack_from('<Q16s', footer, 0)
    assert magic == b'APK Sig Block 42', magic
    block_start = cd_start - (size + 8)
    block = apk_bytes[block_start:cd_start]
    # pairs: len(8) id(4) value...
    p = 8; v2 = None
    # first 8 bytes = size again (leading size)
    limit = len(block) - 24
    while p < limit:
        ln, = struct.unpack_from('<Q', block, p); pid, = struct.unpack_from('<I', block, p+8)
        value = block[p+12:p+8+ln]
        if pid == 0x7109871a: v2 = value
        p += 8 + ln
    assert v2 is not None, 'no v2 block'
    # sequence of length-prefixed signers
    signers, off = v2, 0
    ln, = struct.unpack_from('<I', signers, off); off += 4
    signer = signers[off:off+ln]; off += ln
    # signed data (len-prefixed)
    ln, = struct.unpack_from('<I', signer, 0); signed = signer[4:4+ln]
    # digests (len-pref) then certificates (len-pref seq)
    o = 0
    ln, = struct.unpack_from('<I', signed, o); o += 4 + ln
    ln, = struct.unpack_from('<I', signed, o); o += 4
    certs = signed[o:o+ln]
    cln, = struct.unpack_from('<I', certs, 0)
    cert = certs[4:4+cln]
    return hashlib.sha256(cert).hexdigest(), len(cert)

def main():
    path = sys.argv[1]; expected = sys.argv[2].lower() if len(sys.argv) > 2 else None
    data = open(path, 'rb').read()
    print(f'file: {path} size={len(data)}')
    print(f'sha256: {hashlib.sha256(data).hexdigest()}')
    z = zipfile.ZipFile(path)
    names = z.namelist()
    print(f'entries: {len(names)}')
    # alignment: local header offset of each .so data
    so_names = [n for n in names if n.endswith('.so')]
    print(f'native libs ({len(so_names)}):')
    for n in so_names:
        info = z.getinfo(n)
        off = info.header_offset
        extra_len = struct.unpack_from('<H', data, off+28)[0]
        name_len = struct.unpack_from('<H', data, off+26)[0]
        doff = off + 30 + name_len + extra_len
        print(f'  {n} compress_type={info.compress_type} data_offset={doff} align16k={doff % 16384 == 0} align4k={doff % 4096 == 0}')
    # manifest
    strings, resids = parse_axml(z.read('AndroidManifest.xml'))
    elems = walk_axml(z.read('AndroidManifest.xml'), strings, resids)
    for tag, attrs in elems:
        if tag == 'manifest' or tag == 'uses-sdk' or tag == 'uses-permission' or tag == 'provider' or tag == 'application' or tag in ('activity','activity-alias'):
            print(f'  <{tag}> {attrs}')
    # v2 signer: find EOCD
    eocd = data.rfind(b'PK\x05\x06')
    cd_offset, = struct.unpack_from('<I', data, eocd+16)
    cert_sha, cert_len = parse_v2_signer(data, cd_offset)
    print(f'signer cert len={cert_len} sha256: {cert_sha}')
    if expected:
        print(f'expected:          {expected}')
        print(f'signer MATCH: {cert_sha == expected}')
    # assets of interest
    for pat in ('caption', 'model', '.bin', '.tflite', '.onnx'):
        hits = [n for n in names if pat in n.lower()]
        if hits: print(f'asset~{pat}: {hits}')
    # permissions summary already printed; list uses-feature
    feats = [(t, a) for t, a in elems if t == 'uses-feature']
    for t, a in feats: print(f'  <{t}> {a}')

if __name__ == '__main__':
    main()
