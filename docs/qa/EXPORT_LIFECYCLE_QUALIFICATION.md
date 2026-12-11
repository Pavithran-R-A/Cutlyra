# Export lifecycle qualification (cancellation, workspace, composited export)

Durable checklist for the export lifecycle gates opened by the final release
closure brief. Update the **Status** and **SHA** cells only with evidence.

Baseline: main `2086943b` (PRs #168 and #169 merged; main CI Mobile
48737938583 and Bun 48737938590 SUCCESS, seven checks green).

Status values: **PASS (CI)** = the behaviour is covered by a test that ran on
both CI variants (API 35 and R8); **IN PR** = implemented and tested in the
open PR, CI not yet green; **NOT RUN** = no evidence.

## A. Cancellation cleanup — single, idempotent finalisation

| Requirement | Status | Source | Evidence | Remaining defect | Next action |
| --- | --- | --- | --- | --- | --- |
| Every success, failure and cancellation publishes exactly one terminal outcome | PASS (CI) | `ExportSession.publishOutcomeOnce`, `Media3Exporter.finish` | `ExportSessionTest.publishes_exactly_one_terminal_outcome`; `ExportCancellationInstrumentedTest` asserts one terminal event per cancelled attempt (PR #168) | none known | — |
| Cleanup (audio pins, overlay bitmaps, temp file, encoder slots) runs once per attempt, including a cancel Media3 never reports | PASS (CI) | `ExportSession.cleanupOnce`, `Media3Exporter.finish` | `ExportSessionTest.cleanup_runs_exactly_once_however_many_paths_reach_it`; instrumented test asserts `bitmap.isRecycled` and no partial file after cancel (PR #168) | none known | — |
| Overlay bitmaps and audio pins are owned by ONE attempt, so a late callback from an old attempt can never release a newer attempt's resources | IN PR (#170) | `ExportResources`, `PrerenderedOverlay.retire/release`, `ExportSession.resources`; no state for this is static any more | `ExportResourcesTest` (release once, delayed release once, A never touches B), `ExportSessionTest.a_session_owns_only_the_resources_it_was_given`, `ExportOverlaySessionIsolationInstrumentedTest` (cancel A → start B at once → A's late terminal callback → B's overlay still live and B's decoded pixels correct) | none known | CI: API 35 + R8 |
| Progress polling stops after the terminal outcome | PASS (CI) | `Media3Exporter.pollProgress` session/transformer guard | instrumented test: event count is unchanged 1 s after cancellation (PR #168) | none known | — |
| A stale callback from a superseded attempt cannot publish or clear the newer attempt's state | PASS (CI) for state; IN PR (#170) for resources | session identity checks in `onCompleted`, `onError`, `pollProgress`, `finish`, plus per-session `resources` | `aSecondStartIsRejectedWithoutDisturbingTheRunningExport`; `ExportOverlaySessionIsolationInstrumentedTest` delivers a late terminal callback belonging to A while B encodes and asserts B is unaffected | none known | CI: API 35 + R8 |
| Cancellation during preparation (noise-reduction pre-pass) is terminal | IMPLEMENTED (review) | `prepareCancelled || session.isCancelled` cancellation hook, late-artifact release | review; late artifacts released when cleanup already ran | no instrumented test (pre-pass is fast for the test fixture) | covered by review + JVM rules; add fixture when a deterministic one exists |
| Cancellation during the software retry tier is terminal | IMPLEMENTED | `session.isCancelled` check before retry | review | none known | — |
| Cancellation during Gallery publication never deletes the finished file | IMPLEMENTED | `session.commitOutput()` before verification; `finish` skips deletion for committed output | `a_committed_output_is_protected_from_a_late_cancel` | publication itself is not abortable (documented: a copy cannot be interrupted; it completes, then reports Done) | record as accepted behaviour |
| Immediate retry works | IMPLEMENTED, CI PENDING | slot release in `finish` | instrumented test exports again on the same EDL right after a cancel | none known | same |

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
| Longer composited timelines: graphics-memory growth | NOT MEASURED | — | — | needs a long transition/overlay fixture on a device | build the fixture (Phase 2) and measure on the POCO |

## Device gates (blocked: no phone attached)

| Gate | Status |
| --- | --- |
| 720p ×3 consecutive (Project 6) | NOT RUN |
| 1080p ×3 consecutive (Project 6) | NOT RUN |
| Project 3 control, single-clip control | NOT RUN |
| Different-source / repeated-source multiclips, VFR, portrait/landscape | NOT RUN |
| Cancel-then-retry and orphan cleanup on device | NOT RUN |
| Long timelines (30 s / 1 / 3 / 5 / 10 min) memory qualification | NOT RUN |

## 4K

Still offered but unqualified; the safe refusal is proven on the POCO. No 4K
output has been produced or verified.
