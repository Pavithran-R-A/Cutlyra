# POCO session after QA3 install authorisation — 2026-12-16

One concise session for the owner or the next agent, to run only after the
owner enables MIUI **Settings → Additional settings → Developer options →
Install via USB** (and USB debugging (Security settings) if shown) and the
QA3 install succeeds. Do not retry installs while the restriction is active.

## Preconditions (verify first, stop if any fail)

- Device `CIUWEMJBPBDUWC7D` connected; `adb devices` shows `device`.
- QA3 artifact from run 49592080663 (`abca2a53` / code `db60b278`):
  SHA-256 `1907fc8d55dd4dfa2eba88f2058000f3305f82474274d30c8ec381250594514a`,
  package `app.cutlyra.editor.qa3`, versionName 0.1.1, versionCode 2,
  signer cert `13457361…e2f7cf`.
- Install with device-scoped `adb install -r` only. Never uninstall, clear
  data, downgrade, or regenerate signing keys.
- After install: `dumpsys package app.cutlyra.editor.qa3` shows the new
  `lastUpdateTime`; `pm list packages app.cutlyra` still shows all 7
  packages; the 7 Cutlyra projects are still present and open.
- Storage check before Gate D6: if free space is below the documented
  safety threshold or device use is above 85%, record D6 as NOT RUN. Do
  not delete owner files to make room.

## Session steps (record PASS / FAIL / NOT RUN for each)

| # | Check | Method | Result |
| --- | --- | --- | --- |
| 1 | Install and coexistence | Verified preconditions above; 7 packages and 7 projects intact | |
| 2 | Product Ad template export | Apply Product Ad (portrait, 720p). Expected compressed end about 11.6 s, not 5.6 s / 676,642 B. Probe duration, frame count and held first segment; validator PASS | |
| 3 | Freeze Frame | Project 17, Play about 3 s, Pause mid-clip, Edit → Freeze (`462 852 638 962` area), duration 00:10 → 00:11, export 720p. Probe held frame and silent hold; audio before/after kept | |
| 4 | Reverse | Project 17, Edit → Reverse, wait for progress to finish, probe reversed frame order; export 720p and probe order + audio | |
| 5 | Minimal Slideshow re-export | Apply, fill 4 photos, export 720p. Expected 14.2 s, 720x720 (or chosen preset), square canvas, no audio by template definition | |
| 6 | Poetry Quote | Apply, fill 2 images, export. Expected compressed end 14.0 s, portrait | |
| 7 | Before & After | Apply, fill 2 videos, export. Expected compressed end 9.5 s, portrait | |
| 8 | Daily Vlog | Apply, fill 4 videos, export. Expected compressed end 22.5 s, landscape | |
| 9 | Celebration Montage | Apply, fill 4 photos, export. Expected compressed end 16.5 s, landscape, graphics visible in probe | |
| 10 | Filmstrip thumbnails | Open a video project; capture screenshot showing real frames in the clip strip, not placeholders. Save screenshot outside the repo | |
| 11 | Missing-media recovery | Rename/remove one test asset through supported app flow, reopen clip; Edit shows "Relink media"; relink a replacement and export succeeds. Never delete owner originals | |
| 12 | Speed ramp / keyframes export | Apply ramp + keyframe on a clip; export and probe values changed over time (engine CI-covered; physical UI journey) | |
| 13 | EQ / ducking / noise reduction | Toggle EQ preset, ducking with voiceover role, NR enable; export and probe audible effect. Listening check is owner-only | |
| 14 | Animated graphics motion | Insert an animated graphic; export and probe frames differ over time | |
| 15 | Long-media waveform display | Import a long audio (> several minutes); confirm waveform draws and zooms without stall. Note >25 MB sources keep the flat placeholder by design | |
| 16 | Timeline responsiveness / accessibility | Single-pointer drag/scroll check; if possible TalkBack pass on toolbar, timeline, export Cancel (renders text "Cancel") | |
| 17 | Export cancel and retry (owner) | Start export, cancel during progress, confirm no file and temp removed; retry during finalization if possible | |
| 18 | Owner-only interactions | Pinch zoom + lift-one-finger pan, both trim handles, bundled-sound preview, voiceover record + playback, NR original/processed listening | |
| 19 | Gate D6 | Run only if the storage safety condition holds; otherwise NOT RUN | |

## Rules

- Classify each row separately as PASS, FAIL or NOT RUN. An emulator or CI
  result is not physical acceptance.
- Probe every exported MP4 with `scripts/qa/validate-export.py` (ffmpeg 9.1)
  and keep outputs in the outside-repo evidence folder.
- Do not dispatch or build a production AAB, upload to Play, or publish
  without explicit owner authorisation.
- Preserve feature freeze, zero added spending, signing identities and
  offline operation.
