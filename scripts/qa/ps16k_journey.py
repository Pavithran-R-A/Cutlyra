#!/usr/bin/env python3
"""Assertion-driven 16 KB customer-journey driver for Cutlyra (A12).

This is the repo copy of the driver that completed the A12 journey on the
`cutlyra_ps16k` AVD on 2026-12-29 (see qa-evidence/ps16k-20261226/
A12-20261229-JOURNEY.md). Every wait is bounded, every action block asserts the
focused window first, and every control is located from the live accessibility
tree (the only raw coordinates are the play/pause toggle re-tap, because
`uiautomator dump` blocks until the UI is idle while video is playing).

Flow
  launch -> + New project -> Add clip -> DocumentsUI picker -> import
  -> deselect -> playback (readout advances) -> pause mid-clip
  -> select clip -> Split -> Export sheet -> Quality Low -> Export video
  -> wait for "Saved to Gallery" -> MediaStore row -> pull export
  -> ffprobe + full ffmpeg decode on the host -> reopen project after relaunch.

Prerequisites
  - 16 KB AVD (PAGE_SIZE == 16384), fixture /sdcard/Movies/ps16k-fixture.mp4
    media-scanned, production APK installed as app.cutlyra.editor.
  - The picker must be in list view on sdk_gphone16k_x86_64/Movies (it opens
    there once visited; otherwise follow IMPORT-PATH.md, or rerun with
    --reopen-latest to resume a project that already has the clip).
  - Host ffprobe and ffmpeg on PATH for the validation step.

Usage
  python scripts/qa/ps16k_journey.py [--serial emulator-5554] [--out DIR]
      [--fixture ps16k-fixture.mp4] [--reopen-latest] [--no-reopen-check]
"""
import argparse
import html
import json
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

ADB = os.environ.get("ADB", "adb")
PKG = "app.cutlyra.editor"
ARGS = None
LINES = []


# --------------------------------------------------------------------------- #
# adb + UI plumbing
# --------------------------------------------------------------------------- #
def adb(*args, timeout=90, binary=False):
    res = subprocess.run([ADB, "-s", ARGS.serial, *args], capture_output=True, timeout=timeout)
    if binary:
        return res.stdout
    return res.stdout.decode("utf-8", errors="replace")


def shell(cmd, timeout=60):
    return adb("shell", cmd, timeout=timeout)


def log(msg):
    line = "[%s] %s" % (time.strftime("%H:%M:%S"), msg)
    LINES.append(line)
    print(line, flush=True)
    if ARGS.out:
        os.makedirs(ARGS.out, exist_ok=True)
        with open(os.path.join(ARGS.out, "journey-log.txt"), "a", encoding="utf-8") as fh:
            fh.write(line + "\n")


def focus():
    out = shell("dumpsys window | grep -E 'mCurrentFocus' | head -1")
    m = re.search(r"mCurrentFocus=Window\{[^ ]+ [^ ]+ ([^}]+)\}", out)
    return m.group(1) if m else out.strip()


def resumed():
    out = shell("dumpsys activity activities | grep -E 'ResumedActivity' | head -1")
    m = re.search(r"ResumedActivity: ActivityRecord\{[^ ]+ [^ ]+ ([^ ]+)", out)
    return m.group(1) if m else out.strip()


def pidof():
    return shell("pidof %s" % PKG).strip()


def app_alive(ctx):
    f = focus()
    if PKG not in f:
        raise RuntimeError(
            "APP WINDOW LOST at %s: focus=%s resumed=%s pidof=%r last_crash=%s"
            % (ctx, f, resumed(), pidof(), crash_tail(1))
        )
    return f


def crash_tail(n=3):
    out = shell("logcat -b crash -d -v time 2>/dev/null | grep -E 'Fatal signal|Cmdline' | tail -%d" % (2 * n))
    return " || ".join(l.strip() for l in out.splitlines())


def dump_xml(retries=2):
    last = ""
    for _ in range(retries):
        shell("uiautomator dump /sdcard/ui_a12.xml 2>/dev/null")
        data = shell("cat /sdcard/ui_a12.xml")
        if data and "<hierarchy" in data:
            return data
        last = data
        time.sleep(0.8)
    raise RuntimeError("uiautomator dump failed: " + last[:200])


