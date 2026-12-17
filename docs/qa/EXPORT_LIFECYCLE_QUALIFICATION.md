# Export lifecycle qualification (cancellation, workspace, composited export)

Durable checklist for the export lifecycle gates opened by the final release
closure brief. Update the **Status** and **SHA** cells only with evidence.

Baseline: main `db60b278` (PR #178 merged 2026-12-15; PR head `6f40765a`,
Mobile CI 49578942721 and Bun CI 49578942797 SUCCESS, seven checks green).
PR #177 merged as `292b96dc` (Mobile CI 49499306699, Bun CI 49499306559
SUCCESS). Earlier baseline: main `d47b1643` (PRs #168–#175 merged; Mobile
CI 49253309872 and Bun CI 49253309897 SUCCESS, seven checks green). QA3
run 49592080663 built from `abca2a53` (SHA-256 `1907fc8d…4514a`, cert
`13457361…f7cf`); installed on POCO 2026-12-17 08:38:28 after the owner
enabled MIUI Install via USB (earlier attempts failed with
`INSTALL_FAILED_USER_RESTRICTED`). Earlier run 49303794121 built from
`d47b1643` (SHA-256 `c5cd18ba…1fa1`).
Earlier baseline `ba8c6291`: Mobile CI 48811020839 (R8 rerun 150129777307,
154/154). Physical Gates A–D1–D5 PASS on QA3 `a76dae0c` — see below.

Status values: **PASS (CI)** = the behaviour is covered by a test that ran on
both CI variants (API 35 and R8); **IN PR** = implemented and tested in the
open PR, CI not yet green; **NOT RUN** = no evidence.

## A. Cancellation cleanup — single, idempotent finalisation

