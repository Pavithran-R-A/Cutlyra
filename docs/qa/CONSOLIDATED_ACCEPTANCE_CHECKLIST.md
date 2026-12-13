# Consolidated release acceptance checklist — 2026-12-11

Single list of everything that must be true before the production AAB. Update
a row only with real evidence; "engine covered by CI" is not acceptance for a
UI journey.

Source of truth for the export gates: `docs/qa/PHYSICAL_EXPORT_ACCEPTANCE_RUNBOOK.md`.
Lifecycle rules and their tests: `docs/qa/EXPORT_LIFECYCLE_QUALIFICATION.md`.

## 1. Source and CI

| Requirement | Status | Evidence |
| --- | --- | --- |
| Feature freeze respected (no new features) | HOLDING | only export-lifecycle fixes and QA docs since `5ca8b4f2` |
| Main CI green, seven checks | PASS at `ba8c6291` (PR #171); previous `9ac10d27` | Mobile CI 48811020839 (R8 job rerun 150129777307, 154/154 tests; native emulator codec crash at transformer release, not app code — no code change), Bun CI 48811020833 |
| Export lifecycle PR green | PASS | PR #168 → `2086943b` (seven checks green); PR #169 → `4ca5bb2e` (seven checks green, API 35 15m18s, R8 19m5s) |
| Session-owned overlay resources (late callback from an old attempt) | PASS (CI) | PR #170 -> `9ac10d27`: `ExportResources` + `ExportOverlaySessionIsolationInstrumentedTest`; API 35 + R8 green after the `release()`-hook fix (`71bfafca`) |
| Export validator qualified | PASS (local, ffmpeg 9.1) | `scripts/qa/test-validate-export.py`: 12 cases (basic / integrity / semantic, positive and negative) |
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
| Orphan recovery after process death | PASS (JVM model); device NOT RUN | `removes_aged_abandoned_outputs_only` |
| Long composited timeline exports without lost layers | PASS on CI emulator (API 35 + R8) | `ExportLongCompositeInstrumentedTest` (PR #169) |
| Overlay bitmaps recycled once per attempt, never by another attempt | PASS (JVM + CI) | `ExportResourcesTest` 6/6, `ExportSessionTest` 6/6, `ExportOverlaySessionIsolationInstrumentedTest` (PR #170) green on API 35 + R8 |

## 3. Export blocker (physical)

| Gate | Status |
| --- | --- |
| P6 720p ×3 | PASS (POCO, QA3 `ba8c6291`, 2026-12-13) |
| P6 1080p ×3 | PASS (POCO, QA3 `ba8c6291`, 2026-12-13) |
| P3 control, single-clip control | PASS (POCO, QA3 `ba8c6291`, 2026-12-13) |
| Repeated-source / different-source multiclips | IN PROGRESS — Gate B; B3 fixture method corrected (Add clip is after the last main clip; Duplicate makes an overlay track) |
| VFR source, portrait project | IN PROGRESS — Gate B (P6 sources measured half 15 fps / half 30 fps; portrait fixture exists on device) |
| Composited long timeline (device) | IN PROGRESS — Gate B7 / Gate D |
| Cancel mid-export, retry, orphan cleanup (device) | NOT RUN |
| Memory: 30 s / 1 min / 3 min / 5 min / 10 min | NOT RUN |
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
| Templates: the other 11 UI journeys | CI (19 template tests) | not driven on device |
| SRT import | PASS | same document |
| SRT/VTT export end-to-end | CI | not driven |
| Captions panel / styles | PASS (visible + import) | style application not driven |
| Crop / Fit-Fill | CI | UI journey not driven |
| Masks / chroma key | CI | UI journey not driven |
| Speed ramps / keyframes | CI | UI journey not driven |
| Freeze frame / reverse | CI | UI journey not driven |
| EQ / ducking | CI | UI journey not driven |
| Noise reduction | CI | UI journey not driven; owner listening open |
| Animated graphics / stickers / shapes / emoji | PASS (insert) | motion not verified |
| Missing-media recovery | NOT RUN | |
| Backup/restore round-trip | PASS (earlier evidence 30–42) | not repeated this cycle |
| Long-media waveforms | NOT RUN | |
| Combined multitrack editing | PASS (20 s project with text/shapes/captions) | |
| Export cancel and retry (UI) | CI + owner | device UI flow not driven |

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
| QA3 APK for the final SHA, signer `13457361…e2f7cf`, package `app.cutlyra.editor.qa3` | PASS — run 48830599393, artifact 16546668426, SHA-256 `88a54836…ae`, cert verified |
| Install with device-scoped `adb install -r`, projects intact | PASS — `lastUpdateTime` 2026-12-13 14:09:17, all 7 packages/projects preserved |
| Production AAB `app.cutlyra.editor` 0.1.1 / 2 via `play-bundle.yml`, verified (signature, bundletool, 16 KB ELF, model, legal) | NOT BUILT |
| Play upload | NOT AUTHORISED |

## 7. Verdict

**NOT GO yet.** Gate A (physical P6 720p ×3 + 1080p ×3, no SIGKILL) and the
final-SHA QA3 install now PASS. Open blockers: Gates B, C, D completion,
remaining device journeys, owner session, production AAB.