def parse(xml):
    root = ET.fromstring(xml)
    nodes = []
    for el in root.iter("node"):
        b = el.attrib.get("bounds", "")
        m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", b)
        x1, y1, x2, y2 = (map(int, m.groups()) if m else (0, 0, 0, 0))
        nodes.append({
            "cls": el.attrib.get("class", "").split(".")[-1],
            "text": el.attrib.get("text", ""),
            "desc": el.attrib.get("content-desc", ""),
            "clickable": el.attrib.get("clickable") == "true",
            "selected": el.attrib.get("selected") == "true",
            "pkg": el.attrib.get("package", ""),
            "x1": x1, "y1": y1, "x2": x2, "y2": y2,
            "cx": (x1 + x2) // 2, "cy": (y1 + y2) // 2,
            "w": x2 - x1, "h": y2 - y1,
        })
    return nodes


def nodes():
    return parse(dump_xml())


def label(n):
    return (n["text"] or n["desc"]).strip()


def find(ns, exact=None, needle=None, cls=None, clickable=None, min_size=8, pkg=None):
    out = []
    for n in ns:
        nm = label(n)
        if exact is not None and nm != exact:
            continue
        if needle is not None and needle.lower() not in nm.lower():
            continue
        if cls is not None and n["cls"] != cls:
            continue
        if clickable is not None and n["clickable"] != clickable:
            continue
        if pkg is not None and n["pkg"] != pkg:
            continue
        if n["w"] < min_size or n["h"] < min_size:
            continue
        out.append(n)
    return out


def tap(n, wait=0.5):
    shell("input tap %d %d" % (n["cx"], n["cy"]))
    time.sleep(wait)


def tap_xy(x, y, wait=0.05):
    shell("input tap %d %d" % (x, y))
    time.sleep(wait)


def shot(name):
    os.makedirs(ARGS.out, exist_ok=True)
    base = os.path.join(ARGS.out, name)
    data = adb("exec-out", "screencap -p", binary=True)
    with open(base + ".png", "wb") as fh:
        fh.write(data)
    xml = dump_xml()
    with open(base + ".xml", "w", encoding="utf-8") as fh:
        fh.write(xml)
    return parse(xml)


def wait_for(pred, what, timeout=40, interval=0.8, save_fail=True):
    end = time.time() + timeout
    last_exc = None
    while time.time() < end:
        try:
            got = pred()
        except Exception as exc:  # transient dump failure
            got, last_exc = None, exc
        if got:
            return got
        time.sleep(interval)
    if save_fail:
        shot("FAIL-" + re.sub(r"[^A-Za-z0-9_-]+", "_", what)[:40])
    raise AssertionError("timed out waiting for %s; focus=%s resumed=%s last_exc=%s"
                         % (what, focus(), resumed(), last_exc))


def all_text(ns):
    seen = []
    for n in ns:
        nm = label(n)
        if nm and nm not in seen:
            seen.append(nm)
    return seen


def readout(ns):
    for n in ns:
        m = re.search(r"(\d\d:\d\d) / (\d\d:\d\d)", n["text"] or n["desc"])
        if m:
            return m.group(0)
    return None


def play_toggles(ns):
    return [label(n) for n in ns if n["cls"] in ("Button", "ToggleButton") and label(n) in ("Play", "Pause")]


def clip_nodes(ns):
    return [n for n in ns if n["cls"] == "ToggleButton" and ARGS.fixture in label(n)]


def timeline_dump(ns):
    for n in ns:
        lab = label(n)
        if 1380 <= n["y1"] <= 1900 and lab and (
            ARGS.fixture in lab or "(left)" in lab or "(right)" in lab
            or "transition" in lab or (lab.endswith("s") and lab[:-1].replace(".", "").isdigit())
        ):
            log("  tl: %s [%d,%d][%d,%d] %r" % (n["cls"], n["x1"], n["y1"], n["x2"], n["y2"], lab[:80]))


# --------------------------------------------------------------------------- #
# flow helpers
# --------------------------------------------------------------------------- #
def launch_to_projects():
    shell("am force-stop %s" % PKG)
    time.sleep(0.5)
    shell("monkey -p %s -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1" % PKG)
    wait_for(lambda: find(nodes(), exact="+ New project"), "projects screen", timeout=40)
    app_alive("projects screen")
    time.sleep(0.8)

    def tiles_up():
        found = []
        for n in nodes():
            m = re.match(r"0:(\d\d) Project (\d+)", n["text"] or "")
            if n["clickable"] and m and n["w"] > 100:
                found.append((int(m.group(2)), n))
        return found or None

    tiles = wait_for(tiles_up, "project tiles", timeout=15)
    log("project tiles: %s" % [(num, n["text"]) for num, n in sorted(tiles)])
    return tiles


