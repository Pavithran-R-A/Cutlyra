# Final Cutlyra Pro 0.2.0 / versionCode 3 evidence

Collected 2026-12-31 from the files on disk after the final signed rebuild.

## Identity and provenance

| Field | Value |
| --- | --- |
| Branch | `feat/cutlyra-pro` |
| Artifact source commit | `c4462861e0cafed0e535daf7b8079e2e7e97824a` |
| Source tree at build time | clean product tree, `source_dirty: false` |
| Web bundle build time | `2026-12-31T07:07:27.414Z` (`build-info.json`) |
| Package / version | `app.cutlyra.editor`, `versionCode 3`, `versionName 0.2.0` |
| Device twin package | `app.cutlyra.editor.rc3`, same versionCode 3 / versionName 0.2.0 |
| Signer (all three artifacts) | `CN=Cutlyra Play Upload, O=Cutlyra`, cert SHA-256 `9001715e20cf3303f14a4a50f2b3ab11550b6543f2bee3158713b88bf5e6bcda` |
| Build recipe | `bun run build` -> `bunx cap sync android` -> `verify_web_bundle.py sync` -> Gradle `assembleRelease assembleRc3 bundleRelease` with release signing env vars (secrets never committed) |

### Artifacts (exact sizes and checksums)

| Artifact | Path relative to repo root | Size (bytes) | SHA-256 |
| --- | --- | ---: | --- |
| Release APK (Play package, sideload alternative) | `apps/mobile/android/app/build/outputs/apk/release/app-release.apk` | 107,749,710 | `adee86fb45bccf7bdd522a8202fdc27129f32509d2f3aeadb3b06d9ab8e36f7b` |
| RC3 APK (device twin; never upload or use for billing) | `apps/mobile/android/app/build/outputs/apk/rc3/app-rc3.apk` | 107,749,718 | `c51d137f91b1b0770a34a78217fe1e643e38723af352d8f7d02ab2c16c726062` |
| AAB (Play upload artifact; not uploaded) | `apps/mobile/android/app/build/outputs/bundle/release/app-release.aab` | 93,096,685 | `fc9a0f04e038692e64d81004e356f8e5ca685d61c00f79aa26c550e9410e0d1b` |

`sha256sums.txt` lists the same hashes and sizes. These build outputs are on this host,
not committed to git.

## Permission verification - `CAMERA` is absent from the shipped manifests

The merged release manifest, the AAB manifest and both APK permission dumps contain
exactly these uses-permissions (the last one is AndroidX's internal signature permission,
namespaced per applicationId):

- `android.permission.INTERNET`
- `android.permission.RECORD_AUDIO`
- `com.android.vending.BILLING`
- `android.permission.ACCESS_NETWORK_STATE`
- `android.permission.WAKE_LOCK`
- `app.cutlyra.editor.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` (rc3: `app.cutlyra.editor.rc3.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`)

`android.permission.CAMERA` is **absent** from:

- the Gradle merged release manifest (`merged-manifest-release.xml`),
- the AAB manifest (`aab-manifest.xml`, `bundletool dump manifest`),
- the release APK (`permissions-release-apk.txt`, `badging-release-apk.txt`),
- the rc3 APK (`permissions-rc3-apk.txt`, `badging-rc3-apk.txt`),
- and the release APK's full manifest tree (`xmltree-release-apk.txt`).

The manifest keeps `android.hardware.camera` and `android.hardware.microphone` as
`required="false"` features (so camera-less devices install; there is no camera capture).
`permissions-summary.txt` records the parsed lists and assertions.

## Other artifact checks

- **Web bundle identity** (`verify-web-bundle.txt`): `verify_web_bundle.py` reports OK for
  the source bundle (`--require-clean`, commit `c4462861`, `dirty=False`), and for the
  release APK, rc3 APK and AAB (`base/assets/public/` prefix for the AAB). The archive
  checks use `--allow-pruned-qa` because the release Gradle task intentionally removes
  the eight internal QA assets from the synced asset copy (`spike.html`, `spike-*`,
  `autotest-*`, `legacy-harness-*`, `spike-assets/*`).
- **Signer** (`signer-release-apk.txt`, `signer-rc3-apk.txt`, `signer-aab.txt`):
  `apksigner verify --verbose --print-certs` and `keytool -printcert -jarfile` all report
  the same upload certificate `9001715e...e6bcda`; verification succeeds for both APKs.
- **Identity**: `aapt2 dump badging` on both APKs and `bundletool dump manifest` on the
  AAB agree on versionCode 3 / versionName 0.2.0 and the expected applicationIds.
- **Production preservation** (`production-artifacts-preserved.txt`): the untracked
  `play-artifacts-dl/` directory (both 0.1.1 AABs and their `SHA256SUMS.txt`) matches the
  pre-build baseline byte-for-byte (`RESULT: MATCH`). The submitted 0.1.1 AAB
  `2a368798...5c72` (91,331,262 B) was not overwritten.
