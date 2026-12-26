#!/usr/bin/env python3
"""D-010 physical qualification: the storage preflight must refuse before writing.

Method: lengthen a test project so the preflight's own estimate
((video bitrate + 192 kbps) * duration + 64 MiB intermediates) exceeds the free
space actually available, then ask for that export. A correct preflight refuses
immediately with an actionable message and creates no file.

Safety: an abort loop watches `df` during the attempt and aborts if free space
falls below RESERVE_BYTES. It never deletes anything, never uninstalls, and never
touches the owner's other projects.
"""
import re
import subprocess
import sys
import time
import html

ADB = r"C:/Users/Pavithran R A/AppData/Local/Android/Sdk/platform-tools/adb.exe"
PKG = "app.cutlyra.editor.rc3"
RESERVE_BYTES = 500 * 1024 * 1024
OUT = "qa-evidence/poco-d010-20261226"

SERIAL = sys.argv[1] if len(sys.argv) > 1 else None
if not SERIAL:
    raise SystemExit("usage: d010_physical.py <serial-or-ip:port>")


def sh(*args):
    r = subprocess.run([ADB, "-s", SERIAL, *args], capture_output=True)
    return r.stdout.decode("utf-8", "replace")


def shell(cmd):
    return sh("shell", cmd)


def free_bytes():
    out = shell("df -k /data/user/0 | tail -1")
    parts = out.split()
    try:
        return int(parts[3]) * 1024
    except (IndexError, ValueError):
        return -1


def nodes():
    shell("uiautomator dump /sdcard/ui.xml >/dev/null 2>&1")
    xml = shell("cat /sdcard/ui.xml")
    out = []
    for m in re.finditer(r"<node\b[^>]*>", xml):
        s = m.group(0)
        def g(n):
            mm = re.search(rf'{n}="([^"]*)"', s)
            return mm.group(1) if mm else ""
        b = g("bounds")
        mb = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", b)
        if not mb:
            continue
        x1, y1, x2, y2 = map(int, mb.groups())
        out.append({
            "t": html.unescape(g("text")), "d": html.unescape(g("content-desc")),
            "c": g("class").split(".")[-1], "center": ((x1 + x2) // 2, (y1 + y2) // 2),
            "w": x2 - x1, "h": y2 - y1,
        })
    return out


def find(sub=None, exact=None):
    for n in nodes():
        nm = (n["t"] or n["d"]).strip()
        if exact is not None and nm != exact:
            continue
        if sub is not None and sub.lower() not in nm.lower():
            continue
        if n["w"] < 20 or n["h"] < 20:
            continue
        return n
    return None


def tap(n):
    shell(f"input tap {n['center'][0]} {n['center'][1]}")


def shot(name):
    png = subprocess.run([ADB, "-s", SERIAL, "exec-out", "screencap", "-p"], capture_output=True).stdout
    open(f"{OUT}/{name}.png", "wb").write(png)
    open(f"{OUT}/{name}.xml", "w", encoding="utf-8").write(shell("cat /sdcard/ui.xml"))


def gallery_mp4s():
    return int(shell("ls /sdcard/Movies/Cutlyra 2>/dev/null | wc -l").strip() or 0)


def main():
    before = free_bytes()
    files_before = gallery_mp4s()
    print(f"free_before={before/1e6:.0f} MB  gallery_files={files_before}")

    shell(f"am force-stop {PKG}")
    shell(f"am start -n {PKG}/app.cutlyra.editor.FirstRunActivity >/dev/null 2>&1")
    time.sleep(6)
    proj = find(sub="10:00 Project")
    if proj is None:
        raise SystemExit("no 10:00 project found")
    tap(proj)
    time.sleep(8)

    clip = find(sub=".mp4")
    if clip is None:
        raise SystemExit("no clip on the timeline")
    tap(clip)
    time.sleep(2)
    dup = find(exact="Duplicate")
    if dup is None:
        raise SystemExit("Duplicate action not found")
    tap(dup)
    time.sleep(3)
    shell("input keyevent KEYCODE_BACK")
    time.sleep(2)
    total = find(sub=" / ")  # timecode readout
    print("after duplicate, timecode:", (total["t"] if total else "?"))
    shot("01-project-lengthened")

    exp = find(exact="Export")
    if exp is None:
        raise SystemExit("Export button not found")
    tap(exp)
    time.sleep(4)
    shot("02-export-sheet")

    go = find(exact="Export") or find(sub="Start export")
    if go is None:
        raise SystemExit("export confirmation not found")
    tap(go)

    refusal = None
    deadline = time.time() + 45
    while time.time() < deadline:
        for n in nodes():
            nm = (n["t"] or n["d"]).strip()
            if any(k in nm.lower() for k in ("not enough", "storage", "free some space", "insufficient")):
                refusal = nm
                break
        if refusal:
            break
        if free_bytes() < RESERVE_BYTES and free_bytes() >= 0:
            shell("input keyevent KEYCODE_BACK")
            raise SystemExit(f"ABORTED: free space fell below reserve ({free_bytes()} B)")
        time.sleep(3)

    shot("03-refusal")
    after = free_bytes()
    files_after = gallery_mp4s()
    print(f"free_after={after/1e6:.0f} MB  gallery_files={files_after}")
    print("refusal_message=", refusal)
    print("RESULT:", "PASS" if refusal and files_after == files_before else "FAIL")


if __name__ == "__main__":
    main()
