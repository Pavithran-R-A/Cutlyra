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

Executed 2026-12-17 on QA3 code `919b2b8b3f74a8c10a16e895f99cf13d527834e1`
(main `6197e6e2`, CI green) after the owner enabled Install via USB.
Evidence: `Downloads/cutlyra-qa-evidence-2026-12-17/qa3-919b2b8b/`.

| # | Check | Method | Result |
| --- | --- | --- | --- |
| 1 | Install and coexistence | Verified preconditions above; 7 packages and 7 projects intact | PASS — `adb install -r` Success; APK SHA-256 `1907fc8d…4514a`; `lastUpdateTime` 2026-12-17 08:38:28; `firstInstallTime` 2026-11-18 20:03:45 preserved; 7 packages present; projects intact (list showed Project 19, Product Ad, Minimal Slideshow, Cinematic Intro, Travel Montage, Birthday Wish, Short Hook, Reel Pop, Project 17, 18, 15, 6, 16, 14, 13, 12, 11, 10, 9, …) |
| 2 | Product Ad template export | Apply Product Ad (portrait, 720p). Expected compressed end about 11.6 s, not 5.6 s / 676,642 B. Probe duration, frame count and held first segment; validator PASS | PASS — `Cutlyra-59944df8…mp4`, 1280x720 rotation -90 (display 720x1280), 11.600 s, 348 frames, 1,245,687 B; validator PASS (`--expect-streams 1 --allow-no-audio`, video-only by template definition) |
| 3 | Freeze Frame | Project 17, Play about 3 s, Pause mid-clip, Edit → Freeze (`462 852 638 962` area), duration 00:10 → 00:11, export 720p. Probe held frame and silent hold; audio before/after kept | FAIL — Freeze applied in Edit at 00:09, hold 1.0 s, editor duration 00:10 → 00:11. Export `Cutlyra-c2fdddb8…mp4` (1280x720, 11.04 s, 249 frames, audio+video): video static ~10.0–10.9 s (PSNR 55–82 dB vs 19–24 dB with motion), audio silent during hold, audio before/after kept. Validator FAIL [INTEGRITY]: full decode error `non monotonically increasing dts to muxer in stream 0: 298 >= 298` (video-only `-an` reproduces, audio `-vn` clean). Clean Project 17 baseline before Freeze (`Cutlyra-d9682911…mp4`, 10.0 s) passed validator |
| 4 | Reverse | Project 17, Edit → Reverse, wait for progress to finish, probe reversed frame order; export 720p and probe order + audio | FAIL — Edit → Reverse shows error `startMs and endMs are required` on Project 17 (10 s) and on a fresh disposable video project (Project 28). The clip is unchanged; exported `Cutlyra-d975e734…mp4` is identical to baseline (same 4,973,016 B, PSNR inf at equal timestamps; validator PASS). Root cause: Capacitor 8 `PluginCall.getLong(name)` accepts only `Long`; JS integer numbers arrive as `Integer` (or `Double`), so `NativeBridgePlugin.reverseVideo` (`NativeBridgePlugin.kt` 1649–1660) sees `startMs`/`endMs` as absent and rejects INVALID_ARGS. Same `getLong` pattern at lines 285 and 1458 (with `?: 0L` defaults). Needs code fix + RED test + rebuild/reinstall + retest |
| 5 | Minimal Slideshow re-export | Apply, fill 4 photos, export 720p. Expected 14.2 s, 720x720 (or chosen preset), square canvas, no audio by template definition | PASS — `Cutlyra-066ae5a9…mp4`, 720x720, 14.200 s, 426 frames, 908,961 B; validator PASS (`--expect-streams 1 --allow-no-audio`). Note: template text clip ends at 15.50 s while visual end is 14.20 s; the export sheet shows the caption-overflow warning and "Export anyway with truncated text". Export of the 4-photo slideshow took several minutes on device; file appeared after completion, no crash |
| 6 | Poetry Quote | Apply, fill 2 images, export. Expected compressed end 14.0 s, portrait | PASS — `Cutlyra-df19ef77…mp4`, 1280x720 rotation -90 (display 720x1280), 14.000 s, 420 frames, 2,259,134 B; validator PASS |
| 7 | Before & After | Apply, fill 2 videos, export. Expected compressed end 9.5 s, portrait | PASS — `Cutlyra-57d1b3c3…mp4`, 1280x720 rotation -90 (display 720x1280), 9.500 s, 285 frames, 1,475,282 B; validator PASS |
| 8 | Daily Vlog | Apply, fill 4 videos, export. Expected compressed end 22.5 s, landscape | PASS — `Cutlyra-64018fe8…mp4`, 1280x720, 22.500 s, 675 frames, 2,861,005 B; validator PASS |
| 9 | Celebration Montage | Apply, fill 4 photos, export. Expected compressed end 16.5 s, landscape, graphics visible in probe | PASS — `Cutlyra-0e841df7…mp4`, 1280x720, 16.500 s, 495 frames, 989,007 B; validator PASS |
| 10 | Filmstrip thumbnails | Open a video project; capture screenshot showing real frames in the clip strip, not placeholders. Save screenshot outside the repo | PASS — Project 17 editor screenshot `FreezeReverse/filmstrip-project17-editor.png` (valid PNG 1080x2400; timeline strip pixel variance 5513.6, 5665 unique colours — real frames, not flat placeholders) |
| 11 | Missing-media recovery | Rename/remove one test asset through supported app flow, reopen clip; Edit shows "Relink media"; relink a replacement and export succeeds. Never delete owner originals | FAIL on QA3 `3336daa4` (2026-12-17), fixed in PR #181, physical retest pending. Repro: renamed Project 28's custody proxy in `no_backup/proxies`, reopened clip → Edit showed "Replace" (no "Relink media"), Preview EDL accepted the project, Export video → `Export failed: Asset loader error`. Root cause: `isClipMediaMissing` and `buildNativeEdlAssetResolver` checked metadata/path only, never backing-file existence. Fix: `probeMissingMediaFiles` checks the custody file via HEAD on the playback URL (200 vs 404), Edit shows Relink media, export preflight refuses with the `missing-source-uri` message. File restored. PR #181 merged `5e71cb8d`; QA3 APK run 50449061430 built (SHA-256 `0f2c6be0…46ab`). Install/retest blocked: adb reports the POCO `unauthorized` (owner must unlock and allow USB debugging). Relink replacement + export still to retest |
| 12 | Speed ramp / keyframes export | Apply ramp + keyframe on a clip; export and probe values changed over time (engine CI-covered; physical UI journey) | PARTIAL / FAIL — ramp applied via Edit → Curve graph drag (average 1.61×, editor 00:08; source 14.2 s → 8.82 s). Export `Cutlyra-5d7709f3…mp4` 720x720, 8.82 s, 264 frames, video-only (source clip has no audio). Validator FAIL [INTEGRITY]: same non-monotonic DTS error (`59 >= 59`). Volume keyframes not exercised |
| 13 | EQ / ducking / noise reduction | Toggle EQ preset, ducking with voiceover role, NR enable; export and probe audible effect. Listening check is owner-only | PARTIAL — Project 17: Equalizer "Vocal" + Noise reduction on (Strength 12 dB, UI showed "Processed"); export `Cutlyra-c19d677e…mp4` 1280x720, 10.04 s, audio+video, validator PASS. Audio mean −21.2 → −39.0 dB; low band (−27.2 → −45.0 dB) and high band (−64.9 → −79.2 dB) changed. Ducking not exercised (needs music bed + dialogue/voiceover); listening owner-only |
| 14 | Animated graphics motion | Insert an animated graphic; export and probe frames differ over time | NOT RUN — the six animated graphics exist in the engine registry and tests only (ids `pulsing-heart`, `spinning-star`, `bouncing-arrow`, `confetti`, `rotating-ring`, `checkmark-pop`); no UI panel or template inserts them (templates use static heart/star graphics). Physical insert journey is not reachable on this build |
| 15 | Long-media waveform display | Import a long audio (> several minutes); confirm waveform draws and zooms without stall. Note >25 MB sources keep the flat placeholder by design | NOT RUN — no long-audio source on the device; import through the Files picker not exercised |
| 16 | Timeline responsiveness / accessibility | Single-pointer drag/scroll check; if possible TalkBack pass on toolbar, timeline, export Cancel (renders text "Cancel") | PARTIAL — single-pointer swipes on the timeline strip, panels and picker all worked without stall on QA3 `919b2b8b`; TalkBack pass NOT RUN (system accessibility settings not changed) |
| 17 | Export cancel and retry (owner) | Start export, cancel during progress, confirm no file and temp removed; retry during finalization if possible | NOT RUN — owner-only |
| 18 | Owner-only interactions | Pinch zoom + lift-one-finger pan, both trim handles, bundled-sound preview, voiceover record + playback, NR original/processed listening | NOT RUN — owner-only |
| 19 | Gate D6 | Run only if the storage safety condition holds; otherwise NOT RUN | NOT RUN — device ~86% used, 6.7 GB free; safety rule applies |