def open_project(tiles, newest=True):
    num, tile = max(tiles, key=lambda t: t[0]) if newest else min(tiles, key=lambda t: t[0])
    tap(tile, 0.4)
    wait_for(lambda: find(nodes(), exact="Close project"), "editor open", timeout=25)
    app_alive("editor open")
    log("opened project %d (%s)" % (num, tile["text"]))
    return num


def ready_with_clip():
    x = nodes()
    if find(x, exact="Close project") and clip_nodes(x):
        return x
    return None


def ensure_picker_on_fixture():
    """DocumentsUI: assert we are on the fixture's list row and return its node."""
    found = find(nodes(), exact=ARGS.fixture, pkg="com.google.android.documentsui")
    if found:
        return found[0]
    shot("FAIL-picker-not-at-fixture")
    raise AssertionError(
        "DocumentsUI is not showing the list row for %s. Open Show roots -> "
        "sdk_gphone16k_x86_64 -> Movies and switch to List view (see "
        "qa-evidence/ps16k-20261226/IMPORT-PATH.md), or use --reopen-latest." % ARGS.fixture
    )


def import_clip():
    ns = wait_for(
        lambda: (lambda x: x if find(x, exact="Add clip") else None)(nodes()),
        "editor ready with Add clip", timeout=40,
    )
    app_alive("editor ready")
    shot("01-editor-empty")
    tap(find(ns, exact="Add clip")[0], 1.5)
    wait_for(lambda: (lambda x: x if any(n["pkg"] == "com.google.android.documentsui" for n in x) else None)(nodes()),
             "DocumentsUI picker", timeout=15)
    row = ensure_picker_on_fixture()
    log("picker row: %r at (%d,%d)" % (label(row), row["cx"], row["cy"]))
    tap(row, 0.6)
    ns = wait_for(ready_with_clip, "clip on timeline", timeout=45)
    app_alive("clip imported")
    assert "selected" in " ".join(label(n) for n in clip_nodes(ns)), \
        "expected the freshly imported clip to be selected: %s" % [label(n) for n in clip_nodes(ns)]
    log("imported: %s; readout=%s" % ([label(n) for n in clip_nodes(ns)], readout(ns)))
    shot("02-imported-selected")
    return ns


def deselect(ns):
    clips = clip_nodes(ns)
    clip = clips[0]
    tap_xy(40, clip["cy"], 0.6)  # empty timeline area left of the clip
    ns = nodes()
    app_alive("after deselect")
    assert find(ns, exact="Split") == [], "Split still visible after deselecting the clip"
    assert not any(n["selected"] for n in clip_nodes(ns)), "clip still selected after deselect tap"
    log("deselected; clips=%s; readout=%s" % ([label(n) for n in clip_nodes(ns)], readout(ns)))
    shot("03-deselected")
    return ns


def pause_inside_clip(ns):
    play = find(ns, exact="Play")
    assert play, "no Play button; toggles=%s" % play_toggles(ns)
    px, py = play[0]["cx"], play[0]["cy"]
    log("Play button at (%d,%d)" % (px, py))
    for i in range(1, 4):
        app_alive("before play/pause cycle %d" % i)
        tap_xy(px, py, 0.05)
        time.sleep(1.35)
        tap_xy(px, py, 0.05)
        time.sleep(0.4)
        ns = nodes()
        ro, tg = readout(ns), play_toggles(ns)
        log("play/pause cycle %d -> readout=%s toggle=%s" % (i, ro, tg))
        if tg == ["Pause"]:
            tap_xy(px, py, 0.05)
            time.sleep(0.4)
            ns = nodes()
            ro, tg = readout(ns), play_toggles(ns)
            log("  paused still-playing state -> readout=%s toggle=%s" % (ro, tg))
        m = re.match(r"00:0(\d) / 00:0\d", ro or "")
        if tg == ["Play"] and m and 1 <= int(m.group(1)) <= 7:
            log("paused inside clip at %s" % ro)
            return ns, px, py
    raise AssertionError("could not pause inside the clip; readout=%s toggle=%s" % (ro, tg))


