# Build-variant equivalence: production `release` vs `rc3` vs `qa3`

Purpose: state exactly what the physical-device qualification build is, what it shares with the
Play / direct-distribution artifact, and what it does not. Written 2026-12-26 from
`apps/mobile/android/app/build.gradle`; updated 2026-12-31 for the 0.2.0 / versionCode 3
Pro candidate (same variant definitions; permissions row now reflects the post-`091d20d1`
manifest).

## Summary

- The shipped artifact is the **`release`** build type (`bundleRelease` → AAB, `assembleRelease`
  → APK).
- **`rc3`** is `initWith buildTypes.release` with exactly two overrides: `applicationIdSuffix
  ".rc3"` and an explicit `debuggable false`. It is the **equivalent physical-qualification
  variant** for a release candidate: same code, same web bundle, same native libraries, same
  manifest and permissions, same signing key, same minification settings. The only intended
  difference is the package id.
- **`qa3`** is a different thing: `initWith buildTypes.debug`, `debuggable true`, signed with
  the owner's QA3 keystore (password not on this host), `applicationIdSuffix ".qa3"`, and the
  debug pipeline keeps the internal QA/spike payload the release pipeline prunes. QA3 is
  **not** equivalent to the shipped artifact; it is the older owner-installable regression
  build. No QA3 signing blocker is claimed for the release artifact.

## Property-by-property

| Property | `release` (shipped) | `rc3` (physical qualification) | `qa3` (regression build) |
| --- | --- | --- | --- |
| Gradle build type source | `buildTypes.release` | `initWith buildTypes.release` + `applicationIdSuffix ".rc3"`, `debuggable false` | `initWith buildTypes.debug` + `applicationIdSuffix ".qa3"`, `debuggable true`, `minifyEnabled false` |
| applicationId | `app.cutlyra.editor` | `app.cutlyra.editor.rc3` | `app.cutlyra.editor.qa3` |
| versionName / versionCode | `0.2.0` / `3` | same (inherited) | same (inherited) |
| minSdk / targetSdk / compileSdk | 29 / 36 / 36 | same | same |
| `debuggable` | false (release default) | false | **true** |
| `minifyEnabled` (R8) | **false** — as configured in `build.gradle`; the shipped release is not R8-minified. Older docs that describe release as R8/minified are stale | false (inherited) | false |
| `ndk.debugSymbolLevel` | `FULL` | `FULL` (inherited) | not set (debug default) |
| Signing key | Play upload key `CN=Cutlyra Play Upload, O=Cutlyra`, cert SHA-256 `9001715e20cf3303f14a4a50f2b3ab11550b6543f2bee3158713b88bf5e6bcda` (when signing env vars are present) | same key (via `signingConfigs.release`) | QA3 keystore (not on this host) → unsigned when absent |
| Application code (Java/Kotlin, dex) | release compilation | identical inputs, same build type settings | debug compilation |
| Dex obfuscation, measured on the shipped artifact | original class names present in `classes.dex` (`NativeBridgePlugin` x31, `BackupArchive` x33, `GalleryExportPublisher` x6) — no mapping file is produced, confirming `minifyEnabled false` | same build type, so also unminified | debug, unminified |
| Web bundle (`assets/public`) | `apps/mobile/www` from the same commit; release task `pruneSpikeAssetsForRelease` removes spike/autotest/legacy-harness payload | same — `pruneSpikeAssetsForRelease` now runs for both `release` and `rc3` (`androidComponents` registers the dependency for both build types as of 2026-12-26), so an `assembleRc3` alone produces the pruned asset set; the rc3 APK is checked for zero internal QA payload entries (verified: 106,253,327 B, grep count 0) | debug payload retained (spike/autotest assets may be present) |
| Native libraries (`lib/arm64-v8a`, `lib/x86_64`) | `libcutlyra_whisper.so` (whisper.cpp) etc. from the same CMake build | identical hashes to the release APK | identical native inputs, debug pipeline |
| Whisper model | `assets/models/ggml-tiny.en.bin`, SHA-256 `921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f`, stored uncompressed (`noCompress 'bin'`) | same | same |
| Manifest, permissions | `INTERNET`, `RECORD_AUDIO`, `com.android.vending.BILLING`, libs add `ACCESS_NETWORK_STATE`, `WAKE_LOCK`; **no `CAMERA`**; `allowBackup=false`, `extractNativeLibs=false` | same manifest merger inputs; only `package` and the FileProvider authority (`${applicationId}.fileprovider` → `app.cutlyra.editor.rc3.fileprovider`) differ | same permissions plus debug manifest additions if any |
| FileProvider authority | `${applicationId}.fileprovider` | `${applicationId}.fileprovider` (suffix-derived) | `${applicationId}.fileprovider` |
| Storage paths | app-private dirs under `app.cutlyra.editor` | same code, app-private dirs under `app.cutlyra.editor.rc3` (no shared data with any other variant) | app-private dirs under `app.cutlyra.editor.qa3` |
| Capacitor config / WebView | bundled `www`, `server.hostname appassets.androidplatform.net`, `androidScheme https`, `allowMixedContent false`, no remote URL | same | same |
| Network security config | none declared (platform default; no cleartext exception in manifest) | same | same |
| Internal diagnostics plugin (`SpikeDiagnosticsPlugin`) | registered only in debuggable builds | not debuggable → not registered | debuggable → registered |

## Why rc3 exists (and why not the production APK on this phone)

The owner's POCO already carries `app.cutlyra.editor` v0.1.0 signed with a different key. Android
refuses an in-place update signed by another key (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`), and
uninstalling that build would destroy its projects. `rc3` therefore coexists as a separate
package signed with the Play upload key, so the release pipeline is exercised without touching
the older app. Installing the production build on that specific phone is an owner decision
(back up, then uninstall the 0.1.0 build) and is recorded as a limitation, not a defect.

## How the equivalence was checked on the final candidate

Filled in for the candidate staged in `Cutlyra-Private/Release/`; see the release folder's
`README-STATUS.txt` and `RELEASE_STATE.json` for the exact numbers.

- AAB + release APK built from a clean tracked tree at the merged `main` commit; web bundle
  identity verified by `scripts/ci/verify_web_bundle.py` (commit matches, `dirty=false`).
- rc3 APK built from the same tree after `assembleRelease` with the same signing env vars.
- `aapt2 dump badging` / `apksigner verify --print-certs` on both APKs: same signer SHA-256,
  same versionCode/versionName, same SDK levels; only `package name` / FileProvider authority
  differ.
- `verify_web_bundle.py` on both: same commit and same file set after release pruning.
- `apksigner`/entry-set comparison: the rc3 APK's native libraries, whisper model and web assets
  match the release APK (hash-compared at build time; numbers in `README-STATUS.txt`).
- rc3 APK contains zero `spike.html` / `assets/spike-*` / `assets/autotest-*` /
  `assets/legacy-harness-*` / `spike-assets/` entries.
