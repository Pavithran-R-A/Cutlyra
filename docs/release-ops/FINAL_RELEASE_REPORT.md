# Final release report (interim)

Status: **IN PROGRESS** - not yet release ready. Do not publish.

## Current canonical state

- Branch `main`, HEAD `d171db063783ef832aebea9e549c22c927758015` (docs-only
  PR #189); code canonical commit `28e31f45f3e77e4130d9a319e40d4f0f53b8a8c4`
  (PR #188: D-013/D-016/D-017 hardening + ledger reconciliation).
- CI on `28e31f45`: Bun CI 50647225581 SUCCESS, Mobile CI 50647225564
  SUCCESS (all four jobs). PR #189 CI: Bun 50650176675 and Mobile
  50650176626 SUCCESS after external infra reruns.
- CI on `bce72793` (code canonical): Bun CI 50613966312 SUCCESS, Mobile CI
  50613966315 SUCCESS. PR #184 head CI 50601115476 / 50601115529 and PR
  #185 head CI 50614583982 / 50614584036 all SUCCESS.
- QA3 (run 50476650267, built on `3ecb649e`): SHA-256
  `240af725d844916c04740c89c0c255e568b2ea484eac290995b4eeccae93f601`,
  package `app.cutlyra.editor.qa3` 0.1.1 / 2, installed on POCO and
  retested physically. No app code changed after `3ecb649e` until the
  D-013/D-016/D-017 hardening change in this cycle.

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
- PR #184 merged as `bce72793` (Mobile CI and Bun CI green on main).
- Dependency/licensing audit: npm/Bun notices block was stale (D-015);
  regenerated in PR #185 (`f2fdd204`) from current `bun.lock`
  (1152 -> 1171 packages, 0 removed, 19 permissive additions, LGPL
  groups unchanged). WASM license gate PASS; offline audit clean at
  source level.
- Security source re-audit of `NativeBridgePlugin.kt`, `MainActivity`,
  `SpikeDiagnosticsPlugin`, `BackupArchive`, `MediaPickerIntents`,
  `GalleryExportPublisher`: no externally reachable exposure found.
  Hardening D-013 (debug-only spike plugin/deep link), D-016 (confined
  `fileFromNativeUri`) and D-017 (`assetId` validation) fixed in PR #188
  (`28e31f45`), CI-verified on API 35 and R8.
- PR #189 merged as `d171db06` (docs-only canonical record). PR CI green
  after two external infra failures (GitHub 403, HuggingFace 429).
- Accessibility source review 2026-12-20: buttons in `packages/mobile-ui`
  and `apps/mobile/src` reviewed; every button checked has a visible text
  label or an `aria-label`. No unlabeled icon-only button found.
  TalkBack session NOT RUN.

## Not yet satisfied

- Gate D6 (NOT RUN; physical storage 93% used; emulator alternative pending).
- TalkBack/accessibility acceptance (NOT RUN).
- Owner subjective listening and interaction checks (PENDING OWNER).
- Performance re-measure on the current candidate (NOT REMEASURED;
  D1-D5 are from a76dae0c, D6 NOT RUN).
- D-014 privacy-policy disclosure and hosted policy redeploy (OWNER).
- QA3 rebuild from `28e31f45` (the signed QA3 on record was built on
  `3ecb649e`, before the D-013/D-016/D-017 native hardening).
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
