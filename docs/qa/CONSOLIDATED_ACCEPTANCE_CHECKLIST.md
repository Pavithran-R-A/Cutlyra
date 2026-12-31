# Consolidated release acceptance checklist - 2026-12-14 (reconciled)

> **Historical QA snapshot (2026-12-14, reconciled through 2026-12-23).** Permission
> statements below describe the then-current 0.1.x/QA3 builds. The 0.2.0 / versionCode 3
> Pro candidate does not declare or request `CAMERA` (removed in `091d20d1`); see
> `docs/release-ops/` and `qa-evidence/final-vc3/` for the current candidate.

Reconciled 2026-12-23: current release state lives in `docs/release-ops/RELEASE_STATE.json`. Main HEAD `60e0e270` (PR #197 docs-only ledger on code canonical `122b34fd`: PR #194 D-019 on PR #193 `53e30eae` D-020, PR #192 `df9009d0` D-018, PR #191 `850eb642` D-012). Main CI on `60e0e270`: Bun 51103565162, Mobile 51103564853 green. QA3 run 50980823043 (`122b34fd`, SHA-256 `65c2ab0d...6da02d`) is installed on the POCO (2026-12-22, data preserved, launch smoke passed). New-build evidence 2026-12-22/23 (evidence in `audit/qa3-122b34fd-physical-retests/`): emoji/rocket export PASS (`Cutlyra-39fd9241...mp4`, 2,878,726 bytes, 720x720, 11.197 s, 336 frames, mono audio); long-audio 8-min waveform PASS; animated two-keyframe rocket export PASS (`Cutlyra-5bcd1797...mp4`, 1280x720, 10.041 s, 241 frames; measured centroid motion); D-019 path-traversal and D-018 unsafe-extension archives rejected on device; export memory PSS 259,931 -> 610,915 peak -> 287,746 KB; accessibility UI-tree audit recorded. Still NOT RUN on the new build: low-storage refusal (storage 93% used), TalkBack runtime, full D1-D5 performance remeasure. Gate D6 remains NOT RUN (93% used); D-014 policy updated/deployed 2026-12-22, Play Data Safety wording owner action; two independent audits not done as independent; production AAB/Play upload not authorized. Verdict remains NOT GO.

Reconciled 2026-12-21 (earlier): main HEAD `d171db06` (docs-only PR #189); code canonical `28e31f45` (PR #188: D-013/D-016/D-017 hardening; CI Bun 50647225581, Mobile 50647225564 green). Signed QA3 on record is built on `3ecb649e`, before that hardening; rebuild QA3 from `28e31f45` for final physical verification. Older hashes below are history.

Reconciled 2026-12-17. Latest main `6197e6e2` (docs-only on `919b2b8b`; CI on `6197e6e2`: Mobile CI 49846986746 SUCCESS, Bun CI 49846986793 SUCCESS). Latest verified code `919b2b8b` (PR #179 merged; CI on `6197e6e2` above; PR/merge CI on `919b2b8b`: Bun CI 49835292898 SUCCESS, Mobile CI 49835292801 SUCCESS after one rerun of the R8 job). First R8 attempt crashed
with SIGSEGV in the emulator's platform codec (`libsfplugin_ccodec.so`,
`HGraphicBufferSourceWrapper::onInputBufferEmptied`, Surface teardown), not
a test assertion; API 35 passed and the same tree passed R8 on the PR run.
Earlier verified main `4e8bed4d` (docs-only on `db60b278`): Mobile CI
49706603804 SUCCESS, Bun CI 49706603809 SUCCESS. Code baseline `db60b278`
(PR #178 merged; PR checks on head `6f40765a` all green — Mobile CI
49578942721, Bun CI 49578942797). Earlier source `d47b1643` (PR #175
merged; Mobile CI 49253309872 and Bun CI 49253309897 SUCCESS).
QA3 run 49592080663 succeeded from ref `main` at `abca2a53` (docs-only
on `db60b278`); APK SHA-256
`1907fc8d55dd4dfa2eba88f2058000f3305f82474274d30c8ec381250594514a`, cert
`13457361…f7cf`, package `app.cutlyra.editor.qa3` 0.1.1 / 2, verified
locally. Installed on POCO `CIUWEMJBPBDUWC7D` on 2026-12-17 (device-scoped
`adb install -r`, Success; `lastUpdateTime` 2026-12-17 08:38:28;
`firstInstallTime` 2026-11-18 20:03:45 preserved; 7 packages; projects
intact) after the owner enabled MIUI Install via USB. Earlier install
attempts were blocked by `INSTALL_FAILED_USER_RESTRICTED`. Earlier
QA3 run 49303794121 from `d47b1643` (`c5cd18ba…1fa1`). Physical rows
below are QA3 `a76dae0c` unless marked `d47b1643` or `919b2b8b`.

Single list of everything that must be true before the production AAB. Update
a row only with real evidence; "engine covered by CI" is not acceptance for a
UI journey.

Source of truth for the export gates: `docs/qa/PHYSICAL_EXPORT_ACCEPTANCE_RUNBOOK.md`.
Lifecycle rules and their tests: `docs/qa/EXPORT_LIFECYCLE_QUALIFICATION.md`.

## 1. Source and CI

| Requirement | Status | Evidence |
| --- | --- | --- |
| Feature freeze respected (no new features) | HOLDING | only export-lifecycle fixes and QA docs since `5ca8b4f2` |
| Main CI green, seven checks | PASS at `6197e6e2` | Main CI on `6197e6e2`: Mobile 49846986746 SUCCESS, Bun 49846986793 SUCCESS. PR #179 merge CI on `919b2b8b`: Bun 49835292898 SUCCESS, Mobile 49835292801 SUCCESS (R8 rerun). Earlier: `4e8bed4d`, `db60b278` (PR #178 merged; PR head `6f40765a`: Mobile CI 49578942721, Bun CI 49578942797), `d47b1643`, `ba8c6291`, `9ac10d27` (see lifecycle doc) |
| Still-image export defect + hardening (PR #177/#178) | PASS (CI + physical) | PR #177 → `292b96dc`; PR #178 → `db60b278`. Container-probe materializer, semantic pre-publication verifier (bounded tolerances, no silent audio pass), full mixed-media matrix. See `PR177-PR178-STILL-EXPORT-HARDENING.md`. Physical Product Ad retest PASS on QA3 `919b2b8b` (2026-12-17): `Cutlyra-59944df8…mp4`, 11.600 s, 348 frames, 1280x720 rot -90, validator PASS |
| Export lifecycle PR green | PASS | PR #168 → `2086943b` (seven checks green); PR #169 → `4ca5bb2e` (seven checks green, API 35 15m18s, R8 19m5s) |
| Session-owned overlay resources (late callback from an old attempt) | PASS (CI) | PR #170 -> `9ac10d27`: `ExportResources` + `ExportOverlaySessionIsolationInstrumentedTest`; API 35 + R8 green after the `release()`-hook fix (`71bfafca`) |
| Export validator qualified | PASS (local, ffmpeg 9.1) | `scripts/qa/test-validate-export.py`: 15 cases incl. `--video-duration` split (PR #174); old defective B3 files FAIL it as expected |
| QA gap closure tests (PR #179 → `919b2b8b`) | PASS (CI) | Template EDL strict validation + compressed end for all 12 templates (incl. the five pending physical exports), long-media waveform bucketing/cache bounds, EditPanel missing-media relink label; 16 focused tests pass locally and on API 35 + R8. Physical journeys still NOT RUN |
| No weakened tests | HOLDING | new tests added; none relaxed |

## 2. Export lifecycle (source level)

| Requirement | Status | Evidence |
| --- | --- | --- |
| One terminal outcome per attempt, including cancel | PASS (JVM + review) | `ExportSessionTest` 5/5 |
| Cleanup once: audio pins, overlay bitmaps, temp file, slots | PASS (JVM + review) | `ExportSessionTest`, `ExportWorkspaceTest` |
| Cancel then immediate retry | PASS on CI emulator | `ExportCancellationInstrumentedTest` (PR #168) |
| Progress stops after terminal | PASS on CI emulator | same test |
| Stale callbacks cannot affect a newer export | PASS (JVM + CI, PR #170) | session identity checks; `ExportOverlaySessionIsolationInstrumentedTest` (cancel A → start B at once → A's late callback → B's pixels correct) |
| Workspace ownership protects encoding/verifying/publishing outputs | PASS (JVM) | `ExportWorkspaceTest` 7/7 |
| Orphan recovery after process death | PASS (JVM + device) | `removes_aged_abandoned_outputs_only`; Gate C4 on POCO `a76dae0c` (force-stop orphan swept at next export start) |
| Long composited timeline exports without lost layers | PASS on CI emulator (API 35 + R8) | `ExportLongCompositeInstrumentedTest` (PR #169) |
| Overlay bitmaps recycled once per attempt, never by another attempt | PASS (JVM + CI) | `ExportResourcesTest` 6/6, `ExportSessionTest` 6/6, `ExportOverlaySessionIsolationInstrumentedTest` (PR #170) green on API 35 + R8 |

## 3. Export blocker (physical)

| Gate | Status |
| --- | --- |
| P6 720p ×3 | PASS (POCO, QA3 `ba8c6291`, 2026-12-13) |
| P6 1080p ×3 | PASS (POCO, QA3 `ba8c6291`, 2026-12-13) |
| P3 control, single-clip control | PASS (POCO, QA3 `ba8c6291`, 2026-12-13) |
| Repeated-source (B3) / different-source (B4) multiclips | PASS `a76dae0c` — B3 `Cutlyra-9116b069…` nb=1207, validator PASS; B4 `Cutlyra-38e012ba…` 130 s validator PASS. Defect files (B3 run 1/2) kept on record |
| VFR source (B6), portrait project (B5) | PASS `a76dae0c` — B6 `Cutlyra-fe3da137…` validator PASS; B5 PASS-WITH-NOTE (stored 1920x1080 rot -90, autorotated 1080x1920, centre YAVG 127.315 vs 127.312) |
| Composited long timeline (B7) | PASS `a76dae0c` — plain + PiP overlay validator PASS `--duration 130`; crossfade PASS (`Cutlyra-9db53bde…`, frame YAVG steps) after Play-to-boundary method. ~1 GB compositor peak observed (Gate D2) — see runbook |
| Cancel mid-export, retry, orphan cleanup (Gate C) | PASS `a76dae0c` — C1 cancel→no file/temp removed; C2 immediate retry `Cutlyra-c1c9ea51…` validator PASS; C4 force-stop orphan swept at next export. C1 latency NOT measured (no cancel timestamp saved) — do not claim ~1 s. C3 = ordinary retry after finalization, NOT retry during finalization (`Cutlyra-387acd98…` validator PASS) |
| Memory: D1(40s)/D2(130s)/D3(195s)/D4(325s)/D5/D6 | PASS `a76dae0c` — D1 pre 225001→post 235706 KB; D2 peak ~916142 KB end 201602 KB (compositor peak ~712 MB GL); D3/D4 within ±80 MB; D5 10 cycles drift +8332 KB, pid stable. D6 NOT RUN (storage rule: ~6.9 GB free, 87% used) |
| 4K | NOT QUALIFIED (safe refusal proven) |

## 4. Application journeys

Evidence classes: **PASS** = observed on the POCO with a result; **CI** = the
engine/behaviour is covered by an instrumented test but the UI journey was
not driven; **NOT RUN**.

| Journey | Status | Note |
| --- | --- | --- |
| Open / play / split / undo / redo / save / reopen | PASS | `RELEASE_QUALIFICATION_2026-12-09-PHYSICAL.md` |
| Media import (single), GIF import, multi-select import | PASS | same document |
| Export (480p / 720p / 1080p presets, resolution agreement) | PASS (files ffprobe-verified) | retest addendum `aa68d1c7` |
| Templates: Romantic Memories apply | PASS | same document |
| Templates: Reel Pop, Short Hook, Birthday Wish, Travel Montage, Cinematic Intro | PASS `a76dae0c` (exported MP4 probed + validated; see RESULTS.txt). Birthday Wish PASS-WITH-NOTE: video-only by definition (2 image slots + text + graphic, no audio element), validator `--expect-streams 1` |
| Templates: Minimal Slideshow re-export, Poetry Quote, Before & After, Daily Vlog, Celebration Montage | PASS `919b2b8b` (POCO, 2026-12-17) | Applied via UI and exported on QA3 `919b2b8b`; all probed and validator PASS (`--expect-streams 1 --allow-no-audio`; templates have no audio element). Minimal Slideshow `Cutlyra-066ae5a9…`: 720x720, 14.200 s, 426 frames; Poetry Quote `Cutlyra-df19ef77…`: 1280x720 rot -90, 14.000 s, 420 frames; Before & After `Cutlyra-57d1b3c3…`: 1280x720 rot -90, 9.500 s, 285 frames; Daily Vlog `Cutlyra-64018fe8…`: 1280x720, 22.500 s, 675 frames; Celebration Montage `Cutlyra-0e841df7…`: 1280x720, 16.500 s, 495 frames. Evidence `qa3-919b2b8b/` |
| SRT import | PASS | same document |
| SRT/VTT export end-to-end | PASS `a76dae0c` — SRT export byte-identical, VTT export correct (SAF appended `.txt`); burn-in export lower-band pixel delta inside cues, 0.00 outside |
| Captions panel / styles | PASS `a76dae0c` — SRT import (3 cues), Bold Highlight chip, SRT/VTT export, burn-in pixels (see above) |
| Crop / Fit-Fill | PASS (export pixels) `a76dae0c` — portrait source in 16:9 canvas: FIT pillarbox corners 0.0, FILL corners content. %-crop export NOT separately probed |
| Masks / chroma key | Chroma PASS (export effect) `a76dae0c` (TL 97.3→73.77). Masks: no panel in current tab set — NOT RUN |
| Speed ramps / keyframes | CI (engine export + TS); physical ramp applied on QA3 `919b2b8b` (2026-12-17); validator fixed in PR #180 (`3336daa4`), physical retest pending | Ramp applied via Edit → Curve drag (1.61× average; 14.2 s → 8.82 s, `Cutlyra-5d7709f3…mp4`, 720x720, video-only since source has no audio). The export is valid VFR (packets strictly increasing, 0 duplicates); it only failed the validator's CFR re-grid (`59 >= 59`). `validate-export.py` now decodes with `-fps_mode vfr` (PR #180) and this file PASSes (basic+integrity); truncated and corrupt files still FAIL. Device retest on QA3 `3336daa4` pending (phone unauthorized). Volume keyframes NOT RUN physically. CI: `ExportSpeedRampInstrumentedTest`, `ExportVolumeKeyframesInstrumentedTest`, `ExportOverlayPrimaryPadInstrumentedTest` (keyframed overlay), `keyframe-eval-parity.test.ts`, `animated-params.test.ts`, `volume-keyframes.test.ts` |
| Freeze frame / reverse | PASS physically on QA3 `3336daa4` (2026-12-17). (a) Reverse: Edit → Reverse on Project 17 completed "Reversed 301 frames (10.02s)" without the `startMs and endMs are required` error; exported `Cutlyra-edd24bd2…mp4` (1280x720, 10.03s, video-only, reversed clip is silent) validates PASS (basic+integrity, `validate-export.py --fps 24`). Root cause fix PR #180 (`PluginCallArgs` reading any finite Number for `startMs`/`endMs`/`fps`/`timestampMicros`/`maxDurationMs`) verified on device. (b) Freeze: at playhead 4.00s applied "Frozen at 4.00s — 1.0s silent hold" (hold from playhead, not frame 0); the earlier `getLong` bug is fixed. Validator integrity failure on VFR exports resolved by `-fps_mode vfr`. Earlier PR #175 custody-relative path fix still applies |
| EQ / ducking / noise reduction | PARTIAL physically on QA3 `919b2b8b` (2026-12-17) | Project 17: Equalizer "Vocal" + Noise reduction (Strength 12 dB, UI "Processed"); export `Cutlyra-c19d677e…mp4` 10.04 s audio+video validator PASS; audio mean −21.2 → −39.0 dB, low/high bands changed. Ducking not exercised separately; NR listening is owner-only. CI: `ExportEqInstrumentedTest` (incl. keyframes/fade/ducking/ramp), `ExportDuckingInstrumentedTest`, `ExportNoiseReductionInstrumentedTest`, `NoiseReductionPanelInstrumentedTest` (API35+R8), `eq-panel.test.tsx`, `noise-reduction-panel.test.tsx` |
| Animated graphics motion | CI (render-time variance) — physical motion NOT RUN; no UI entry point | `graphics/__tests__/animated.test.ts` proves six animated graphics change between t=0 and t=0.5 and are deterministic; `visual-overlay.test.ts` covers graphic raster plan. The six animated definitions (`pulsing-heart`, `spinning-star`, `bouncing-arrow`, `confetti`, `rotating-ring`, `checkmark-pop`) are not referenced by any UI panel or template (templates use static heart/star), so the physical insert journey is not reachable on QA3 `919b2b8b` |
| Missing-media recovery | PASS physically on QA3 `5e71cb8d` (2026-12-19) | PR #181 (`probeMissingMediaFiles`: HEAD on playback URL 200 vs 404; Edit shows Relink media; resolver refuses a dead sourceUri). QA3 APK run 50449061430, SHA-256 `0f2c6be0…46ab`, installed with `adb install -r` 2026-12-19 11:13:01 (firstInstallTime 2026-11-18 preserved, 7 packages, 159 gallery files intact). Physical journey on Project 28: renamed its custody proxy, reopened clip → Edit showed "Relink media"; Preview EDL output refused with `Can't export: clip “1000219280.mp4” (video) points at media whose file is no longer available…`; tapped Relink media → picked agent fixture `cutlyra-relink-fixture.mp4` (10 s test pattern, `/sdcard/Download`) via the system Photo Picker → clamp prompt "Shorten the clip to 6.2s" → Shorten clip → "Clip media replaced, shortened, and saved." and label back to "Replace". Export 720p `Cutlyra-8506076e-1fde-4145-b5e6-1bbac4c46c48.mp4` (720x720, 6.218 s, 186 frames, audio+video) validates PASS (basic+integrity+semantic; audio RMS −21.1 dB, peak −17.83 dBFS). Original proxy restored; fixture left in Downloads |
| Long-media waveforms | CI (bucketing + cache bounds) — physical visual NOT RUN | `waveform-summary.test.ts` (2026-12-16): 4-hour source bounded buckets, 2x retime bar mapping, peak/RMS sampling, 16-entry cache, abort, >25 MB refusal. Physical (2026-12-17): no long-audio source on device; Files-picker import not exercised |
| Timeline responsiveness / accessibility | PARTIAL — single-pointer swipes on timeline strip, panels and picker worked on QA3 `919b2b8b` (2026-12-17); TalkBack audit NOT RUN (system settings not changed). Zero-bounds WebView nodes are an automation-read limitation (see matrix correction). Source check 2026-12-16: export Cancel button renders text "Cancel" (`progress-overlay.tsx`); earlier note that it had no text was a tree-read miss | |
| Filmstrip thumbnails (real frames) | PASS physically on QA3 `919b2b8b` (2026-12-17) | Project 17 editor screenshot `qa3-919b2b8b/FreezeReverse/filmstrip-project17-editor.png` (valid 1080x2400 PNG); clip strip pixel variance 5513.6, 5665 unique colours — real frames, not flat placeholders. CI: `MediaPipelineInstrumentedTest` (`ThumbnailStripGenerator` frames/timestamps), `thumbnails.test.ts`, `thumbnail-strip.test.ts` |
| Animated graphics / stickers / shapes / emoji | PASS (insert) | motion not verified on device; render-time variance CI-covered above |
| Backup/restore round-trip | PASS (earlier evidence 30–42) | not repeated this cycle |
| Combined multitrack editing | PASS (20 s project with text/shapes/captions) | |
| Export cancel and retry (UI) | CI (engine) + owner — device UI flow NOT RUN | `ExportCancellationInstrumentedTest`; Gate C on `a76dae0c`; strict during-finalization retry and UI cancel/retry remain owner-session items |

## 5. Owner session (never automated, never inferred)

| Check | Status |
| --- | --- |
| Timeline pinch + lift-one-finger pan | NOT RUN |
| Both trim handles | NOT RUN |
| Audible bundled-sound preview | NOT RUN |
| Voiceover record + playback | NOT RUN |
| Export cancel + retry | NOT RUN |
| Noise-reduction original/processed listening | NOT RUN |

## 6. Packaging

| Requirement | Status |
| --- | --- |
| QA3 APK for the final SHA, signer `13457361…e2f7cf`, package `app.cutlyra.editor.qa3` | BUILT — run 49592080663 from `abca2a53` (on `db60b278`), SHA-256 `1907fc8d…4514a`, cert verified locally (apksigner v2). Previous: run 49303794121 from `d47b1643`, SHA-256 `c5cd18ba…1fa1`; run 49138743890 from `a76dae0c` |
| Install with device-scoped `adb install -r`, projects intact | PASS for QA3 `919b2b8b` (2026-12-17 08:38:28, lastUpdateTime updated, firstInstallTime 2026-11-18 preserved, 7 packages, projects intact) and for `a76dae0c` (2026-12-14 10:52:17). QA3 `d47b1643` and earlier blocked attempts by MIUI `INSTALL_FAILED_USER_RESTRICTED` resolved after the owner enabled Install via USB |
| Production AAB `app.cutlyra.editor` 0.1.1 / 2 via `play-bundle.yml`, verified (signature, bundletool, 16 KB ELF, model, legal) | NOT BUILT |
| Play upload | NOT AUTHORISED |

## 7. Verdict

**NOT GO yet.** (status unchanged; see Update 2026-12-19 below for current CI/main state.)
rule). Main is `3336daa4` (PR #180 merged 2026-12-17; Bun CI 50043814550 and
Mobile CI 50043814604 green on main). QA3 `919b2b8b` on the POCO gave PASS
for install, Product Ad, five template exports, filmstrip screenshot and
EQ+NR. **Two blockers found on `919b2b8b` are fixed in `3336daa4`:**
(1) native `PluginCallArgs` reads JS integer numbers for Reverse, Freeze
source instant, voiceover duration and fps (RED→GREEN unit tests); (2)
`validate-export.py` decodes VFR with `-fps_mode vfr`, so valid mixed-cadence
exports pass while corrupt files still fail. Signed QA3 was rebuilt from
`3336daa4` (run 50048069858, APK SHA-256
`e9695c853569f2217794a5d957a50c140e8179283e00b6aa3a06998739280fed`, signer
unchanged) but install and device retest are blocked: adb reports the POCO
`unauthorized` after the runner restart (owner must unlock the phone and
allow USB debugging). Still outstanding: physical retest of steps 3, 4, 12;
steps 11 (relink state not reachable via media-file rename), 12 keyframes,
13 ducking, 14 animated graphics (no UI entry), 15 long waveforms, 16
TalkBack, 17–18 owner-only, 19 Gate D6 (NOT RUN, ~86% used / 6.7 GB free).
Production AAB not dispatched (needs explicit owner authorisation). No Play
upload authorised.

## Update 2026-12-19 (R8 success + QA3 dispatch)

- Mobile CI run 50458333683 now COMPLETE SUCCESS on `3ecb649e`: all four jobs green — Android debug APK, iOS simulator (unsigned), Android instrumentation (API 35 emulator), Android instrumentation (R8 test variant, job 155728319319, run_attempt 3). Bun CI 50458333792 also SUCCESS on the same SHA. Main HEAD confirmed `3ecb649e`, no newer commits on origin/main.
- R8 flake analysis (preserved evidence, not a code fix): the two earlier failed attempts on the same SHA are classified as emulator/R8 flakiness, not regressions:
  - Attempt 1 (job 155693284236): `EdgeToEdgeSystemBarInstrumentedTest.projectListChrome_andEditorTopBar_stayBelowTheStatusBar` timed out after 60 s waiting for `+ New project`; current window was the launcher (app not foreground); 177/178 passed. Cause: slow/cold emulator launch or app not reaching foreground in time — not an assertion failure. Passed on run_attempt 3.
  - Attempt 2 (job 155723154947): `ExportDuckingInstrumentedTest > attack_and_release_are_ramps_not_steps` FAILED then "Test run failed to complete. Instrumentation run failed due to Process crashed" (29/178 completed). Cause: likely native codec/process crash on the emulator under R8; no crash trace captured in the log. Passed on run_attempt 3. No Android code changed between the failing and passing attempts (same SHA, same workflow).
  - Neither failure is a #182/#183 regression: PR #183 changed editor-core TS only; the API 35 instrumentation job passed for the same commit; both failing tests passed in earlier R8 runs. No test was weakened or skipped.
  - Residual risk: the flakiness is not root-caused. If it recurs on a future commit, capture the full crash trace (logcat / `dumpsys activity exit-info`) before treating it as a code defect. No code change made.
- QA3 build 50476650267 (job 155749463778) completed SUCCESS for `3ecb649e`. Artifact verified locally: SHA-256 `240af725d844916c04740c89c0c255e568b2ea484eac290995b4eeccae93f601` (matches `qa3-apk.sha256`), signer cert SHA-256 `13457361f9f405147c8ada63de9c4ee876816383f403ffab9afd29324ce2f7cf` (matches pinned), package `app.cutlyra.editor.qa3`, versionName `0.1.1`, versionCode `2`.
- Device storage (read-only, 2026-12-19): `/data` 48 G, 43 G used, 4.1 G free, 92% used. `/data/local/tmp` is 527 M and holds disposable agent artifacts: old QA3 APK `app-qa3.apk` (124 M), `ninninest-*.apk` (≈380 M total, a different app), old screenshots (≈0.8 M), `inst*.log` / `j*.xml` dumps, `manifest_pulled.bin`. None of these are owner media or app-private data. Cleanup is NOT performed without owner authorization; estimated recoverable ≈ 512 M if authorized. Gate D6 remains NOT RUN.
- Install (device-scoped, no uninstall/clear data): `adb -s CIUWEMJBPBDUWC7D install -r` SUCCESS at 2026-12-19 16:10:14. `firstInstallTime` preserved (`2026-11-18 20:03:45`), `lastUpdateTime` updated. 7 Cutlyra packages still present. App launched (`MainActivity` resumed) and Project 17 opened.
- Physical retests still pending on this QA3 build: PR #182 long-audio waveform, PR #183 emoji sticker export, animated rocket export, and owner listening/interaction/accessibility checks. No export was run in this step.
- Gate D6 remains NOT RUN (storage unsafe: 92% used / 4.1 G free). `/data/local/tmp` 527 M disposable artifacts await owner authorization for cleanup.


- Main HEAD: `3ecb649e` (PR #183, emoji sticker export drawImage fix) + `f3e5744e` (PR #182, waveform canvas cap). Bun CI `50458333792` SUCCESS for `3ecb649e`. Mobile CI `50458333683` first R8 attempt FAILED in `Android instrumentation (R8 test variant)` only; API 35, debug APK and iOS jobs passed.
- R8 failures (analyzed from logs): first attempt `EdgeToEdgeSystemBarInstrumentedTest` timed out waiting for `+ New project` while launcher was foreground (177/178 passed). Rerun (job 155723154947) failed differently: `ExportDuckingInstrumentedTest > attack_and_release_are_ramps_not_steps` FAILED then instrumentation process crashed (29/178 completed). No Android code changed by PR #183 (`3ecb649e` vs `f3e5744e` delta is editor-core TS only); normal API 35 instrumentation passed for the same commit; both failing tests passed in earlier R8 runs. Classification: emulator/R8 flakiness, not a #183 regression. Second rerun triggered — confirm result before dispatching QA3.
- QA3 on device: `5e71cb8d` (`0f2c6be0…46ab`) installed on `CIUWEMJBPBDUWC7D` (device-scoped `adb install -r`, 7 packages preserved). New QA3 build from `3ecb649e` is blocked until main Mobile CI is fully green and the `qa3-signing` environment is approved by owner.
- Objective audio evidence (outside repo, `cutlyra-qa-evidence-2026-12-17/qa3-5e71cb8d/AudioQA/`, not a listening verdict): ducking-on/off exports both validator PASS; 440 Hz music band -12.08 dB with ducking on vs off, 710 Hz dialogue unchanged. Voiceover take `voiceover-take.wav` 4.46 s, 44100 Hz mono, RMS -8.31 dB, peak 0.00 dBFS; inserted/removed cleanly in editor flow. Bundled sounds: 8 WAVs valid/non-silent, expected frequencies, peak -4.44 dB, RMS about -7.6 dB (`bundled-sounds.json`).
- Automated gesture evidence (agent-driven, not owner subjective confirmation): timeline pan moved scroll 764→956; pinch zoom width changed 300→952; trim end 11.197→10.464; trim start 6.197→6.697; undo restored 6.197/11.197. Owner still needs to confirm physical pinch + lift-one-finger pan feel and both trim handles on device.
- TalkBack/accessibility: nodes audited via ADB; original settings restored exactly (`enabled_accessibility_services=eu.darken.sdmse/eu.darken.sdmse.automation.core.AutomationService`, `accessibility_enabled=0`, `touch_exploration_enabled=0`, granted/bound services restored). No system settings left changed.
- Gate D6: still NOT RUN. Device storage is ~4.1 GB free / 92% used (`/data` 48G, 43G used). Do not run D6; do not delete personal data.
- Live Project 28 state on device: main clip `1000219295.mp4`, rocket sticker, music audio element present; roles neutralized and ducking disabled (cleanup after audio objective checks). No owner data deleted.

Still required before RC qualification: green Mobile CI rerun for `3ecb649e`; owner-approved QA3 dispatch/build from green main; device-scoped install of that QA3; physical retests for PR #182 waveform, PR #183 emoji sticker export, animated rocket export, and owner listening/interaction checks; Gate D6 decision by owner (storage). No Play upload/publication without explicit owner authorization.

## Update 2026-12-20 (physical QA3 retests + emulator instrumentation)

- Physical retests on QA3 50476650267 (`3ecb649e`) on `CIUWEMJBPBDUWC7D`, agent-driven via ADB on the owner-unlocked device:
  - PR #182 long-audio waveform — **PASS**: generated 8-min 440 Hz mono MP3 (3.84 MB, below the 25 MB waveform cutoff), pushed to `/sdcard/Download`, imported through Audio → Import audio from Files; clip placed at 1 s, authored timeline length 08:01. Waveform strip drawn at 00:05–00:09 and at 01:44; timeline scrolls to the end (`08:01`); app PSS 332,254 KB → 331,884 KB, no stall or crash. Two-finger pinch zoom was not driven (ADB cannot inject multi-touch); zoom stays CI-covered. The pushed fixture was removed after the test.
  - PR #183 emoji sticker export — **PASS**: inserted via Stickers → Emoji → Rocket; exported 720p 1280x720@24 MP4 `Cutlyra-67b89bec-bc54-4818-9878-b9eae5dc4b97.mp4`. Rocket visible in frames 0–3.5 s (default 3 s sticker clip), decode OK. `validate-export.py` reports only `[SEMANTIC]: no audio stream` because this test project has no audio (expected).
  - Animated rocket export — **PASS**: two keyframes (0 s at left, 1 s after dragging the rocket right); export `Cutlyra-1fa19de4-8b49-4e70-ad84-f92034c47553.mp4`. Measured rocket-colour centroid moved smoothly: (279.7,125.0) at 0 s → (649.8,190.8) at 1.0 s → (830.0,233.9) at 1.5 s; frames at 0.5 s and 1.0 s visually confirm motion. Decode OK; only `no audio stream` semantic flag (silent test project).
  - Evidence saved in `audit/qa3-3ecb649e-physical-retests/` (screenshots, extracted frames, exported MP4, `rocket-centroid.txt`, emulator results).
  - Device state after retests: 7 Cutlyra packages preserved; `/data` 44 G used / 3.8 G free / 92%; Gate D6 still NOT RUN. Project 17 on device now holds the rocket sticker with 2 keyframes and the 8-min test audio clip (test state); both new exported test videos remain in `/sdcard/Movies/Cutlyra/`. No owner data deleted.
- Emulator `cutlyra_ci35` (debug build, current `main` `3ecb649e`) instrumentation:
  - Root cause of the earlier `NoiseReductionPanelInstrumentedTest` failure: the previously installed debug APK carried a stale web bundle (`assets/public` dated 2026-11-28, no Noise reduction row). Rebuilt with the canonical flow (`bun run build`, `cap sync android`, `./gradlew :app:assembleDebug :app:assembleDebugAndroidTest`), reinstalled with `adb -s emulator-5554 install -r`; the test now passes 2/2. No product code or test change was needed.
  - Build note: the root `assembleDebugAndroidTest` task fails on `:capacitor-cordova-android-plugins:checkDebugAndroidTestDuplicateClasses` (duplicate Kotlin stdlib classes in that plugin subproject); `:app:assembleDebug` / `:app:assembleDebugAndroidTest` build successfully.
  - Remaining 20 instrumented classes on the debug build all PASS (0 fail): ExportCrossfadeLuminance (7), ExportFraming (1), ExportGeometry (4), ExportGoldenFrame (6), ExportInset (4), ExportLibraryAudio (4), ExportLongComposite (1), ExportMask (6), ExportMotionTransition (9), ExportOrientation (4), ExportReplaceClip (3), ExportSharpenVignette (2), ExportStillCombinationMatrix, ExportStillFirstCrossfade, ExportTransformParity, GifBackupRestore (1), GifExportPreflight (4), GifNativePipeline (6), MediaPickBatch (3), ReverseMediaAudio (3). Together with the earlier 23 classes (including fixed NoiseReductionPanel), all 44 instrumented test classes pass on the emulator debug build. Emulator evidence is debug-build only.
- Still pending: owner-only listening (bundled sounds, voiceover, NR A/B), interaction feel, ducking audibility, speed-ramp/volume-keyframe UI journey, TalkBack pass; Gate D6 decision (storage); owner authorization for production AAB / Play upload.

## Update 2026-12-20 (build hygiene: duplicate classes + stale-bundle gate)

- Duplicate Kotlin classes (root `assembleDebugAndroidTest`): root cause was the generated `:capacitor-cordova-android-plugins` androidTest classpath resolving `kotlin-stdlib 1.8.22` (androidx.activity) next to legacy `kotlin-stdlib-jdk7/jdk8 1.6.21` (kotlinx-coroutines-android 1.6.4 via Cordova framework). Fix: tracked `apps/mobile/android/build.gradle` aligns `kotlin-stdlib-jdk7`/`jdk8` to the project `kotlinVersion` for all subprojects (the generated module cannot hold the fix). Verified locally: `:capacitor-cordova-android-plugins:checkDebugAndroidTestDuplicateClasses` PASS and root `assembleDebugAndroidTest` BUILD SUCCESSFUL.
- Stale WebView bundle prevention: `apps/mobile/scripts/write-build-info.mjs` writes `www/build-info.json` (source commit, dirty flag) at build time; `scripts/ci/verify_web_bundle.py` verifies source revision, Capacitor sync copy (`assets/public`), APK/AAB embedded assets, and installed-package assets against `apps/mobile/www`. Wired into `build-android-debug.sh`, `build-android-release.sh`, `qa3-verify-apk.sh`, `qa3-emulator-smoke.sh`, and the Mobile CI / QA3 / Play bundle / release workflows. 13 self-tests pass (`scripts/ci/test_verify_web_bundle.py`). Locally verified: old debug APK rejected (missing `build-info.json`), rebuilt debug APK accepted, installed emulator package `app.cutlyra.editor` accepted (commit `3ecb649e`, 0.1.1/2).
- Recall note: the first animated-rocket export attempt was static; the re-authored two-keyframe export showed measured motion. Evidence (`rocket-centroid.txt`) classifies this as an interaction/method issue, not a persistence or implementation defect; no code change made.
- Gate D6 still NOT RUN (POCO `/data` 44 G used / 3.7-3.8 G free / 93%); emulator `cutlyra_ci35` has 4.2 G free for a controlled alternative exercise. No owner data deleted.
- Persistent release ledger created at `docs/release-ops/` (mission, state JSON, audit coverage, defect ledger, feature matrix, gates, blockers, next action, interim report); `AGENTS.md` references it.
- Gate D6 emulator alternative (controlled low-storage exercise on isolated `cutlyra_ci35`, 2026-12-20): filled disposable `/data/local/tmp/qa-lowspace.bin` leaving 10,448,896 bytes free; `ExportStillFirstCrossfadeInstrumentedTest` refused the export with `still-image preparation: not enough free storage (10448896 bytes available, needs 16777216)`; `no_backup/exports` was empty after the failure (no partial attempt files); deleted the fill file (restored 4.2 GB free) and reran the same test: PASS (1 test, 33.8 s). Evidence: `C:/Users/Pavithran R A/AppData/Local/Temp/cutlyra-qa/gate-d6-emulator/{low-storage-run.txt,retry-run.txt}` (temporary, outside repo). Scope limit: covers the still-materialization preflight, failure cleanup and retry on the emulator; the physical 10-minute D6 project and a global video-export free-space reserve are NOT exercised. Gate D6 on the POCO remains NOT RUN (storage unsafe).
- Manifest/security review note: `FirstRunActivity` is the only exported activity (launcher); `MainActivity` is `exported=false`; `FileProvider` is `exported=false` with a single `cache-path` (`camera-capture/`). `INTERNET` and `CAMERA` are declared but unused/unreachable per manifest comments (Data Safety wording must stay aligned). `SpikeDiagnosticsPlugin` is still registered in `MainActivity` for all build types even though spike assets are pruned from release (hardening item; not reachable from the product UI and no remote content loading).
- Compliance finding (D-014): both privacy-policy copies and the Play readiness/listing drafts predated voiceover and stated no microphone permission is requested. The readiness/listing drafts were corrected on 2026-12-20 to disclose the optional local-only voiceover microphone use (`RECORD_AUDIO`, requested only when recording, never transmitted). Policy source and production hosted policy were updated and deployed 2026-12-22 (live SHA-256 b8d3dd08...edb91 matches source); Play Data Safety wording confirmation remains owner action. No Play declaration was submitted.