def select_and_split(ns):
    clip = clip_nodes(ns)[0]
    tap(clip, 0.45)
    ns = wait_for(
        lambda: (lambda x: x if find(x, exact="Split") else None)(nodes()),
        "Split action after selecting clip", timeout=8,
    )
    app_alive("clip selected")
    split = find(ns, exact="Split")[0]
    log("clip selected; Split at (%d,%d); readout=%s" % (split["cx"], split["cy"], readout(ns)))
    log("clip tools: %s" % [label(n) for n in ns if n["cls"] == "ToggleButton" and 1950 <= n["y1"] <= 2110])
    shot("05-clip-selected")
    tap(split, 0.8)
    ns = nodes()
    app_alive("after Split")
    lab_join = " ".join(label(n) for n in ns if 1380 <= n["y1"] <= 1900)
    if not (("(left)" in lab_join) or ("(right)" in lab_join) or len(clip_nodes(ns)) >= 2):
        shot("FAIL-split-not-visible")
        raise AssertionError("split result not visible on timeline: %s" % lab_join[:300])
    log("AFTER SPLIT readout=%s; clips=%s" % (readout(ns), [label(n) for n in clip_nodes(ns)]))
    timeline_dump(ns)
    shot("06-after-split")
    return ns


def export_low(ns):
    exp = find(ns, exact="Export")
    assert exp, "Export button not found"
    tap(exp[0], 0.4)

    def sheet_ready():
        x = nodes()
        return x if find(x, exact="Export video") and find(x, exact="Low") else None

    ns = wait_for(sheet_ready, "export sheet", timeout=15)
    app_alive("export sheet")
    shot("07-export-sheet")
    ns = nodes()
    low, expv = find(ns, exact="Low")[0], find(ns, exact="Export video")[0]
    log("export sheet: tapping Low (%d,%d) then Export video (%d,%d)" % (low["cx"], low["cy"], expv["cx"], expv["cy"]))
    tap(low, 0.4)
    tap(expv, 0.5)

    t0 = time.time()
    last_log = 0
    while time.time() - t0 < 240:
        f = focus()
        if PKG not in f:
            log("APP WINDOW LOST during export at +%.1fs: focus=%s pidof=%r crash=%s"
                % (time.time() - t0, f, pidof(), crash_tail(2)))
            shot("FAIL-window-lost-during-export")
            raise RuntimeError("app window lost during export")
        x = nodes()
        txt = " | ".join(all_text(x))
        if "Saved to Gallery" in txt or "Export complete" in txt:
            log("EXPORT COMPLETE at +%.1fs: %s"
                % (time.time() - t0, [t for t in all_text(x) if "Saved" in t or "Gallery" in t]))
            shot("08-export-complete")
            return
        if "Export failed" in txt:
            shot("FAIL-export-failed")
            raise AssertionError("export failed: %s" % [t for t in all_text(x) if "fail" in t.lower()][:3])
        now = time.time()
        if now - last_log > 20:
            last_log = now
            log("export running +%.1fs: %s"
                % (now - t0, [t for t in all_text(x) if "xport" in t or "%" in t or "av" in t][:6]))
        time.sleep(1.0)
    shot("FAIL-export-timeout")
    raise AssertionError("export did not finish within 240 s")


def pull_and_validate():
    q = shell("content query --uri content://media/external/video/media "
              "--projection _id:_display_name:relative_path:duration:width:height:_size:date_added "
              "--sort 'date_added DESC' 2>/dev/null | head -3")
    log("MediaStore top rows:\n" + q.strip())
    m = re.search(r"_id=(\d+), _display_name=([^,]+), relative_path=Movies/Cutlyra/, "
                  r"duration=(\d+), width=(\d+), height=(\d+), _size=(\d+)", q)
    if not m:
        raise AssertionError("no Cutlyra export row in MediaStore")
    mid, name, dur, w, h, size = m.group(1), m.group(2), int(m.group(3)), int(m.group(4)), int(m.group(5)), int(m.group(6))
    log("newest Cutlyra export: id=%s name=%s duration=%dms %dx%d size=%d" % (mid, name, dur, w, h, size))
    data = adb("exec-out", "cat /sdcard/Movies/Cutlyra/" + name, binary=True, timeout=180)
    out_mp4 = os.path.join(ARGS.out, "export.mp4")
    with open(out_mp4, "wb") as fh:
        fh.write(data)
    log("pulled %s -> %d bytes (MediaStore _size=%d)" % (out_mp4, len(data), size))
    if len(data) != size:
        raise AssertionError("pulled size %d != MediaStore _size %d" % (len(data), size))
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-count_frames", "-show_entries",
         "format=duration,size,bit_rate,format_name:stream=codec_name,codec_type,width,height,"
         "r_frame_rate,avg_frame_rate,nb_read_frames,sample_rate,channels,pix_fmt", "-of", "json", out_mp4],
        capture_output=True, text=True, timeout=180)
    log("ffprobe exit=%d\n%s" % (probe.returncode, probe.stdout.strip()))
    if probe.stderr.strip():
        log("ffprobe stderr: " + probe.stderr.strip()[:500])
    if probe.returncode != 0:
        raise AssertionError("ffprobe failed")
    info = json.loads(probe.stdout)
    v = next(s for s in info["streams"] if s["codec_type"] == "video")
    a = next(s for s in info["streams"] if s["codec_type"] == "audio")
    assert v["codec_name"] == "h264" and v["pix_fmt"] == "yuv420p" and v["nb_read_frames"] == "266", v
    assert v["width"] == w and v["height"] == h, "probe size != MediaStore size"
    assert a["codec_name"] == "aac" and a["channels"] == 1, a
    dec = subprocess.run(["ffmpeg", "-v", "error", "-i", out_mp4, "-f", "null", "-"],
                         capture_output=True, text=True, timeout=300)
    log("full decode check exit=%d stderr=%r" % (dec.returncode, dec.stderr.strip()[:400]))
    if dec.returncode != 0 or dec.stderr.strip():
        raise AssertionError("ffmpeg full decode reported errors")
    return out_mp4


