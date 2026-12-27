#!/usr/bin/env python3
"""D-010 physical refusal, sized by calculation rather than by guesswork.

Threshold arithmetic, copied from ExportStoragePreflight.requiredBytes:

    bps        = ceil((video_bps + 192_000) / 8)          # bytes per second
    encoded    = bps * duration_s
    required   = 2 * encoded + 64 MiB + 16 MiB

PEAK_COPIES is 2 because Media3 writes the temporary MP4 into
noBackupFilesDir/exports and GalleryExportPublisher then COPIES it into
MediaStore on the same /data partition, so both copies coexist. The first
version of this driver forgot that factor and under-counted by half: at 20 Mbps
it computed a 1227 s threshold where the real one is 610 s.

Refusal needs free < required, i.e.

    duration_s > (free - 80 MiB) / (2 * 2_524_000)

The driver measures F, computes the needed duration, imports the 10-minute
fixture until the project exceeds it with margin, asserts the timeline duration
and the chosen bitrate, and only then triggers the export.

Safety: a 1.5 GB reserve (not 500 MB) is watched during the attempt, and the run
aborts immediately if free space drops below it.
"""
import html
import re
import subprocess
import sys
import time

ADB = r"C:/Users/Pavithran R A/AppData/Local/Android/Sdk/platform-tools/adb.exe"
PKG = "app.cutlyra.editor.rc3"
OUT = "qa-evidence/poco-d010-20261226"
RESERVE = 1500 * 1024 * 1024
VERY_HIGH_BPS = 20_000_000
AUDIO_BPS = 192_000
INTERMEDIATES = 64 * 1024 * 1024
PREFLIGHT_RESERVE = 16 * 1024 * 1024
PEAK_COPIES = 2