| Requirement | Status | Source | Evidence | Remaining defect | Next action |
| --- | --- | --- | --- | --- | --- |
| Every success, failure and cancellation publishes exactly one terminal outcome | PASS (CI) | `ExportSession.publishOutcomeOnce`, `Media3Exporter.finish` | `ExportSessionTest.publishes_exactly_one_terminal_outcome`; `ExportCancellationInstrumentedTest` asserts one terminal event per cancelled attempt (PR #168) | none known | — |
| Cleanup (audio pins, overlay bitmaps, temp file, encoder slots) runs once per attempt, including a cancel Media3 never reports | PASS (CI) | `ExportSession.cleanupOnce`, `Media3Exporter.finish` | `ExportSessionTest.cleanup_runs_exactly_once_however_many_paths_reach_it`; instrumented test asserts `bitmap.isRecycled` and no partial file after cancel (PR #168) | none known | — |
| Overlay bitmaps and audio pins are owned by ONE attempt, so a late callback from an old attempt can never release a newer attempt's resources | PASS (CI) | `ExportResources`, `PrerenderedOverlay.retireOverlay/releaseOverlayBitmaps`, `ExportSession.resources`; no state for this is static any more | `ExportResourcesTest` (release once, delayed release once, A never touches B), `ExportSessionTest.a_session_owns_only_the_resources_it_was_given`, `ExportOverlaySessionIsolationInstrumentedTest` (cancel A → start B at once → A's late terminal callback → B's overlay still live and B's decoded pixels correct) | none known | CI: API 35 + R8 |
| Progress polling stops after the terminal outcome | PASS (CI) | `Media3Exporter.pollProgress` session/transformer guard | instrumented test: event count is unchanged 1 s after cancellation (PR #168) | none known | — |
| A stale callback from a superseded attempt cannot publish or clear the newer attempt's state | PASS (CI) | session identity checks in `onCompleted`, `onError`, `pollProgress`, `finish`, plus per-session `resources` | `aSecondStartIsRejectedWithoutDisturbingTheRunningExport`; `ExportOverlaySessionIsolationInstrumentedTest` delivers a late terminal callback belonging to A while B encodes and asserts B is unaffected | none known | CI: API 35 + R8 |
| Cancellation during preparation (noise-reduction pre-pass) is terminal | IMPLEMENTED (review) | `prepareCancelled || session.isCancelled` cancellation hook, late-artifact release | review; late artifacts released when cleanup already ran | no instrumented test (pre-pass is fast for the test fixture) | covered by review + JVM rules; add fixture when a deterministic one exists |
| Cancellation during the software retry tier is terminal | IMPLEMENTED | `session.isCancelled` check before retry | review | none known | — |
| Cancellation during Gallery publication never deletes the finished file | IMPLEMENTED | `session.commitOutput()` before verification; `finish` skips deletion for committed output | `a_committed_output_is_protected_from_a_late_cancel` | publication itself is not abortable (documented: a copy cannot be interrupted; it completes, then reports Done) | record as accepted behaviour |
| Immediate retry works | IMPLEMENTED, CI PENDING | slot release in `finish` | instrumented test exports again on the same EDL right after a cancel | none known | same |
| Still preparation off the main thread, transactional, attempt-owned | PASS (CI) | `StillProxyMaterializer.rewrite` on `prepareExecutor`; `ExportWorkspace` attempt dirs claimed/released per attempt | `ExportStillCombinationMatrixInstrumentedTest.cancelled_preparation_leaves_no_attempt_files`; matrix asserts no attempt dirs after every export (PR #178) | none known | — |
| Container classification, not file name | PASS (CI) | `StillSourceProbe`: ≥1 sample for STILL_PROXY (stops at 2), image magic bytes for NOT_AV_CONTAINER, corrupt separated as UNREADABLE; extractor released on all paths | genuine moving video named `.png` keeps motion; genuine GIF/WebP preserved (PR #178) | none known | — |
| Semantic pre-publication verification | PASS (CI) | `ExportOutputVerifier.expectedFor` from `MainTrackPlacements`; `verifyOutputAndReport` on `prepareExecutor`; rejected file deleted, exactly one terminal via `finish()`; bridge publishes only on `Event.Done` | `verifier_rejects_a_truncated_playable_mp4` (incl. 600 s bounded-allowance control); matrix timeline-end asserts (PR #178) | no interior-gap check (magnetic main track has none by construction) | — |

## B. Export workspace ownership

| Requirement | Status | Source | Evidence | Remaining defect | Next action |
| --- | --- | --- | --- | --- | --- |
| Ownership, not age, protects an output through preparation, encoding, verification and publication | IMPLEMENTED, CI PENDING | `ExportWorkspace.claim/release/isOwned`; bridge claims before the sweep and releases in the publish `finally` | `an_owned_output_survives_any_sweep_until_it_is_released`, `ownership_is_per_file_not_per_directory` | none known | device retest with a long export followed by an immediate second export |
| Sweep recovers only genuinely abandoned managed files | IMPLEMENTED | `sweepAbandoned`: managed name + not kept + not owned + older than 10 s | `ExportWorkspaceTest` (5 pre-existing cases + 2 new) | age backstop is the only protection across a process generation (by design) | — |
| Process-death recovery still works | IMPLEMENTED | ownership set is in-memory, so a relaunch owns nothing | `removes_aged_abandoned_outputs_only` models relaunch (no ownership) | not repeated on device this session | device: kill an export, start another, confirm the orphan is removed |
| Completed exports and original media are never deleted | IMPLEMENTED | only `export-*.{mp4,webm}` under `noBackupFilesDir/exports` is considered; committed output is never deleted by the exporter | `never_removes_the_live_export`, `a_committed_output_is_protected_from_a_late_cancel` | — | — |

## C. Composited export reliability

| Requirement | Status | Source | Evidence | Remaining defect | Next action |
| --- | --- | --- | --- | --- | --- |
| Transition pixel regressions preserved (frame bound stays off for compositor compositions) | UNCHANGED | `EdlToComposition.usesVideoCompositor` gate | `ExportMotionTransitionInstrumentedTest`, `ExportCrossfade*InstrumentedTest` on CI | — | keep green |
| Longer composited timelines: graphics-memory growth | MEASURED (device) | Gate D samples, `a76dae0c` | D2 130 s overlay/compositor: peak ~916142 KB PSS (GL mtrack ~712824 KB), end 201602 KB. B7 PiP export ~1 GB peak cited in brief. Successful export ≠ acceptable low-memory behaviour; no code change made (feature freeze) — record honestly | Lower-memory device behaviour remains unproven; consider a bounded compositor frame budget only if a defect is confirmed |

## Device gates (POCO `CIUWEMJBPBDUWC7D`, QA3 `ba8c6291`, 2026-12-13)

| Gate | Status |
| --- | --- |
| 720p ×3 consecutive (Project 6) | PASS |
| 1080p ×3 consecutive (Project 6) | PASS |
| Project 3 control, single-clip control | PASS |
| Different-source (B4) / repeated-source (B3) multiclips, VFR (B6), portrait (B5) | PASS `a76dae0c` (see checklist §3) |
| Composited long timeline incl. crossfade (B7) | PASS `a76dae0c` — `Cutlyra-9db53bde…` validator PASS, decoded YAVG steps |
| Cancel-then-retry and orphan cleanup on device (Gate C) | PASS `a76dae0c` — C1 latency unmeasured; C3 ordinary retry (strict condition not exercised) |
| Long timelines memory (Gate D) | PASS D1(40s)/D2/D3/D4/D5 `a76dae0c`; D6 NOT RUN (storage rule) |
| Freeze/Reverse physical (PR #175 fix) | PENDING install of QA3 from `abca2a53` (run 49592080663) + UI retest with decoded-frame proof; MIUI install blocked |

### Gate A evidence and frame-rate reconciliation (12/13)

Evidence folder (outside repo):
`Downloads/cutlyra-qa-evidence-2026-12-13/export-acceptance-ba8c6291/`
— A1–A6 MP4s, `watch/samples.csv`, `watch/logcat-export.log`, `exit-info.txt`,
`RESULTS.txt`, `GATE-A-RECONCILIATION.txt`. No new `SIGNALED status=9`
(old exits dated 2026-12-10). Max PSS 240900 KB (720p) / 219517 KB (1080p).
The app sweep removed 8 abandoned files at the first export
(`removed 8 abandoned export file(s)`).

Validator, runbook form (`--fps 30 --duration 41`): FAIL [BASIC] on all six
runs — `frame rate 28.912, expected 30.000 ±0.5`; duration 40.991 s OK,
2 streams OK, luma/audio OK. The failure is kept on record
(`B1-P3/validate-strict.txt`, `B2-single/validate-strict.txt`; same call on
A1–A6 in the reconciliation file).

Measured cause (ffprobe): every A export has 1184 video frames,
`r_frame_rate=30/1`, video duration 40.9517 s, audio 40.9907 s. Frame
intervals are 0.0667 s (15 fps) for 0.0–4.0 s and 20.4–24.5 s, 0.096 s at
the two junctions, 0.0333 s (30 fps) elsewhere. The two Project 6 sources
are therefore half 15 fps / half 30 fps phone VFR material; the exporter
preserves source timestamps and promises no constant-frame-rate conversion.
1184 frames over 40.95 s is the correct average (28.912 fps).

Acceptance policy for fps, recorded here instead of a silent pass: sheet fps
must equal container `r_frame_rate`; duration must equal measured source sum
(±0.4 s); average fps may sit below the sheet fps only when the frame-gap
list explains it; PTS must be strictly increasing (0 duplicates — measured);
audio and video both start at 0 (measured) with end delta < 0.1 s (measured
<0.05 s). Under this policy A1–A6 and B1/B2 PASS (basic+integrity+semantic).
Semantic proof here is decode + luma + audio level only; correct overlay /
transition content still needs pixel probes (Gate B7).

## 4K

Still offered but unqualified; the safe refusal is proven on the POCO. No 4K
output has been produced or verified.