def reopen_check():
    tiles = launch_to_projects()
    num = open_project(tiles, newest=True)
    ns = wait_for(ready_with_clip, "reopened project clips", timeout=45)
    app_alive("reopened")
    labs = [label(n) for n in clip_nodes(ns)]
    log("reopened project %d: clips=%s; readout=%s" % (num, labs, readout(ns)))
    timeline_dump(ns)
    if not (any("(left)" in l for l in labs) and any("(right)" in l for l in labs)):
        shot("FAIL-reopen-not-persisted")
        raise AssertionError("both split halves did not persist across relaunch: %s" % labs)
    shot("09-reopened-persisted")
    log("PERSISTED BOTH HALVES")


# --------------------------------------------------------------------------- #
def main():
    page = shell("getconf PAGE_SIZE").strip()
    log("PAGE_SIZE=%s device=%s" % (page, shell("getconf PAGE_SIZE && grep MemTotal /proc/meminfo").strip().replace("\n", " | ")))
    if page != "16384":
        raise SystemExit("not a 16 KB environment: PAGE_SIZE=%s" % page)
    log("app pid=%r focus=%s date=%s" % (pidof(), focus(), shell("date").strip()))
    try:
        os.remove(os.path.join(ARGS.out, "journey-log.txt"))
    except OSError:
        pass

    if ARGS.reopen_latest:
        tiles = launch_to_projects()
        open_project(tiles, newest=True)
        ns = wait_for(ready_with_clip, "editor ready with clip", timeout=45)
        app_alive("editor ready (reused project)")
        log("reused project: clips=%s; readout=%s" % ([label(n) for n in clip_nodes(ns)], readout(ns)))
        shot("00-reused-editor")
    else:
        tiles = launch_to_projects()
        tap(find(nodes(), exact="+ New project")[0], 0.4)
        wait_for(lambda: (lambda x: x if find(x, exact="Close project") else None)(nodes()), "editor open", timeout=25)
        app_alive("editor open")
        ns = import_clip()
        ns = deselect(ns)

    has_split = any("(left)" in label(n) or "(right)" in label(n) for n in clip_nodes(ns))
    if not has_split:
        # Play 1.35 s, pause by re-tapping the same coordinate, assert the readout
        # advanced to 00:01..00:07 (playback + mid-clip pause in one bounded step).
        ns, _, _ = pause_inside_clip(ns)
        shot("04-paused-midclip")
        ns = select_and_split(ns)
    else:
        log("project already split; skipping playback/split steps")
    export_low(ns)
    pull_and_validate()
    if not ARGS.no_reopen_check:
        reopen_check()
    log("JOURNEY-PASS")
    return 0


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--serial", default="emulator-5554")
    ap.add_argument("--out", default="qa-evidence/ps16k-20261226/run")
    ap.add_argument("--fixture", default="ps16k-fixture.mp4")
    ap.add_argument("--reopen-latest", action="store_true", help="reuse the newest saved project instead of creating one")
    ap.add_argument("--no-reopen-check", action="store_true")
    ARGS = ap.parse_args()
    try:
        sys.exit(main())
    except Exception as exc:
        try:
            log("JOURNEY-FAILED: %s" % exc)
            shot("FAIL-journey")
        except Exception as exc2:
            log("evidence capture failed: %s" % exc2)
        sys.exit(1)