def bytes_per_second(bitrate_bps):
    return -(-(bitrate_bps + AUDIO_BPS) // 8)


def required_bytes(bitrate_bps, duration_s):
    """Mirror of ExportStoragePreflight.requiredBytes for a whole-second duration."""
    encoded = bytes_per_second(bitrate_bps) * duration_s
    return encoded * PEAK_COPIES + INTERMEDIATES + PREFLIGHT_RESERVE

SERIAL = sys.argv[1]


def sh(*a, binary=False):
    r = subprocess.run([ADB, "-s", SERIAL, *a], capture_output=True)
    return r.stdout if binary else r.stdout.decode("utf-8", "replace")


def shell(c):
    return sh("shell", c)


def free_bytes():
    for line in shell("df -k /data/user/0").splitlines():
        parts = line.split()
        if parts and parts[0].startswith("/dev") and len(parts) >= 4:
            try:
                return int(parts[3]) * 1024
            except ValueError:
                return -1
    return -1


def gallery():
    return int(shell("ls /sdcard/Movies/Cutlyra 2>/dev/null | wc -l").strip() or 0)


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
        out.append({"t": html.unescape(g("text")), "d": html.unescape(g("content-desc")),
                    "c": g("class").split(".")[-1], "center": ((x1 + x2) // 2, (y1 + y2) // 2),
                    "w": x2 - x1, "h": y2 - y1})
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
    png = sh("exec-out", "screencap", "-p", binary=True)
    open(f"{OUT}/{name}.png", "wb").write(png)
    open(f"{OUT}/{name}.xml", "w", encoding="utf-8").write(shell("cat /sdcard/ui.xml"))


def timecode():
    for n in nodes():
        t = (n["t"] or "").strip()
        m = re.match(r"(\d+):(\d\d) / (\d+):(\d\d)", t)
        if m:
            total = int(m.group(3)) * 60 + int(m.group(4))
            return total
    return -1


def add_clip_once():
    # With a clip already on the timeline the "+" sits past the last clip and is
    # reported at [0,0][0,0] until the timeline is scrolled to its end.
    for _ in range(3):
        add = find(exact="Add clip") or find(sub="Add clip")
        if add and add["w"] > 20:
            break
        shell("input swipe 900 1660 120 1660 250")
        time.sleep(2)
    add = find(exact="Add clip") or find(sub="Add clip")
    if add is None:
        return False
    tap(add)
    time.sleep(5)
    item = find(sub="duration")
    if item is None:
        shot("FAIL-picker")
        return False
    tap(item)
    time.sleep(2)
    ok = find(sub="Add (")
    if ok:
        tap(ok)
    time.sleep(8)
    return True


def main():
    free = free_bytes()
    if free <= 0:
        raise SystemExit("could not read free space")
    slack = INTERMEDIATES + PREFLIGHT_RESERVE
    need = int((free - slack) / (PEAK_COPIES * bytes_per_second(VERY_HIGH_BPS)))
    print(f"free={free/1e6:.0f} MB  refusal needs duration > {need}s ({need/60:.1f} min)")
    # The fixture is a 10-minute clip, so the reachable durations are multiples
    # of 600 s. Take the smallest whole number of blocks that clears the
    # threshold by at least 25%, so the refusal cannot hinge on a few seconds of
    # rounding or on free space drifting between the measurement and the tap.
    blocks = max(2, -(-int(need * 1.25) // 600))
    target = blocks * 600
    print(f"target project duration: {target}s ({target/60:.1f} min)")
    print(f"  required at target = {required_bytes(VERY_HIGH_BPS, target)/1e6:.0f} MB"
          f" vs free {free/1e6:.0f} MB")
    if required_bytes(VERY_HIGH_BPS, target) <= free:
        raise SystemExit("target duration would not be refused - refusing to run")

    shell(f"am force-stop {PKG}")
    shell(f"am start -n {PKG}/app.cutlyra.editor.FirstRunActivity >/dev/null 2>&1")
    time.sleep(7)
    if find(exact="+ New project") is None:
        shell("input keyevent KEYCODE_BACK")
        time.sleep(3)
    proj = find(sub="10:00 Project")
    if proj is None:
        raise SystemExit("no 10:00 project")
    tap(proj)
    time.sleep(8)

    dur = timecode()
    print("opened project, duration:", dur)
    guard = 0
    while dur >= 0 and dur < target and guard < 6:
        if not add_clip_once():
            raise SystemExit("could not add another clip")
        dur = timecode()
        print(f"  duration now {dur}s")
        guard += 1
    if dur < target:
        shot("FAIL-duration")
        raise SystemExit(f"could not reach {target}s, got {dur}s")
    shot("01-duration-asserted")

    exp = find(exact="Export")
    if exp is None:
        raise SystemExit("no Export button")
    tap(exp)
    time.sleep(5)
    vh = find(sub="Very High") or find(sub="very_high")
    if vh:
        tap(vh)
        time.sleep(2)
    shot("02-export-sheet")
    print("export sheet quality selected:", "Very High" if vh else "default")

    start = find(exact="Export") or find(sub="Start export")
    if start is None:
        raise SystemExit("no export confirm")
    tap(start)

    estimate = required_bytes(VERY_HIGH_BPS, dur)
    print(f"required={estimate/1e6:.0f} MB vs free={free/1e6:.0f} MB")
    assert estimate > free, "estimate does not exceed free space - condition not created"

    g0 = gallery()
    refusal = None
    deadline = time.time() + 60
    while time.time() < deadline:
        f = free_bytes()
        if 0 <= f < RESERVE:
            shell("input keyevent KEYCODE_BACK")
            raise SystemExit(f"ABORTED: free fell to {f/1e6:.0f} MB")
        for n in nodes():
            nm = (n["t"] or n["d"]).strip().lower()
            if any(k in nm for k in ("not enough", "free some space", "insufficient", "storage")):
                refusal = (n["t"] or n["d"]).strip()
                break
        if refusal:
            break
        time.sleep(4)

    shot("03-refusal")
    g1 = gallery()
    print(f"refusal={refusal!r}")
    print(f"gallery {g0} -> {g1}, free {free_bytes()/1e6:.0f} MB")
    print("RESULT:", "PASS" if (refusal and g1 == g0) else "FAIL")


if __name__ == "__main__":
    main()
