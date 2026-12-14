# Owner physical session — one consolidated pass (2026-12-14)

For Pavithran R A. Do these on the POCO after the QA3 `d47b1643` install.
Automation cannot do these. Tick PASS/FAIL per line; any FAIL blocks the
release verdict. Disposable QA3 projects only — do not edit protected
projects (Project 15 verified Fade, Project 17, Project 18).

Phone first: unlock with your pattern, leave the screen on, then run
`adb install -r` is done by the agent — you only need to keep MIUI
"Install via USB" on and leave the launcher in front during install.

## 1. Timeline gestures (~2 min)

1. Open any project. Pinch in/out to zoom the timeline.
2. While zoomed, keep one finger down and slide with the other finger
   (lift-one-finger pan): the view must not jump when a finger lifts.
3. Drag BOTH trim handles slowly, start then end. No jump at drag start.

## 2. Sound you must hear (~3 min)

4. Audio panel: play a bundled sound preview. Confirm it is audible.
5. Record a 3 s voiceover, then play it back. Confirm you hear your voice.
6. Edit → Noise reduction: toggle on, hold-for-original A/B. Confirm the
   processed sound is quieter/cleaner and the toggle change is audible.

## 3. Export cancel by hand (~3 min)

7. Start an export of a long project (Project 15, 130 s). Tap Cancel
   mid-export. Note: does the sheet return at once (about 1 s)?
8. Immediately export again. Confirm it completes and a file is saved.

## 4. Look at the timeline filmstrip (~1 min)

9. Open Project 17. Wait 10 s. Check: do clip strips show real video
   frames (changing pictures), or flat colour blocks?

## Record

Reply with one line per number: `1 PASS`, `2 FAIL + what happened`, etc.
Also confirm: phone unlocked left on (yes/no). The agent then installs
QA3 `d47b1643` and retests Freeze/Reverse by automation.