- **Docs-only commits after the build** (`source-paths-diff.txt`): the product source
  paths hashed by `apps/mobile/scripts/write-build-info.mjs` have no diff from
  `c4462861` to the final branch head, so the provenance statement above still holds.

## Local gates and test results

- `bash scripts/invariants.sh`: **invariants: green.**
  - `apps/web` build: PASS
  - five typecheck targets: 0 errors each (root, editor-core, native-bridge, apps/mobile, mobile-ui)
  - headless gate: clean (567 files)
  - lint: 131 errors / 48 warnings (at the documented 131-error baseline)
  - unit tests: **1551 pass / 0 fail**
  - offline audit: clean, 7 documented non-blocking vendor-ML known-gap warnings
  - bridge-import gate: 0 hits; mouse-event gate: 0 raw listeners
- Focused Pro tests
  (`bun test packages/editor-core/src/pro packages/mobile-ui/src/components/pro`):
  **100 pass / 0 fail, 292 expect() calls, 8 files**.
- `bash scripts/qa/pro-billing-evidence.sh check`: **0/16 rows recorded**, exits `1`
  ("matrix incomplete: this is not a qualified billing test run").

## Supplementary device check (final rc3, not billing proof)

`device-rc3-check.txt` records the check on `emulator-5554` (`cutlyra_ps16k`, 16 KB,
API 35, `PlayStore.enabled = no`): final rc3 installed over the previous rc3 with data
preserved; Pro screen shows friendly Play-unavailable copy with `Unlock Pro`
`enabled=false` and Restore enabled; Privacy screen shows the updated no-`CAMERA` copy
and Purchases section; airplane-mode cold start opened the existing project and editor
controls with no Cutlyra crash. Supporting XML, screenshots, logcat, `doctor` and
`preflight` outputs are named `device-*` in this directory. `preflight` is **BLOCKED**
because the emulator's `app.cutlyra.editor` is vc2 and its Play Store (v1.8) cannot
transact.

## Explicitly NOT done / NOT verified

- **No real Play billing verification.** `cutlyra_pro` is not created/active, no licence
  tester is configured, and there is no Play-capable device available. All 16 rows in
  `docs/release-ops/pro-billing-matrix.json` remain unrecorded: purchase,
  acknowledgement, pending (approved/declined), cancel, already-owned, decline, restore,
  reinstall, refund (revoke/no-revoke), offline-entitled/unentitled matrix rows,
  process-death, out-of-app purchase and paid sanity are **BLOCKED - NOT RUN**. Unit,
  component and fake-store tests are not real Play verification.
- **No on-device brand-kit CRUD on an entitled device.** Brand-kit model/store/apply and
  panel tests pass, but the kit UI only renders for an entitlement holder; no entitlement
  exists and no fake entitlement was injected.
- **No upload, rollout, publish, merge or policy deploy.** Nothing was uploaded to Play,
  no internal/closed/open/production track was changed, no product was created, and the
  hosted privacy policy was not edited or redeployed. The 0.1.1 production artifacts are
  untouched (`RESULT: MATCH`).
- **Hosted policy remains the 0.1.1 text** and is hash-locked by Bun CI. The 0.2.0
  privacy update (Purchases paragraph + removal of the stale `CAMERA` claim) exists only
  as the owner-approval patch `docs/release-ops/privacy-policy-purchases.patch`.
- **Old evidence directory** `qa-evidence/data-safety-vc3/` is historical for the earlier
  `ff0d3f29` build that still declared `CAMERA`; it is marked superseded.

## Evidence index

| File | Contents |
| --- | --- |
| `build-info.json` | Copy of `apps/mobile/www/build-info.json` (commit, dirty flag, build time) |
| `sha256sums.txt` | Size and SHA-256 of release APK, rc3 APK and AAB |
| `merged-manifest-release.xml` | Gradle merged release manifest from the final build |
| `aab-manifest.xml` | `bundletool dump manifest --bundle=app-release.aab` |
| `permissions-release-apk.txt`, `permissions-rc3-apk.txt` | `aapt2 dump permissions` |
| `badging-release-apk.txt`, `badging-rc3-apk.txt` | `aapt2 dump badging` (package, version, permissions, features) |
| `xmltree-release-apk.txt` | `aapt2 dump xmltree --file AndroidManifest.xml` of release APK |
| `permissions-summary.txt` | Parsed permission lists, feature flags and assertions |
| `signer-release-apk.txt`, `signer-rc3-apk.txt` | `apksigner verify --verbose --print-certs` |
| `signer-aab.txt` | `keytool -printcert -jarfile app-release.aab` |
| `verify-web-bundle.txt` | `verify_web_bundle.py` output for source, both APKs and AAB |
| `production-artifacts-preserved.txt` | Before/after comparison of `play-artifacts-dl/` (`MATCH`) |
| `source-paths-diff.txt` | Product-source diff check from `c4462861` to final branch head |
| `device-rc3-check.txt` and `device-*` | Supplementary rc3 device screenshots/XML/logcat and preflight/doctor outputs |
