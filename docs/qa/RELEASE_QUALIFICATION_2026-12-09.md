# Final release qualification - 2026-12-09

> **Historical QA record for the 0.1.0 build.** The 0.2.0 / versionCode 3 Pro candidate
> does not declare or request `CAMERA` (removed in `091d20d1`); see `docs/release-ops/`
> and `qa-evidence/final-vc3/` for the current candidate.

**Final source SHA:** `abdb7a16503f12195cf1828237d1631a1721ef23` (`main`, PR #157 merged)
**Feature freeze:** active for this entire pass. No product behaviour was changed;
the only merged change is tests plus the QA3 verification script.
**Nothing was uploaded to Google Play. Nothing was installed on a phone.**
Published v0.1.0, all signing identities, the POCO installs and all projects are
untouched.

## Verdict: CONDITIONAL GO

The build is qualified on CI evidence (API-35 x86_64 emulator, software encoder,
plus unit suites on three OSes). It is **not** physical-device qualified, the
production AAB has **not** been built, and production versionCode 2 availability is
**unconfirmed**. Those three items are owner gates, listed in §8. Do not treat this
verdict as permission to publish.

## 1. CI evidence for the final SHA

| Run | Workflow | Result |
| --- | --- | --- |
| 48286145542 | Bun CI (`abdb7a16`) | success — 3/3 `invariants` jobs |
| 48286145461 | Mobile CI (`abdb7a16`) | success — 4/4 jobs |

Mobile CI jobs on the final SHA: `Android (debug APK)`, `iOS (simulator, unsigned)`,
`Android instrumentation (API 35 emulator)`, `Android instrumentation (R8 test
variant)` — all success. The instrumented suite ran **149 tests, 0 failed** on both
the API-35 and R8 variants (148 on `3c6fbe94`; +1 = the restored
`BackNavigationInstrumentedTest`). PR #157's head (`431c064d`) passed the same seven
checks before merge (runs 48282205868 / 48282205882).

## 2. QA3 signing stability (Phases 1–2)

The `qa3-signing` environment was read, not assumed: one `branch_policy` rule, no
required reviewers, `CUTLYRA_QA3_CERT_SHA256` variable =
`13:45:73:61:…:F7:CF`. Dispatch therefore signs immediately; there is no approval
pause to wait for.

| Build | Run | Source SHA | APK SHA-256 | Signer SHA-256 |
| --- | --- | --- | --- | --- |
| 1 | 48250161208 (artifact 16258920373) | `3c6fbe94` | `667072c6…d27f5` | `13457361…2f7cf` |
| 2 | 48279152626 (artifact 16271686754) | `3c6fbe94` | `667072c6…d27f5` (identical) | `13457361…2f7cf` |
| final | 48290476633 (artifact 16276453496) | `abdb7a16` | `739e6d05…db01e` | `13457361…2f7cf` |

All three artifacts were downloaded and verified independently of CI (repo script
`scripts/qa/verify_qa3_apk.py`, plus `apksigner`/`aapt2`/`zipalign` from build-tools
35.0.0):

- Package `app.cutlyra.editor.qa3`, versionName `0.1.1`, versionCode `2`,
  minSdk 29, targetSdk 36, compileSdk 36.
- `apksigner verify`: v2 scheme, 1 signer, DN `CN=Cutlyra QA3, O=Cutlyra, C=IN`,
  RSA-4096, certificate SHA-256 `13457361f9f405147c8ada63de9c4ee876816383f403ffab9afd29324ce2f7cf`
  — identical on all three builds and equal to the pinned environment variable.
- ABIs `arm64-v8a`, `x86_64`; both `libcutlyra_whisper.so` entries stored
  uncompressed and 16 KB aligned (data offsets 16826368 / 21741568).
- Caption model `assets/models/ggml-tiny.en.bin` (77,704,715 bytes) present.
- FileProvider authority `app.cutlyra.editor.qa3.fileprovider`, `exported=false`.
- Legal notices present: CUTLYRA-LICENSE, CUTLYRA-NOTICE, THIRD_PARTY_NOTICES,
  SOUNDTOUCHJS-LICENSE, WHISPERCPP-LICENSE.
- Permissions: INTERNET, CAMERA, RECORD_AUDIO, ACCESS_NETWORK_STATE, WAKE_LOCK.

**Final QA3 candidate for the owner:** run 48290476633,
https://github.com/Pavithran-R-A/Cutlyra/actions/runs/48290476633/artifacts
(artifact `cutlyra-qa3-apk`, id 16276453496), APK SHA-256
`739e6d05426320baceb9a7d4287e7cfbd267c31308e8bd7fa70909ffcaadb01e`, certificate
SHA-256 above, source `abdb7a16`. It was **not installed anywhere**.

## 3. Phase 3 — application QA (what this pass added)

Reconciled against source and the executed suites. New evidence in PR #157:

| Area | Evidence added | Result |
| --- | --- | --- |
| Project duplicate / delete | `project-lifecycle.test.ts` (6 tests, real `ProjectManager`, stubbed storage) | pass locally; matrix VERIFY row closed |
| All 12 templates | `apply.test.ts`: every template applied fully (slots, canvas, fps, text, graphics, transitions) | pass locally (19 template tests) |
| Back navigation (issue #13) | `BackNavigationInstrumentedTest` restored, hardened, run on API-35 + R8 CI | pass (149/149) |

Previously unproven journey found during reconciliation: the untracked
`BackNavigationInstrumentedTest.kt` was removed from git on 2026-11-03
(`2d0132f1`) because UiAutomator was undeclared. `:app` declares it now, so the
test was restored rather than discarded; provenance is recorded in the file.

Everything else in the matrix stands on its recorded evidence (30+ instrumented
export tests, command suites, panel component tests). Rows that remain
PARTIAL/GAP/BLOCKED are unchanged and are listed honestly in the matrix — notably
filmstrip placeholders, no LUT/stabilisation/pitch-shift/GIF-export, iOS export
ignoring `audioFade`/ducking, and the NR panel tap→engine seam on emulator
(engine path itself proven by `element-param-commit.test.ts`).

## 4. Phase 4 — performance and compatibility: what was actually measured

Measured on the CI emulator and local unit runs only. No physical-device numbers
exist for this SHA and none are claimed.

| Item | Evidence |
| --- | --- |
| Startup | QA3 workflow boots the APK on an API-35 emulator and requires a live process 20 s after launch, no `FATAL EXCEPTION`, expected resumed activity (`scripts/ci/qa3-emulator-smoke.sh`). No numeric cold/warm timing is recorded. |
| 720p / 1080p output | Instrumented tests decode exact 1280×720 and 1920×1080 (and portrait 1080×1920 presented) outputs. |
| 4K | Offered in the export sheet; **not proven** by any test. Not qualified. |
| Export cancel | Reverse-video cancellation cleanup is instrumented; full export-cancel latency is not measured. |
| Memory / long projects / low storage | Not measured this pass. Storage quota guards exist in code (`services/storage/quota.ts`); emulators do not reproduce device pressure. |
| Accessibility | Not measured (needs a screen reader). Touch targets follow the panels' existing semantics tests only. |

## 5. Defects fixed in this qualification

None. PR #157 is tests-only; no reproducible release-blocking defect was found in
the areas exercised. The two gaps closed were missing tests, not product bugs.

## 6. Remaining limitations (carried, not hidden)

- No physical-device qualification for this SHA (API-35 x86_64 emulator, software
  encoder only). Android 10–16 breadth, OEM skins, real codecs, mic input,
  TalkBack, thermal/memory pressure: unproven.
- 4K export unproven. GIF/HEVC/HDR export do not exist.
- Production AAB not built; production mapping file does not exist because
  production `minifyEnabled` is `false` (the R8 test variant is not the
  production build and its mapping must not be presented as one).
- `INTERNET` and `CAMERA` are declared in the manifest; CAMERA is unreachable in
  the UI and INTERNET is unused by the shipped app — Play Console Data Safety
  wording must be aligned by the owner (matrix §6).
- BackNavigation step 3 asserts "app package no longer foreground" (emulator
  launcher behaviour varies); the folder-depth form was not portable.

## 7. Privacy, permissions and licensing (spot-checked this pass)

- No network permission use in app code paths found by the offline-audit gate
  (green in Bun CI); no ads/analytics/payments dependencies in
  `app/build.gradle`.
- Bundled sounds are generated in-house (`local-sounds.ts` provenance note);
  caption model is the pinned tiny.en build verified by checksum in Mobile CI
  (`921e4cf8…b1f`).
- License/NOTICE files ship inside both QA3 and release packaging (verified in
  §2 and by the Mobile CI release checks).

## 8. Owner gates — nothing below was done, all of it needs you

1. **Confirm production versionCode 2 is unused** in Play Console (or tell us the
   next free code). Until then `play-bundle.yml` is **not** dispatched.
2. **Authorize the production AAB build** (`play-bundle.yml` on the exact final
   SHA) and, separately, any Play Console upload/promotion. No upload was made.
3. **Physical-device acceptance** of the final QA3 APK (§9 checklist). Install
   only with `adb install -r`; never uninstall/clear the other three packages.
4. **Play Console**: closed-test roster, Data Safety wording for INTERNET/CAMERA,
   listing/support values — none inspected or changed this pass.

## 9. Physical-device acceptance checklist (final QA3 APK, ~2 minutes)

Device/build to record first: model, Android version, APK SHA-256 `739e6d05…db01e`,
signer `13457361…2f7cf`, timestamp.

1. Install: `adb install -r app-qa3.apk`; confirm all four `app.cutlyra.*`
   packages still listed. PASS if QA3 updates in place.
2. Launch QA3; create a project; confirm your old QA3 projects still open.
3. Import one portrait and one landscape clip; trim both handles; pinch timeline;
   lift one finger and pan (no jump).
4. Add text + a bundled sound; set ducking (music bed + dialogue clip); export
   720p; play the MP4 and confirm picture + both audio tracks.
5. Split, duplicate, undo, redo; save, close, reopen; confirm edits survive.
6. Export → cancel mid-export, then export again to completion; confirm a normal
   file and no leftover partial file.
7. Record PASS/FAIL per line with screenshots. Any FAIL on 1–6 blocks the verdict.

## 10. Reproducing the checks

```bash
bash scripts/invariants.sh
bun test packages/editor-core/src/core/managers/__tests__/project-lifecycle.test.ts \
         packages/editor-core/src/templates/__tests__/
# QA3 artifact (after downloading the workflow artifact):
apksigner verify --print-certs app-qa3.apk
python3 scripts/qa/verify_qa3_apk.py app-qa3.apk 13457361f9f405147c8ada63de9c4ee876816383f403ffab9afd29324ce2f7cf
```
