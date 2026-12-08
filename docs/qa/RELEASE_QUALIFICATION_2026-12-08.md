# Release qualification — 2026-12-08

**Head under test:** `main` @ `d5d3b9b2` (PR #153; PR #152 is `1fa19d15` beneath it).
**Scope of this pass:** Phases 4 and 5 of the noise-reduction mission (native artifact
lifetime + payload integrity; offline sound library), and the release-qualification
evidence below. Phases 6–8 for the wider product (feature freeze across every tab,
QA APK/AAB distribution, R8 mapping, release notes) are **not** complete; this file
records only what was actually executed.

Nothing in this pass uploaded to Google Play, changed signing configuration, or
touched a published artifact. The shipped v0.1.0 build, the owner's signing identity,
the POCO installs and all user projects are untouched.

## 1. Merge gate — all seven required checks

Each merge in this pass happened only after every required check passed.

| Check | PR #152 (`1fa19d15`) | PR #153 (`d5d3b9b2`) |
| --- | --- | --- |
| `invariants (ubuntu-latest)` | pass | pass (3m33s) |
| `invariants (windows-latest)` | pass | pass (6m33s) |
| `invariants (macos-latest)` | pass | pass (7m12s) |
| `Android (debug APK)` | pass | pass (4m51s) |
| `iOS (simulator, unsigned)` | pass | pass (2m31s) |
| `Android instrumentation (API 35 emulator)` | pass (16m12s) | pass (15m7s) |
| `Android instrumentation (R8 test variant)` | pass (14m34s) | pass (15m21s) |

The API-35 job ran **145** instrumented tests on PR #152's head (144 on the previous
head; the new `NoiseReductionPanelInstrumentedTest` journey is the extra one) and the
same suite on PR #153, which also exercises the new Audio panel's search field,
category chips and scrolling sound list through that journey.

## 2. Local verification on this head

Run on the owner's machine with `JAVA_HOME=~/.jdks/jdk-21.0.12.1+1`:

| Command | Result |
| --- | --- |
| `bun test packages/editor-core/src/audio` | 100 pass, 0 fail |
| `bun test packages/editor-core/src/sounds` | 10 pass, 0 fail |
| `bun test packages/editor-core/src/effects/definitions/__tests__/m8-effects.test.ts packages/editor-core/src/media/__tests__/library-audio.test.ts` | 19 pass, 0 fail |
| `bun test packages/mobile-ui` | 222 pass, 0 fail |
| `bun run check-types` (editor-core, mobile-ui) | clean |
| `eslint` on every changed file | clean |
| `:app:compileDebugKotlin`, `:app:compileDebugAndroidTestKotlin` | BUILD SUCCESSFUL |
| `:app:testDebugUnitTest --tests "app.cutlyra.editor.export.audio.*"` | `ProcessedAudioPinsTest` 4/4, `StreamingDenoiseTest` unchanged |

Not run locally: `connectedDebugAndroidTest` (no emulator on this machine), so every
device-level statement in this file comes from CI, not from a local run.

## 3. QA APK built for this head

| Field | Value |
| --- | --- |
| Task | `:app:assembleQa` |
| Output | `apps/mobile/android/app/build/outputs/apk/qa/app-qa.apk` |
| Package | `app.cutlyra.editor.qa2` (isolated QA identity, debug-signed, `debuggable true`, unminified) |
| `versionName` / `versionCode` | `0.1.1` / `2` |
| Size | 21,741,568 bytes |
| SHA-256 | `895cfd533ef048c7328667b17deec44250e914975e1dff35a334d655c9274a17` |

This APK was built but was **not installed anywhere** in this pass — no device or
emulator was attached. It exists as build output only; it was not uploaded, published
or distributed.

### AAB not produced — disk-space limitation

`:app:bundleQa` failed with:

```
Execution failed for task ':app:buildQaPreBundle'.
> java.io.IOException: There is not enough space on the disk
```

At the time of the run the host volume had **79 MB free of 476 GB (100 % used)**. The
bundle, and with it the R8 mapping artifact that accompanies a release build, must be
produced on a machine with free space (or by the release workflow) before a store
submission. This is a host limitation, not a build failure — nothing in the source
was changed to accommodate it.

## 4. What is qualified after this pass

| Area | Status | Evidence |
| --- | --- | --- |
| Noise-reduction panel reachable in the APK (enable/cancel/retry journey) | Verified on API-35 + R8 emulators | `NoiseReductionPanelInstrumentedTest` |
| NR export correctness (attenuation, signal preservation, fail-closed, bypass equality, reuse) | Verified on API-35 + R8 emulators | `ExportNoiseReductionInstrumentedTest` |
| NR artifacts never evicted while an export is reading them | Unit-verified | `ProcessedAudioPinsTest`, `Media3Exporter` release paths |
| Corrupted/overwritten NR artifact is re-rendered, never played | Unit-verified | `ProcessedAudioPinsTest.aCacheHitRequiresThePublishedDigest` |
| Sound library grouping/search/filter | Unit-verified | `local-sounds.test.ts` |
| Sound library insert → export audible | Verified on API-35 + R8 emulators | `ExportLibraryAudioInstrumentedTest` (pre-existing), `library-audio.test.ts` |
| Audio panel's new search field, chips and preview | Reached and exercised only through the NR journey's insert step on the emulator | `NoiseReductionPanelInstrumentedTest`; the preview button itself was **not** observed playing audio |

## 5. Not verified (do not treat as qualified)

- **Physical device.** Every device statement above is an emulator (API-35) result or a
  CI unit result. No physical-device pass was run for the NR panel or the new Audio
  panel UI.
- **Sound preview playback.** The panel was rendered and its insert path driven on an
  emulator, but no test asserts that `new Audio(dataUri).play()` actually produces
  sound in the Android WebView, nor how it behaves when the WebView refuses autoplay.
- **Long media.** NR export is qualified on short fixtures; a 10-minute or longer
  denoise render remains unmeasured on device.
- **Multi-clip / combined effects with NR.** Denoise plus EQ, ducking, speed ramp and
  keyframed volume in one export is not covered by a device test.
- **AAB / R8 mapping / release notes.** See §3.
- **Play Console work.** Out of scope for this pass and not performed.

## 6. Reproducing the checks

```bash
# Merge gate (what CI runs)
bash scripts/invariants.sh

# Focused audio/UI checks used in this pass
bun test packages/editor-core/src/audio
bun test packages/editor-core/src/sounds
bun test packages/mobile-ui

# Android unit tests + QA APK
cd apps/mobile/android
JAVA_HOME=~/.jdks/jdk-21.0.12.1+1 ./gradlew :app:testDebugUnitTest :app:assembleQa

# Instrumented suites (needs an emulator)
./gradlew :app:connectedDebugAndroidTest
./gradlew :app:connectedR8testAndroidTest -PcutlyraR8Test
```