Session notes:

- Device `CIUWEMJBPBDUWC7D`; screen 1080x2400, MIUI gesture navigation
  (`navigation_mode=2`), app window `[0,96][1080,2304]`. Home cards and some
  WebView nodes report zero height under `uiautomator`; the session used
  coordinate taps. The bottom-most export button spans `[44,2235][1036,2304]`
  inside the app window; tapping it while the export sheet is idle can take a
  moment to register. If the export sheet appears unresponsive after tapping
  Export video with a pending overflow warning, a fresh app session
  (force-stop and relaunch) restored response; the Minimal Slideshow export
  then completed normally.
- Applying a template creates a new project (expected side effect); original
  projects (including Project 17 and earlier templates) were preserved.
- Template definitions carry no audio elements, so template exports are
  video-only and validated with `--expect-streams 1 --allow-no-audio`.
- No code changes were made in the first part of the second session
  (2026-12-17). Two physical blockers were confirmed on `919b2b8b`:
  (1) Reverse always rejects with `startMs and endMs are required`
  (Capacitor 8 `getLong` type mismatch — also defaulted Freeze
  `timestampMicros` to 0, so the hold came from frame 0; same call in
  voiceover duration and fps); (2) Freeze and speed-ramp exports fail
  `validate-export.py` full-decode integrity with a non-monotonic video
  timestamp error.

