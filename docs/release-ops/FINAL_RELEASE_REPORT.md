# Final release report (interim)

Status: **IN PROGRESS** - not yet release ready. Do not publish.

## Current canonical state

- Branch `main`, canonical commit `3ecb649e839f9e4d656917f866e644f7db82220f`
  (plus the build-hygiene PR described in `RELEASE_STATE.json` once merged).
- CI on `3ecb649e`: Bun CI 50458333792 SUCCESS, Mobile CI 50458333683
  SUCCESS (API 35 + R8 instrumentation, debug APK, iOS compile).
- QA3 (run 50476650267): SHA-256
  `240af725d844916c04740c89c0c255e568b2ea484eac290995b4eeccae93f601`,
  package `app.cutlyra.editor.qa3` 0.1.1 / 2, installed on POCO and
  retested physically.

## Verified in this cycle

- PR #182 long-audio waveform physical retest: PASS (8-min MP3, waveform
  drawn, scroll to 08:01, PSS stable ~332 MB; pinch not driven by ADB).
- PR #183 emoji export physical retest: PASS (rocket visible frames 0-3.5 s).
- Animated rocket export: PASS (measured centroid motion 0 s -> 1.0 s ->
  1.5 s; keyframe-loss concern classified as interaction/method, not defect).
- Emulator debug instrumentation: all 44 classes pass with a freshly built
  web bundle (earlier NoiseReductionPanel failure was a stale bundle).
- Duplicate Kotlin classes: fixed in tracked root Gradle file; root
  `assembleDebugAndroidTest` now builds successfully.
- Stale bundle prevention: build-info stamp + verification gate added to
  build scripts and all release workflows; 13 self-tests pass; verified
  against rebuilt debug APK and installed emulator package.
- Persistent release-ops ledger created under `docs/release-ops/`.

## Not yet satisfied

- Gate D6 (NOT RUN; physical storage 93% used; emulator alternative pending).
- TalkBack/accessibility acceptance (NOT RUN).
- Owner subjective listening and interaction checks (PENDING OWNER).
- Security/privacy, dependency/licensing and performance re-audits on the
  current candidate (PARTIAL).
- Production AAB preparation and Play upload (NOT AUTHORIZED).
- Two independent final release audits (NOT STARTED).

## Evidence paths

- Physical retests: `audit/qa3-3ecb649e-physical-retests/` (local evidence
  directory; screenshots, extracted frames, `rocket-centroid.txt`,
  `emulator-remaining-results.txt`).
- QA checklists: `docs/qa/CONSOLIDATED_ACCEPTANCE_CHECKLIST.md`,
  `docs/qa/OWNER_PENDING_CHECKS_2026-12-19.md`.
- Test/CI details: `docs/release-ops/RELEASE_STATE.json`,
  `DEFECT_LEDGER.md`, `RELEASE_GATES.md`.

## Rollback

No production artifact was published. Rollback for QA3 device testing is an
in-place `adb -s CIUWEMJBPBDUWC7D install -r` of the previous signed QA3 APK;
never uninstall or clear data. Repository changes are isolated in the
build-hygiene PR and can be reverted with a normal revert commit.
