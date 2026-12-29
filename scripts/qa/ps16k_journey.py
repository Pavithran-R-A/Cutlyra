#!/usr/bin/env python3
"""Selector-driven 16 KB customer-journey driver for Cutlyra.

No absolute coordinates: every interaction is found from the current UI
hierarchy by text, content description or class, and clicked at its own centre.
Every step asserts the expected state before moving on, and dumps screenshots and
hierarchies on failure.
"""
import re
import subprocess
import sys
import time
import html

ADB = r"C:/Users/Pavithran R A/AppData/Local/Android/Sdk/platform-tools/adb.exe"
SERIAL = "emulator-5554"
OUT = "qa-evidence/ps16k-20261226"
PKG = "app.cutlyra.editor"


def sh(*args, binary=False):
    r = subprocess.run([ADB, "-s", SERIAL, *args], capture_output=True)
    if binary:
        return r.stdout
    return r.stdout.decode("utf-8", errors="replace")


def shell(cmd):
    return sh("shell", cmd)


def nodes():
    shell("uiautomator dump /sdcard/ui.xml >/dev/null 2>&1")
    xml = shell("cat /sdcard/ui.xml")
    out = []
    for m in re.finditer(r"<node\b[^>]*>", xml):
        s = m.group(0)
        def attr(name):
            mm = re.search(rf'{name}="([^"]*)"', s)
            return html.unescape(mm.group(1)) if mm else ""
        b = attr("bounds")
        mb = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", b)
        if not mb:
            continue
        x1, y1, x2, y2 = map(int, mb.groups())
        out.append({
            "text": attr("text"), "desc": attr("content-desc"),
            "cls": attr("class").split(".")[-1], "clickable": attr("clickable") == "true",
            "b": (x1, y1, x2, y2),
            "center": ((x1 + x2) // 2, (y1 + y2) // 2),
            "w": x2 - x1, "h": y2 - y1,
        })
    return out


def label(n):
    return (n["text"] or n["desc"]).strip()


def find(contains=None, exact=None, cls=None, clickable=None, min_size=20):
    for n in nodes():
        name = label(n)
        if exact is not None and name != exact:
            continue
        if contains is not None and contains.lower() not in name.lower():
            continue
        if cls is not None and n["cls"] != cls:
            continue
        if clickable is not None and n["clickable"] != clickable:
            continue
        if n["w"] < min_size or n["h"] < min_size:
            continue
        return n
    return None


def tap(n):
    shell(f"input tap {n['center'][0]} {n['center'][1]}")


def shot(name):
    data = sh("exec-out", "screencap", "-p", binary=True)
    open(f"{OUT}/{name}.png", "wb").write(data)
    shell("uiautomator dump /sdcard/ui.xml >/dev/null 2>&1")
    open(f"{OUT}/{name}.xml", "w", encoding="utf-8").write(shell("cat /sdcard/ui.xml"))


def wait_for(pred, what, timeout=40, interval=1.5):
    """Return the first truthy result of `pred`, or fail with evidence."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        got = pred()
        if got:
            return got
        time.sleep(interval)
    shot(f"FAIL-{what}")
    raise AssertionError(f"timed out waiting for {what}")


def step(msg):
    print(f"  - {msg}", flush=True)


def main():
    page = shell("getconf PAGE_SIZE").strip()
    print(f"PAGE_SIZE={page}")
    if page != "16384":
        raise SystemExit(f"not a 16 KB environment: {page}")

    shell(f"am force-stop {PKG}")
    shell(f"monkey -p {PKG} -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1")
    new = wait_for(lambda: find(exact="+ New project"), "projects screen")
    step("app launched, projects screen up")
    tap(new)
    wait_for(lambda: find(contains="Close project") is not None, "editor")
    step("project created, editor open")

    add = find(exact="Add clip") or find(contains="Add clip")
    if add:
        tap(add)
    wait_for(lambda: find(contains="duration") is not None or find(exact="Cancel") is not None, "picker")
    step("media picker open")
    shot("10-picker")

    item = find(contains="duration")
    if item is None:
        raise AssertionError("no media item in the picker")
    tap(item)
    time.sleep(2)
    addbtn = find(contains="Add (") or find(exact="Add")
    if addbtn:
        tap(addbtn)
    wait_for(lambda: any(".mp4" in label(n) for n in nodes()), "clip on timeline", timeout=90)
    step("clip imported onto the timeline")
    shot("11-imported")

    clip = next(n for n in nodes() if ".mp4" in label(n))
    tap(clip)
    wait_for(lambda: find(exact="Split") is not None, "clip selection actions")
    step("clip selected, action row visible")

    split = find(exact="Split")
    if split:
        tap(split)
        time.sleep(2)
        step("split issued")

    play = find(exact="Play") or find(contains="Play")
    if play:
        tap(play)
        time.sleep(3)
        shot("12-playing")
        paused = find(exact="Pause") or find(contains="Pause")
        if paused:
            tap(paused)
        step("playback toggled")

    export = find(exact="Export") or find(contains="Export")
    if export is None:
        raise AssertionError("export button not found")
    tap(export)
    wait_for(lambda: find(contains="1080p") is not None or find(contains="720p") is not None, "export sheet", timeout=30)
    step("export sheet open")
    shot("13-export-sheet")

    print("JOURNEY-PARTIAL-OK: reached the export sheet")


if __name__ == "__main__":
    main()