### Follow-up fixes (PR #180, merged as `3336daa4` on 2026-12-17)

- `PluginCallArgs` reads any finite JS number (Integer/Long/Double/Float/
  Short) for `startMs`, `endMs`, `fps`, `timestampMicros` and
  `maxDurationMs`. `PluginCallArgsTest`: 3 tests RED before the fix, GREEN
  after; full `:app:testDebugUnitTest` BUILD SUCCESSFUL.
- `validate-export.py` decode check now runs `ffmpeg -xerror -fps_mode vfr`:
  the exporter preserves source timestamps (no CFR conversion), so valid
  mixed-cadence VFR files are not re-gridded into fake dts collisions.
  Re-validated real files: Freeze PASS (basic+integrity+semantic), SpeedRamp
  PASS (basic+integrity), baseline and EQ+NR still PASS; truncated and
  corrupt copies still FAIL (rc 183).
- PR #180 checks: all 7 passed. Main CI on `3336daa4`: Bun CI 50043814550
  SUCCESS, Mobile CI 50043814604 SUCCESS.
- QA3 signed APK rebuilt from `3336daa4` (run 50048069858 SUCCESS; artifact
  `app-qa3.apk` SHA-256
  `e9695c853569f2217794a5d957a50c140e8179283e00b6aa3a06998739280fed`, signer
  cert `13457361f9f405147c8ada63de9c4ee876816383f403ffab9afd29324ce2f7cf`).
- Install and physical retest are BLOCKED: after the runner restart adb
  reports the POCO `unauthorized` (`adb install -r` refused). Owner must
  unlock the phone and allow USB debugging, then install with `adb install
  -r` (no uninstall, no data clear) and retest steps 3, 4 and 12 on QA3
  `3336daa4`.
- Verdict remains **NO-GO**. Steps 11, 14, 15, 17, 18, 19 are NOT RUN or
  owner-only; step 3 and 4 FAIL on `919b2b8b` (fix pending device retest);
  steps 12 and 13, 16 are PARTIAL.

## Physical retest on QA3 `3336daa4` (2026-12-17)

- APK `app-qa3.apk` (SHA-256 `e9695c853569f2217794a5d957a50c140e8179283e00b6aa3a06998739280fed`)
  installed with `adb -s CIUWEMJBPBDUWC7D install -r`; all 7 Cutlyra packages preserved.
- Step 3 Freeze Frame: PASS. At playhead 4.00 s, Edit → Freeze produced
  "Frozen at 4.00s — 1.0s silent hold" (hold from the playhead, not frame 0);
  the earlier `timestampMicros` default-to-0 bug is fixed. Freeze removed cleanly.
- Step 4 Reverse: PASS. Edit → Reverse on Project 17 (10.02 s) completed
  "Reversed 301 frames (10.02s)" without the `startMs and endMs are required`
  error. Exported `Cutlyra-edd24bd2…mp4` (1280x720, 10.03 s, video-only;
  reversed clips are silent) validates PASS (basic+integrity) with
  `scripts/qa/validate-export.py --fps 24`.
- The `PluginCallArgs` fix (PR #180, `3336daa4`) is verified on device for
  both `timestampMicros` and `startMs`/`endMs`.
- Verdict remains **NO-GO** until steps 11, 13 (ducking), 14, 15, 16 (TalkBack),
  17, 18 and Gate D6 storage are exercised.

## Rules

- Classify each row separately as PASS, FAIL or NOT RUN. An emulator or CI
  result is not physical acceptance.
- Probe every exported MP4 with `scripts/qa/validate-export.py` (ffmpeg 9.1)
  and keep outputs in the outside-repo evidence folder.
- Do not dispatch or build a production AAB, upload to Play, or publish
  without explicit owner authorisation.
- Preserve feature freeze, zero added spending, signing identities and
  offline operation.
