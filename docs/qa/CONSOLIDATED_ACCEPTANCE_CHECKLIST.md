# Consolidated release acceptance checklist — 2026-12-14 (reconciled)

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
| Missing-media recovery | CI (preflight + repair command + panel label) — code fix in PR #181, physical retest pending on rebuilt QA3 | `asset-reference-integrity.test.ts` (export preflight names lost reference and refuses), `replace-clip-media.test.ts` (repairs missing media), `edit-panel-missing-media.test.tsx` (Relink media label + callback, 2026-12-16). Physical repro on QA3 `3336daa4` (2026-12-17): renaming Project 28's custody proxy left Edit at "Replace" (no Relink), the export preflight accepted the project and Export video failed with `Export failed: Asset loader error`; file restored. Root cause: `isClipMediaMissing` and `buildNativeEdlAssetResolver` checked metadata/path only, never backing-file existence. PR #181 adds `probeMissingMediaFiles` (HEAD on the playback URL: 200 vs 404 on device), shows Relink media for a lost file, and refuses export via the existing `missing-source-uri` preflight message; 5 focused tests `media-file-existence.test.ts` RED→GREEN. PR #181 merged `5e71cb8d`; main CI green; QA3 APK built in run 50449061430 (SHA-256 `0f2c6be0…46ab`, cert `13457361…f7cf`, verified locally). Physical install/retest blocked by adb `unauthorized` (owner must unlock the phone and allow USB debugging) |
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

**NOT GO yet.** Gates A, B, C, D1–D5 PASS on `a76dae0c` (D6 NOT RUN, storage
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
