# Audit coverage ledger

Status: partial. This file records what has actually been inspected and
verified, plus what remains. Do not claim full source audit until every
area below is marked INSPECTED with evidence.

## Areas inspected and verified

| Area | Files / paths | Findings | Verification |
| --- | --- | --- | --- |
| Android root build | `apps/mobile/android/build.gradle`, `capacitor-cordova-android-plugins/build.gradle`, `app/build.gradle`, `settings.gradle` | Duplicate `kotlin-stdlib` classes on generated cordova plugin androidTest classpath (fixed by aligning jdk7/jdk8 shims to `kotlinVersion`) | `./gradlew assembleDebugAndroidTest` BUILD SUCCESSFUL; `:capacitor-cordova-android-plugins:checkDebugAndroidTestDuplicateClasses` PASS |
| Build identity / stale bundle | `apps/mobile/package.json`, `apps/mobile/scripts/write-build-info.mjs`, `scripts/ci/verify_web_bundle.py`, `.github/workflows/{mobile-ci,qa3-apk,play-bundle,release}.yml`, `apps/mobile/scripts/build-android-*.sh`, `scripts/ci/qa3-*.sh` | Stale `assets/public` could enter debug/QA/release/installed packages with no gate | 15 self-test cases PASS; source/sync/APK/installed checks verified locally on rebuilt debug APK; old APK correctly rejected |
| Export lifecycle | `apps/mobile/android/app/src/main/java/app/cutlyra/editor/export/ExportWorkspace.kt`, `ExportSession.kt`, tests | Previously audited (PR #168-#170); cancel/retry/orphan recovery covered | `ExportSessionTest`, `ExportWorkspaceTest`, `ExportCancellationInstrumentedTest`, `ExportOverlaySessionIsolationInstrumentedTest` |
| Media/export validation | `scripts/qa/validate-export.py`, `scripts/qa/test-validate-export.py` | VFR decode fixed in PR #180; silent-project semantic flag is expected | 15 validator cases; local ffmpeg 9.1 validation of physical exports |
| Missing media / relink | `packages/mobile-ui/src/components/panels/edit-panel.tsx`, relink resolver, `NativeBridgePlugin` probe | Lost custody file not detected on Android (PR #181 fixed); physical journey PASS on 5e71cb8d | Unit tests + physical evidence |
| Waveform | `packages/mobile-ui/src/components/timeline/audio-waveform-mini.tsx`, `waveform-summary.ts` | Canvas exceeded WebView backing-store limit on long audio (PR #182 fixed) | Unit tests + physical 8-min MP3 retest on 3ecb649e |
| Overlay export | `packages/editor-core/src/export/visual-overlay.ts`, `overlay-frames.ts` | 3-arg `drawImage` failed for emoji sticker clip geometry (PR #183 fixed) | Unit tests + physical emoji/rocket exports on 3ecb649e |
| Native numeric args | `apps/mobile/android/app/src/main/java/app/cutlyra/editor/PluginCallArgs.kt` (and callers) | JS numbers read as 0 by `getLong`/`getDouble` (PR #180 fixed) | `PluginCallArgsTest`; physical Reverse/Freeze retest on 3336daa4 |
| Device isolation guard | `apps/mobile/android/app/device-isolation.gradle`, `apps/mobile/android/scripts/test-device-isolation.sh` | Guard refuses physical devices for Gradle device tasks | Self-test script; used for all local Gradle runs |
| Release/QA workflows | `.github/workflows/*.yml`, `scripts/ci/qa3-verify-apk.sh`, `scripts/qa/verify_qa3_apk.py` | Missing embedded-bundle verification for non-release artifacts (fixed in this cycle) | YAML structural review; local simulation of verifier |
| Storage preflight (partial) | `StillProxyMaterializer.kt`, `ProcessedAudioExport.kt`, `NativeBridgePlugin.kt` | Free-space reserves exist for still materialization (16 MB), noise-reduction render (16 MB) and voiceover capture (8 MB); no global video-export reserve found yet | Controlled emulator low-storage run 2026-12-20: refusal at 10.4 MB free with clear message, no `exports` residue, retry PASS after cleanup; `ExportWorkspace.kt` source read |
| Manifest / component exposure | `AndroidManifest.xml`, `res/xml/file_paths.xml`, `MainActivity.java`, `device-isolation.gradle` | Only `FirstRunActivity` exported (launcher); `MainActivity` exported=false; FileProvider exported=false, single `cache-path`; `SpikeDiagnosticsPlugin` registered for all build types (hardening note); INTERNET/CAMERA declared but unused/unreachable per comments | Source read; prior manifest/audit docs |
| Native plugin security re-audit (2026-12-20) | `NativeBridgePlugin.kt`, `MainActivity.java`, `SpikeDiagnosticsPlugin.java`, `backup/BackupArchive.kt`, `media/MediaPickerIntents.kt`, `export/GalleryExportPublisher.kt` | Permissions requested at point of use (CAMERA for camera capture, RECORD_AUDIO for voiceover; voiceover cancelled in `handleOnStop`); SAF picks persist only the matching read/write grant; no third-party URI grants; archive delete/export ownership uses native pick probe, not JS-echoed size; archive entry paths reject `..`, leading `/`, backslash, NUL; subtitle import bounded to 2 MB with extension/content validation; gallery export uses scoped MediaStore `IS_PENDING`; `SpikeDiagnosticsPlugin` exposes only memory footprint and a bundled-clip cache export that deletes its output (D-013), and the `cutlyra-spike://` deep link only acts in-app because `MainActivity` is not exported. Hardening gaps recorded as D-016 (unconfined raw path in `fileFromNativeUri`) and D-017 (unsanitized `assetId` in `saveGeneratedAudio`) | Source read 2026-12-20 |
| Dependency / licensing regeneration (2026-12-20) | `bun.lock`, `scripts/generate-third-party-notices.mjs`, `scripts/audit-wasm-licenses.mjs`, `scripts/offline-audit.mjs`, `apps/mobile/scripts/copy-legal-notices.sh`, `docs/THIRD_PARTY_NOTICES.md` | npm/Bun notices block was stale (D-015); regenerated and committed. Rust WASM closure: no missing or review-required licenses. Offline audit at source level: clean (only known-gap warnings for onnxruntime-web/transformers.js). Mobile CI asserts all five legal files are present in debug APK and release AAB | Generator exit 0; `audit-wasm-licenses.mjs` exit 0; `offline-audit.mjs --skip-build-check` exit 0; diff parsed by license group |
| Keyframe retest uncertainty | Physical rocket retest artifacts `audit/qa3-3ecb649e-physical-retests/` | First rocket export was static; second with two keyframes exported measured motion | Decoded frame centroid analysis (`rocket-centroid.txt`); classified as interaction/method issue, no code defect reproduced |

## Areas still requiring inspection before release

| Area | Status |
| --- | --- |
| Full `NativeBridgePlugin.kt` security/permission/URI-grant review | REVIEWED 2026-12-20 (see new row above); hardening notes D-016/D-017 recorded |
| `packages/editor-core` persistence/migrations/backup/restore source review | PRIOR TESTS ONLY; not re-read this cycle |
| WebView JS bridge exposure / `allowMixedContent` / asset loader config | Config re-read: `allowMixedContent: false`, local bundled assets only, no remote `url`; Capacitor bridge defaults; `SpikeDiagnosticsPlugin` note above |
| Manifest permissions, exported components, FileProvider paths | Reviewed 2026-12-20 (manifest/FileProvider row above) |
| Dependency vulnerabilities / third-party notices regeneration | REVIEWED 2026-12-20: notices regenerated (D-015, 0 removed, 19 permissive additions, no LGPL change); WASM license gate PASS; offline audit clean at source level; Bun CI offline-audit gate runs on every push |
| Play policy: target SDK, Data Safety wording, 16 KB ELF, content rating | PARTIAL - readiness docs corrected 2026-12-20; live/source privacy policy still omits local voiceover microphone use (D-014, owner must update+redeploy; Bun CI enforces hosted==source); targetSdk 36, 16 KB ELF in CI |
| Accessibility source + TalkBack flow | NOT RUN |
| Performance on physical device (D1-D5 prior on a76dae0c; current candidate not remeasured) | PARTIAL |
| All 12 templates, captions burn-in, SRT/VTT, filters, masks, chroma | PRIOR PHYSICAL EVIDENCE on earlier QA3 builds; not all repeated on 3ecb649e |
| iOS shell (not shipped target) | OUT OF SCOPE for v0.1.0, CI compile-only |
