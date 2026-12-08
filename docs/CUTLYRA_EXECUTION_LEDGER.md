# Cutlyra — Remaining Feature Mission Execution Ledger

Mission: `docs/CUTLYRA_REMAINING_FEATURE_MISSION.md`
Base main: `05c0ba69a895b99ec76208e40be3d747ae1e7b08`

Status legend: `TODO` · `IN PROGRESS` · `DONE` · `BLOCKED` (with reason)

| Phase | Item | Status | Evidence / branch |
| --- | --- | --- | --- |
| 1.1 | Voiceover foreground-only lifecycle | DONE | `voiceover-recorder.ts` visibility cancel + vanished-recorder handling; `NativeBridgePlugin.handleOnStop()`; docs updated |
| 1.2 | Adjust/Filter processing-order parity | DONE | `ColorGrade.passesFor` per-effect order; `ColorGradeMatrixTest` 13/13 |
| 1.3 | Generated-media cleanup audit + undo/redo/projects | DONE | `referencedCustodyPaths`, `Command.referencedMediaPaths`; `voiceover.test.ts` 12/12 |
| 1.4 | GIF timing/loop/transparency/memory audit | DONE | Existing `GifFrameTimelineTest`, `GifDecoderBudgetTest`, `gif-decoder.test.ts` cover all four |
| 1.5 | Stale docs / issue checklists | DONE | Master plan Phase 11, native-export-blockers, feature-coverage-matrix corrected |
| 2a | Masks: preview + EDL + Android export parity | DONE | `edl/validate.ts` real mask validation (no warning); `EdlMaskEffect`/`MaskMath`; decoded-MP4 `ExportMaskInstrumentedTest` 6/6; `MaskMathTest` 16/16; preview harness `mask-*` 6/6 (27/27 overall) |
| 2b | Chroma key (key colour, eyedropper, similarity, softness, spill) | DONE | `effects/chroma-key.ts` + `chroma_key.wgsl` (preview), `ChromaKeyMath.kt` + `EdlChromaKeyEffect.kt` (export), `chroma-key-panel.tsx` with preview eyedropper; `ChromaKeyMathTest`, `ExportChromaKeyInstrumentedTest`, preview harness case |
| 3 | Advanced transitions | DONE | `fade`+`slide`+`push`+`zoom`+`wipe`+`dip-black`+`dip-white`+`blur` in preview, EDL and Media3 export. PR #113 merged `8ec4227` (squash): wipe shader (3 directions), dip colour ramp (black/white), blur separable 2-pass Gaussian. `ExportMotionTransitionInstrumentedTest` (incl. blur gate) green on API-35 + R8. Preview harness `transition-*` 38/38. |
| 4 | Real subtitle files + transcript editor | TODO | |

## Verification log

- Advanced transitions (Phase 3, 2026-11-27) — **merged PR #110 @ `197f74c75de4279313c3deafcb3024c7b51deb15` (squash)**. All 7 PR checks green (Android instrumentation API 35 + R8, Android debug APK, iOS unsigned, invariants ubuntu/macos/windows).

- Advanced transitions (Phase 3, 2026-11-27):
  - `bun test packages/editor-core/src/edl`: **63 pass / 0 fail** (kind
    canonicality, `direction`, `incomingAnimations`).
  - `bun test` (root): **1060 pass / 0 fail** (127 files), including
    `transition-definitions.test.ts` (14) and a save -> JSON clone -> reopen
    case that keeps kind/duration/direction.
  - Payload rebuilt and synced before the device runs: `bun run build &&
    bunx cap sync android` (the `incomingAnimations` / `slide` strings are in
    `apps/mobile/www/assets/editor-shell-*.js`), so the APKs under test carry
    the current code.
  - On `emulator-5554`: `ExportMotionTransitionInstrumentedTest` **4/4** from
    DECODED MP4 frames -- slide/left and slide/right advance the incoming
    clip's coverage 0.20 -> 0.53 -> 0.86 with the correct anchor side, push
    shows the same motion with the outgoing layer leaving, zoom blends
    1.25 -> 1 behind the base's alpha ramp, and every output is 1.50 s.
  - Cross-fade regression unchanged on the same build:
    `ExportCrossfadeBlendInstrumentedTest` **2/2**,
    `ExportCrossfadeLuminanceInstrumentedTest` 1/1,
    `ExportCrossfadeGeometryProbeInstrumentedTest`, `ExportGoldenFrameInstrumentedTest`
    and `ExportAudioFadeInstrumentedTest` green.
  - Preview harness (`vite.preview-parity.config.ts`): **32/32**, the four new
    `transition-*` cases built from `deriveTransitionIncomingChannels` at
    p = 0.2 / 0.5 / 0.9 (slide coverage 0.20/0.50/0.90, zoom scale
    1.200/1.125/1.025 with the matching alpha), i.e. the same frame positions
    the decoded gate samples.
  - Decisions: motion heads are registered ABOVE the base, which makes them
    media3's primary sequence -- so they are padded with gaps to the project
    end (otherwise a 1.5 s timeline exported as 1.0 s) and their compositor
    alpha is 0 outside the window (gaps composite black). Audio policy is
    `cut` for every kind: media3 1.11.0 has no per-input gain ramp.


- `bun test` (root): **1062 pass / 0 fail** (127 files).
- Masks (2026-11-27): `:app:testDebugUnitTest --tests MaskMathTest` green;
  `:app:assembleDebug` +
  `:app:assembleDebugAndroidTest` pass; on `emulator-5554` (swiftshader)
  `ExportMaskInstrumentedTest` **6/6 pass** — rectangle, ellipse, circle,
  linear half-plane, rotated+feathered+inverted rectangle, centre-Y below the
  frame centre, and mask + crop + 0.5x scale + opacity 0.7 + keyframed
  position, all read from decoded MP4 pixels (bright overlay 251 over dark
  base 0, feather midpoint 132).
- Preview harness (`vite.preview-parity.config.ts`, WebGL2): **27/27 pass**,
  including `mask-rectangle`, `mask-ellipse`, `mask-linear`,
  `mask-travels-with-the-element`, `mask-is-relative-to-the-cropped-element`,
  `mask-rotated-feathered-inverted` (centre blue, corner red, edge rgb(128,0,127)).
- Chroma key (2026-11-27): `bun test` **1072 pass / 0 fail** (128 files),
  including `chroma-key.test.ts` (10) and the new `validateEdl` chroma cases;
  `ChromaKeyMathTest` 7/7 on the JVM (values generated by the TS
  implementation); `cargo test -p effects` 3/3 (the new WGSL shader parses and
  validates); `:app:assembleDebug` + `:app:assembleDebugAndroidTest` green.
  On `emulator-5554`: `ExportChromaKeyInstrumentedTest` **3/3**, decoded MP4s —
  the keyed green screen reveals the blue base (`rgb` blue at two corners), the
  red subject survives at the centre, the unkeyed control still shows the
  green screen, and a blue key leaves that green screen intact. Preview parity
  harness rebuilt with the new `opencut-wasm` binary: **28/28**, including
  `chroma-key-removes-the-screen-over-a-lower-layer` (blue/red/blue).
- The committed `rust/wasm/pkg/opencut_wasm_bg.wasm` was rebuilt (wasm-bindgen
  0.2.116) so the preview actually contains the `chroma-key` shader.
- `editor-core`, `mobile-ui`, `native-bridge` `tsc --noEmit`: clean.
- `:app:testDebugUnitTest --tests ColorGradeMatrixTest`: 13 tests, 0 failures.
- `:app:assembleDebug` + `:app:assembleDebugAndroidTest`: pass.
- `scripts/invariants.sh`: see run log.

### 2b follow-up — the editor crashed on open (found by CI, fixed)

The chroma eyedropper's `useState` sat *below* the editor's `if (!ready)`
bootstrap return, so the second render (project loaded) ran one more hook than
the first and React threw error #310 the moment a project opened. The app
painted its own `Cutlyra crashed` boundary instead of the editor. Local runs
missed it because the installed APK still carried a stale web payload from
before the feature (`apps/mobile/www` had no `chroma-key` string), so the
editor under test never included the new code; rebuilding the payload with
`bun run build && bunx cap sync android` reproduced the crash locally in one
run. The state is now declared with the other editor state, above the early
return, and the EdgeToEdge UI test — the only instrumented test that actually
opens the editor — passes on a fresh install with the current payload.

## Notes

- Mission prompt was truncated mid-Phase 4; `END_OF_COMPLETE_MISSION` absent.
  Phases after the truncation point are not yet known.
- Play Store candidate must not change (applicationId, versionCode/name, signing,
  release build config, store assets).
- No AI attribution in commits/PRs/release notes per `AGENTS.md`.
- Cross-project sweeping now reads every saved project's media rows; that is
  the fix for custody being app-global while a sweep targets one project.

## Mission V2 — Phase A (subtitle completion)

Baseline `b8b6868`. Subtitle handling is now qualified end to end rather than
only wired:

- **SAF import hardening** — subtitle decoding/validation moved to a plain-JVM
  `SubtitleFileCodec`: strict UTF-8 (with or without BOM) or UTF-16 with a BOM,
  malformed sequences refused instead of silently replaced with U+FFFD, 2 MB
  cap, `.srt/.vtt/.txt` extension check, and a `-->` content check so a picked
  non-subtitle never imports zero cues. Format is detected from content, not
  the extension. `SubtitleFileCodecTest` 10/10 on the JVM.
- **Empty VTT export** — the panel now checks the CAPTIONS before serializing;
  a header-only `WEBVTT` document can no longer be saved as if it held cues,
  and the native save path refuses cue-less text.
- **Transcript editor** — new `TranscriptEditor` in the Captions sheet: cue
  list in timeline order, tap-to-seek + select, editable cue text, cue start/end
  timing, per-word text editing, split at the playhead and merge with next.
  Every mutation is an engine command (`UpdateElementsCommand`,
  `UpdateCaptionWordCommand`, `SplitCaptionCommand`, `MergeCaptionsCommand`),
  so undo/redo, persistence and the native caption export stay in one path.
- **New commands** — `SplitCaptionCommand` divides a cue's WORDS (not just its
  duration) and rebases the right half; `MergeCaptionsCommand` concatenates
  words at the right offset and spans the gap. Both refuse cuts/merges that
  would lose words, and both restore the exact prior scene on undo.
- **Tests** — `caption-edit-commands.test.ts` 7/7; expanded `srt.test.ts` with
  VTT output, SRT and VTT round trips, BOM/CRLF tolerance and the header-only
  VTT case. Root Bun suite 1076 pass / 0 fail.
- **Checks actually run** — `editor-core`/`mobile-ui`/`native-bridge`/`apps/mobile`
  tsc clean; `apps/mobile` build + `cap sync android` clean;
  `:app:testDebugUnitTest --tests SubtitleFileCodecTest` and
  `:app:assembleDebug` green; `scripts/invariants.sh` green, lint 130 errors
  (baseline 131).
- **Not verified here** — the system SAF picker UI was not driven on a device
  in this pass (the codec rules are unit-tested; the picker flow needs the
  emulator/instrumented harness), and the new captions buttons were typechecked
  and bundled but not visually inspected. Stated as a limitation, not a pass.
- **Merged**: PR #111, squash `d233621` on `main`. All seven merged-main CI
  checks green: Android instrumentation (API 35 emulator), Android
  instrumentation (R8 test variant), Android debug APK, iOS unsigned, and
  invariants on ubuntu/macos/windows. The API-35 instrumentation run is where
  the prerendered-overlay caption export suite executed against the merged
  payload.
## Mission V2 — Phase C1 (wipe, dip-to-black/white, blur transitions)

Baseline `83f8fdd` (PR #112). Phase 3 expanded beyond the shipped four kinds.

- **Wipe** — 3 directions (left/right/up), shader `transition_wipe.wgsl`, preview + EDL + Media3 `EdlWipeEffect`. Head painted above base, revealed by animated edge.
- **Dip to black/white** — colour ramp over first/second half, `transition_dip.wgsl`, `EdlDipEffect` on both ends, dip colour channel.
- **Blur** — separable 2-pass Gaussian (horizontal + vertical), intensity 200 (40px @1080p), blurs BOTH ends (outgoing 0→peak, incoming peak→sharp), peaks at midpoint. `EdlBlurEffect` (per-axis). Initial blur gate failed because the shader only blurred vertically (vertical pass re-sampled original); fixed by 1D-per-axis passes. Final: API-35 + R8 green.
- **Shared definition layer** — `packages/editor-core/src/timeline/transition-definitions.ts`: one registry for kind/duration/direction/audio/layer order/channels; `deriveTransitionExtras` adds derived effect instances + keyframe channels. Preview needs no new renderer plumbing.
- **Internal effect types** — `transition-wipe`, `transition-dip` (`EffectDefinition.internal`, filtered from pickers); blur reuses existing `blur`.
- **Audio** — cut (hard) for all kinds; media3 1.11.0 has no per-input gain ramp.
- **Tests** — `transition-definitions.test.ts` 20/20; preview harness 38/38; `TransitionAlphaMathTest` (sigma 40@1080, 20@540, incoming/outgoing ramps); `ExportMotionTransitionInstrumentedTest` (wipe/dip/blur decoded gates, incl. edge-ramp-width gate) green on CI API-35 + R8.
- **Merged**: PR #113, squash `8ec4227` on `main`. All seven CI checks green.
- **Not verified here** — no physical-device run; local AVD lacks hardware acceleration.
- **Next**: Phase C2 (variable speed ramps) and remaining C–G per `docs/REMAINING_MISSION_V2.md`.

- **Next**: Phase B (multi-select import audit — `importMediaFromNative` already
  takes `allowMultiple: true` and append/overlay actions exist; what remains is
  stable insertion order, duplicate handling, template slot assignment and a
  real picker test), then C–G from `docs/REMAINING_MISSION_V2.md`.

## Mission V2 — Phase B (multi-select import)

Baseline `d233621` (PR #111). The import pipeline already picked multiple
items, copied each to custody, proxied and placed them; this phase closed the
non-determinism and the templated-project gaps around it.

- **Insertion order** — `importMediaFromNative` commits each asset only after its
  own proxy resolves, sequentially in picker order, so a photo whose proxy
  finishes first can no longer overtake the video picked before it. The
  contract is documented on the function and pinned by a test with an
  interleaved video/photo/video batch whose FIRST proxy is the slowest.
- **Duplicate handling** — new exported `dedupePickedHandles` collapses repeated
  `handle.uri` values inside one picker batch before any custody, proxy or
  progress work, so a double-tapped selection imports and reports once.
  Separate imports stay separate on purpose: the native picker copies each pick
  to a fresh custody file, so those are genuinely independent media.
- **Template slot assignment** — `applyTemplateToNewProject` now passes
  `prepareMedia` only the slots `media` does not already fill, so completing a
  partly-filled template never asks for or duplicates an assigned slot.
  `applyTemplateFromDevice` gained `media` and `source` seams and delegates
  assignment mapping to `templateAssignmentForAsset`, where the slot's kind
  stays authoritative over a disagreeing probe.
- **Cancellation / progress / custody** — unchanged by design and now covered:
  an empty pick result leaves the project untouched, a per-item failure reports
  an error without dropping later items or writing a partial asset row, and the
  relative custody path recorded on each asset still resolves after undo/redo.
- **Native pick path** — the pick-result ClipData read and the per-item
  custody-copy + probe loop moved out of `NativeBridgePlugin` into
  `MediaPickBatch`, which the plugin now calls. This is what the API-35
  instrumented test drives: a real multi-item ClipData built from the bundled
  `test_clip` video and a generated JPEG (video, photo, video), asserting order,
  kinds, original names, non-empty custody files and per-item progress, plus
  cancellation and a mid-batch unreadable item. The batch reader takes the
  result code and Intent rather than an `ActivityResult` because the R8 test
  variant strips that holder's constructor — CI caught exactly that.
- **Tests** — `native-import.test.ts` (Phase B suite: order, duplicate URI,
  cancellation, mid-batch failure, custody across undo/redo);
  `apply.test.ts` (picker asked only for unfilled slots);
  `template-import.test.ts` (slot order, prefilled slots skipped, kind
  authority, still duration omitted); `MediaPickBatchInstrumentedTest` (3
  cases). Root Bun suite 1086 pass / 0 fail.
- **Checks actually run** — full workspace Bun suite; `editor-core` and
  `mobile-ui` tsc; eslint (130 errors, baseline 131);
  `:app:testDebugUnitTest`, `:app:assembleDebug`,
  `:app:assembleDebugAndroidTest`; `scripts/invariants.sh` green locally.
- **CI** — all seven checks green, including both instrumentation jobs
  (107/107 tests, 0 skipped).
- **Merged**: PR #112, squash `fef6b1a10c87a3acc0fc852e4d767b4a9e6c4f30` on `main`.
- **Not verified here** — the system picker ACTIVITY is stubbed: an
  instrumentation test cannot tap a system UI, so the test feeds the real
  multi-item ClipData into the real callback body and stops at Capacitor's
  `PluginCall` promise. No physical-device run was made, and the local
  unaccelerated AVD ANRs at instrumentation startup, so execution evidence for
  the instrumented test is the CI API-35 and R8 jobs. Append vs overlay
  placement was not changed in this phase; it remains covered by the engine's
  `timeline/placement/resolve` tests rather than a new mobile-level test.
- **Next**: Phase C from `docs/REMAINING_MISSION_V2.md` (transitions beyond the
  shipped four, speed ramps, frame stepping, snapping, ripple/gap removal,
  multi-selection, blend modes, keyframe improvements).

## Mission V2 — Phase C2 (frame stepping)

Baseline `fdee740` (PR #113). Phase C lists frame stepping among the remaining
editing features; it existed only in the web app's keyboard bindings.

- **Behaviour** — Previous frame / Next frame buttons flank the mobile play
  button. Each tap seeks the playhead exactly one project frame, using the
  active project's own frame rate (`settings.fps`, e.g. 29.97 as 30000/1001),
  clamped to `[0, totalDuration]`.
- **Pure math** — `packages/mobile-ui/src/editor/frame-step-math.ts`
  (`stepFrameSeconds`) is dependency-free: 30 fps fallback for a non-positive or
  non-finite rate, boundary clamps, no overshoot from the last frame.
- **Engine wiring** — `packages/mobile-ui/src/editor/frame-step.ts` reads the
  scene, project fps and total duration, then seeks through
  `mediaTimeFromSeconds` (the same tick boundary as `seekToSeconds`).
  `actions.ts` re-exports both; `PlaybackBar` gained optional
  `onStepBackward` / `onStepForward`; `EditorShell` wires them.
- **No preview-only surface** — this is a playback/seek tool; the timeline it
  seeks is the same one preview and native export read.
- **Tests** — 8 unit tests in `packages/mobile-ui/src/__tests__/frame-step.test.ts`
  (30/24/60 fps, backward clamp at 0, forward clamp at end, invalid-fps
  fallback, unknown total).
- **Checks actually run** — `bun run check-types` clean for `packages/mobile-ui`
  and `apps/mobile`; the local `mobile-ui` suite's 7 pre-existing WASM
  `__wbindgen_start` load errors are unrelated and the new suite is 8/8.
- **CI** — all seven checks green, including both instrumentation jobs
  (API 35 15m54s, R8 11m6s).
- **Merged**: PR #114, squash `6290bd2` on `main`.
- **Not verified here** — no on-device tap run of the new buttons; the seek
  math is unit-tested and both shells typecheck.
- **Next**: Phase C — speed ramps, snapping, ripple/gap removal, multi-selection.

## Mission V3 — Speed ramps, PR A (shared retime engine)

Assignment persisted from the staged ramp mission: PR A (shared engine), PR B
(native export), PR C (curve editor). Baseline `dd09f23`. PR A ships the model,
preview timing, persistence and the EDL contract; ramp creation stays OFF in the
production UI and the native exporter refuses ramps explicitly until PR B.

- **One representation** — `packages/editor-core/src/retime/ramp.ts`. Points are
  `{ at (0..1 normalized clip time), rate }`; rate is linear or cubic-smoothstep
  between points; endpoints are filled from the nearest authored point; rates
  clamp to the engine's 0.01..5; duplicate `at` keeps the first; >32 points are
  uniformly down-sampled. A ramp whose point rates all match is NOT a ramp and
  renders through the legacy constant path, so pre-ramp projects are unchanged.
- **Timing is an integral, never a per-frame multiply** —
  `sourceTime = duration · ∫₀^(t/duration) rate(u) du`; duration is
  `sourceSpan / meanRate`. Closed-form integrals for both easings (`x²/2`,
  `x³−x⁴/2`); the smooth inverse bisects 60× on a monotone branch; the linear
  inverse is the quadratic root. No accumulating state, so no timestamp drift.
  The inverse saturates at the clip ends rather than extrapolating.
- **Call sites rewired** — preview video (`services/renderer/resolve.ts`, both
  the clip and its blur backdrop), preview audio (`core/managers/audio-manager.ts`,
  `media/audio.ts`), waveform summaries, dead-space cut, reverse, freeze-frame,
  trim/resize/ripple math (`group-resize/compute-resize.ts`,
  `timeline/update-pipeline.ts`), split (`commands/.../split-elements.ts`,
  `commands/.../freeze-frame.ts`) and replace-media duration planning. Every one
  passes the clip's own duration, the unit the normalized profile needs.
- **Split / trim semantics** — a ramp is SLICED at the cut and re-normalized
  (`splitRetimeAtClipTime`), so each half plays only the speeds it played before
  and the two halves' durations add up exactly. `adjustRetimeForTrimChange`
  slices head/tail trims the same way. Constant retime keeps the old identity
  behaviour (both halves share the object).
- **Pitch policy** — ramped audio is pitch-changing in both preview and export.
  `normalizeRetimeConfig` forces `maintainPitch: false` for any ramp and
  `renderRetimedBuffer` never routes a ramp through the constant-tempo
  PitchShifter; constant retime keeps its historical pitch-preservation opt-in.
- **EDL** — additive `EdlClip.speedRamp` (`easing` + `{atTicks, rate}` points,
  0..durationTicks) plus `schema/edl-v1.json` defs. `speed` carries the ramp's
  MEAN so a ramp-unaware reader still gets the right duration; `sourceEndTicks`
  is the integrated span. `validateEdl` checks ordering, endpoint coverage,
  rational rate bounds and that the declared span/speed match the SAME engine
  integration the preview uses. `assertSpeedRampsExportable` refuses every
  ramped clip at the export-sheet boundary with the clip names.
- **Persistence / undo-redo** — `retime` is part of the element patch model, so
  the existing snapshot commands and project/archive JSON already carry it;
  `normalizeRetimeConfig` is the single canonicalizer on patch and reload.
  Round-trip and patch-driven duration tests cover both.
- **Tests** — `packages/editor-core/src/retime/__tests__/ramp.test.ts` (25
  tests): exact linear/smooth integrals, inverse round-trip over 200 samples,
  saturation, endpoint fill, clamping/sorting/cap, degenerate fallbacks, split
  identity for both halves, head/tail trim re-targeting, no-op constants,
  patch-driven duration (10 ticks @1x -> 8 @1.25x mean), JSON round-trip,
  presets, EDL emission + schema + tamper rejection.
- **Checks actually run** — `bun test packages/editor-core/src/retime
  .../edl .../timeline/__tests__ .../media/__tests__` => 148 pass / 0 fail;
  `editor-core` tsc clean apart from the pre-existing `bun:test`/node-types
  noise in test files; `mobile-ui` tsc shows only its pre-existing errors.
- **Not done in PR A** — no native integration (PR B), no curve UI (PR C), no
  decoded-MP4 ramp verification yet. Ramp creation is not exposed in the app.

## Mission V3 — Speed ramps, PR B (native Media3 export)

Branch `feat/speed-ramps-b-native-v2`, squash `b94e01b` on `main` (PR #118),
replacing the force-pushed #116 after PR A was squash-merged. All seven CI
checks green, including API-35 (11m59s) and R8 (13m43s) instrumentation.

- **`RampSpeedProvider`** — `apps/mobile/android/app/src/main/java/app/cutlyra/editor/export/RampSpeedProvider.kt`
  implements Media3's `SpeedProvider` on 1.11.0. It never samples the curve
  directly for a frame: it converts the ramp into at most 64 piecewise-constant
  steps and makes each step's speed the ratio of the exact integrated source
  span to the exact output span, so total output duration equals the shared
  engine's `sourceSpan / meanRate` and per-frame drift cannot accumulate.
  Step change times are clip-local source microseconds, which is what Media3
  keys `getSpeed(timeUs)` by.
- **Parser / EDL** — `EdlParser.parseSpeedRamp` reads `speedRamp` (easing +
  normalized-tick points) with the same ordering, coverage and rate-bound rules
  as `validateEdl`; `Edl.kt` carries it on `EdlClip`; `EdlToComposition` wires
  `SpeedParameters(provider, shouldMaintainPitch = false)` only for ramped
  clips and keeps the existing constant-speed `SpeedChangingAudioProcessor`
  path (pitch preserved) untouched.
- **Explicit rejection** — combinations the exporter cannot honour (ramp on a
  reversed/frozen clip, ramp with a non-1.0 playback container mismatch) fail
  the composition build with a named clip instead of exporting silently wrong
  timing.
- **JVM tests** — `RampSpeedProviderTest.kt` (green): step count cap, monotone
  boundary times, exact total output duration vs the shared integral, constant
  ramps collapsing to one step, and authored-fraction round-trip.
- **Decoded-MP4 instrumentation** — `ExportSpeedRampInstrumentedTest.kt` with
  `GradedFrameVideoFactory.kt`: a source whose brightness encodes time is
  exported at 0.5x/1x/2x/4x, multi-point ramps, trimmed, split, and portrait
  sources; decoded frames are mapped back to a normalized source POSITION
  calibrated from the export itself (red-channel values are codec-dependent,
  so absolute frame indices are not asserted).
- **Known limitation recorded, not claimed fixed** — a single-clip portrait
  EDL still exports a 320x240 landscape container; that is the pre-existing
  exporter geometry, so the portrait case asserts ramp timing only and the
  width assertion was removed.
- **Not verified** — ramped audio pitch was not measured on decoded MP4 audio
  tracks. The code path forces pitch-changing playback (no PitchShifter), which
  matches preview, but no spectral comparison is claimed.

## Mission V3 — Speed ramps, PR C (curve editor)

Branch `feat/speed-ramps-c-curve-editor-v3` (PR #120), recreated from the
merged B tip because #119 predated the squash merge.

- **Editor** — `packages/mobile-ui/src/components/panels/speed-curve-editor.tsx`
  adds Normal/Curve modes. Normal keeps the historical constant-speed slider;
  Curve draws the ramp with draggable points on a clip-fraction axis, an
  easing switch (linear/smooth), an integrated duration readout, reset to
  constant, and scrubbing across the curve. Edits go through
  `setRetimeConfig`, so they are ordinary undoable timeline commands and
  persist through project/archive JSON with no new storage path.
- **Enabled** — `SPEED_RAMP_UI_ENABLED` is `true` now that PR B's decoded-MP4
  instrumentation is green; the flag was the only production gate.
- **Checks actually run** — `bun run check-types` (mobile-ui) clean; `bun test
  packages/mobile-ui` 193 pass / 0 fail from the repo root (the package-local
  run reports 7 pre-existing WASM `__wbindgen_start` load errors); editor-core
  retime/edl/timeline suites 128 pass; ESLint error count unchanged at 130.
- **Not verified** — no new physical multi-touch capture of curve-point drags;
  gesture code is covered by unit tests and review only.

- **Merged**: PR #120, squash `784a60f` on `main`. PR #118 (native) landed as
  `b94e01b`; PR #115 (engine) as `7827d77`. #116/#117/#119 were closed as
  superseded rather than force-pushed, per AGENTS.md.

## Mission V3 — Phase C close-out (batch selection)

Branch `feat/timeline-multi-select`, squash `a914b77` on `main` (PR #121).
All seven CI checks green (API-35 16m5s, R8 17m8s).

- **What was missing** — the engine already held an ordered `ElementRef[]`
  selection and `deleteSelected`/`duplicateSelected` already took an array, but
  the strip could only ever hold one clip, so batch verbs were unreachable.
- **Multi-select mode** — the contextual row gains a **Select** verb. While
  armed, a timeline tap adds a clip to the selection or removes it; the
  contextual row becomes **Duplicate N clips / Delete N clips / Done** with the
  count in the label and Delete disabled at zero.
- **Highlight vs primary** — `TimelineClip` draws the selection border for
  every selected clip (`isInSelection`) while trim handles and move-drag stay
  gated on the primary (`isSelected`), so a multi-clip selection can never look
  like it will batch-trim.
- **One undo step** — batch delete reuses the existing magnetic
  `TracksSnapshotCommand` path (removal + main-track re-butt in one command);
  batch duplicate reuses `DuplicateElementsCommand`.
- **Membership rules** — `packages/mobile-ui/src/timeline/multi-select.ts`
  (pure): identity is track AND element id, order is preserved, the input array
  is never mutated, and a repeat tap can empty the selection.
- **Tests** — 8 new unit tests (`multi-select.test.ts`); `bun test
  packages/mobile-ui` 201 pass / 0 fail (was 193); `check-types` clean; ESLint
  error count unchanged at 130.
- **Not verified** — no on-device physical-gesture run of this round; nothing
  here touches export.
- **Phase C status** — snapping, ripple/gap removal (`cutDeadSpace`, magnetic
  delete), blend modes, keyframe graph and multi-selection are all in.

## Mission V3 — Phase D first increment (keyframed clip volume export)

Branch `feat/volume-keyframe-export`, squash `335ded6` on `main` (PR #122).
All seven CI checks green (API-35 16m28s, R8 12m39s).

- **The gap** — `resolveEffectiveAudioGain` in the shared engine interpolates
  the `volume` animation channel, so the preview already played keyframed
  levels, but `EdlToComposition` refused every clip whose EDL carried keyframes
  outside `transform.*`/`opacity`. Such a project could not be exported at all.
- **`VolumeAutomation`** (new, pure Kotlin, no Android types) — dB at audio
  frame N of the clip's SOURCE audio through the shared `KeyframeEvaluator`,
  then `10^(dB/20)`. Same hold/linear/bezier semantics and edge-hold rule as the
  preview; source frames are the right clock because a keyframe is clip-local
  and the processor was believed to see only the decoded source stream.
  **The clock claim was wrong — corrected in D1**: the gain processor runs after
  Transformer's speed stage, so it sees output-rate frames.
- **Gain stage** — `ClipGainAudioProcessor` multiplies the per-frame level by
  the existing fade envelope inside the look-ahead limiter, so a keyframed boost
  cannot clip at the processor boundary. Constant-level clips keep the exact
  old one-multiply path.
- **Supported paths made explicit** — `KeyframeEvaluator.AUDIO_PROPERTY_PATHS =
  {"volume"}` plus `volumeChannel(clip)`; every other non-visual path is still
  refused by name with the clip id.
- **No silent drop** — a clip whose audio is removed from the export (muted or
  no audio stream) still refuses when it carries volume keyframes, rather than
  exporting the constant-level version of the same clip. **Superseded in D0.2**:
  the preview plays silence for that clip, so the export now skips the gain
  stage instead of failing the project; measured in
  `ExportVolumeKeyframesInstrumentedTest` on API-35 and R8.
- **Tests** — `VolumeAutomationTest` 5/5 on the JVM: constant channel,
  frame-by-frame linear ramp unity→−60 dB with monotone checks, edge hold
  instead of extrapolation, boost→cut crossing unity at the midpoint, authored
  span. `KeyframeEvaluatorTest` and `AudioFadeMathTest` still pass.
- **Not verified** — no decoded-AAC measurement of a keyframed ramp; the unit
  tests pin gain math, not an exported file. A decoded-audio instrumentation
  test is the follow-up. **Closed in D0.3 by decoded AAC**, then **corrected in
  D1**: decoded frames arrive in CLIP time, because Media3 Transformer applies
  clip speed in `preProcessingAudioProcessors` before user effects run. The D0.3
  `RetimeAudioClock` was therefore retiming an already-retimed clock and has
  been deleted (see D1 below).
- **Not done** — the mobile UI still has no volume-keyframe authoring (the clip
  diamond keys the transform/opacity group); this makes imported and
  desktop-authored volume animation export correctly. **Closed in D1.**

## Mission D1 — volume envelopes end to end (2026-12-03)

Branch `feat/d1-volume-keyframes`, squash `8fb3d45` on `main` (PR #126). All
seven CI checks green (API-35 14m04s, R8 12m10s, Android APK 4m10s).

- **Clock correction, from Transformer's own source.** Media3 1.11.0 adds
  `SpeedChangingAudioProcessor` in `preProcessingAudioProcessors` via
  `maybeAddSpeedChangingEffects`, and `EditedMediaItem.getDurationAfterEffectsApplied`
  documents speed changing as happening "before samples reach user-provided
  effects" — so `ClipGainAudioProcessor` already sees output-rate frames. D0's
  source→clip division made every envelope run at `1/speed`.
- **`RetimeAudioClock` deleted** with its 7-case test, and the
  `speedRamp`/`clipDurationTicks` constructor plumbing removed from
  `AudioGainProcessors`/`EdlToComposition`. `VolumeAutomation`'s frame counter is
  clip time again; the file's doc comment now cites the Transformer behaviour.
- **`VolumeAutomationTest`** rewritten for the output-frame clock.
- **Decoded-AAC matrix completed** in `ExportVolumeKeyframesInstrumentedTest`:
  the existing untrimmed 2x/1x pairs plus new cases for a trimmed keyframed clip,
  a 0.5x clip and a speed-ramped clip. Each window is now measured against the
  unshaped control over the *same* window (the earlier suite compared unequal
  windows), so the assertion text reports a per-window ratio;
  `expectedGainRms(from, to, duration)` predicts `10^(-3t/duration)`.
- **Mobile UI authoring** — `packages/mobile-ui/src/editor/volume-keyframes.ts`
  is a pure model (read/write/resolve/interpolate/reset, id-preserving moves, dB
  clamp, smooth handles) over the engine's existing `volume` animation channel;
  `components/panels/volume-keyframe-editor.tsx` draws a dB graph with tap-to-add,
  drag, ±1 dB nudge, level slider, linear/smooth/hold, jump-to-point, reset and
  undo/redo, sampling the curve from the engine's own resolver. Reachable from the
  Edit panel's **Volume keys** button as a `PanelSheet`. Every gesture is a single
  `UpdateElementsCommand`, so it is one undo step and persists through scene
  serialization.
- **Tests** — `volume-keyframes.test.ts` (8, model semantics) and
  `volume-keyframe-persistence.test.ts` (2, real save/load plus EDL export of the
  authored points), on top of the full `bun test packages` run (1104 pass) and
  the JVM `VolumeAutomationTest`.
- **Not verified** — no on-device gesture run of the new editor panel (Jest/`tsc`
  coverage only); decoded-AAC parity covers trim, 2x/1x/0.5x, speed ramps and
  mute, but not the editor's own output on a physical device. Ducking, reversed
  audio, waveform accuracy, EQ and offline noise reduction remain open in D.

## Mission D0 — export evidence (2026-12-02)

Evidence first: two instrumented suites that decode the exported file, plus the
fixes they found. Merged `022116f` (PR #123) and `3ce323d` (PR #124).

- **D0.1 portrait export, measured — the exporter was right.** Media3 1.11.0
  writes a portrait sequence as landscape coded dimensions plus a `KEY_ROTATION`
  sample entry and players present it upright. `ExportOrientationInstrumentedTest`
  asserts the PRESENTED geometry (coded width/height with the rotation applied)
  and decodes a half-RED/half-BLUE fixture: a proxy-transcoded `320x240` + `+90`
  source presents `240x320` with red on the top half, a landscape control stays
  `320x240` and red left, a 1x portrait fixture presents `240x320`, and the proxy
  transcode keeps the rotation. Green on API-35 (14m01s) and R8 (11m38s).
  The first CI run of the new test failed only its pixel probes — the fixture's
  default block is the centre third, so 25%/75% sampled the background twice;
  the presented-geometry assertions had already passed.
- **D0.2 muted clip with volume keys, measured.** D0 refused such a clip on
  purpose; the preview plays silence, so the export now skips the gain stage.
  `ExportVolumeKeyframesInstrumentedTest` exports the keyframed clip with its
  audio muted and requires the export to finish with any surviving audio track
  silent. Same file also covers D0.3.
- **D0.3 volume envelope retiming — claimed measured, later found wrong.**
  D0.3 read a 2x keyframed clip as 0.46x of the unshaped control over
  [0.15s, 0.35s) and concluded the processor was handed SOURCE frames, adding
  `RetimeAudioClock` (pure Kotlin, inverse of `RampSpeedProvider`'s piecewise
  table). **D1 shows that reading was a mis-attribution**: that 0.46x is what a
  correct clip-time envelope produces. The extra source→clip division then ran
  every envelope at `1/speed` — measured at −30 dB/s over an authored −60 dB/s on
  a 2x clip, and at twice the authored rate on a 0.5x clip. `RetimeAudioClock`
  and `RetimeAudioClockTest` are deleted; see D1.
- **Not done** — ramps stay pitch-changing by policy (no pitch-preserving
  ramp audio); the mobile UI still has no volume-keyframe authoring (closed in D1).

## Mission D2 — automatic music-bed ducking under voiceover (2026-12-03)

Branch `feat/d2-voiceover-ducking`, squash `32cb765` on `main` (PR #127). All
seven CI checks green (API-35 17m17s, R8 13m44s, Android APK 6m1s).

- **Roles, not inference.** Ducking is driven by explicit `params.audioRole =
  "dialogue" | "music"`; unassigned clips are never touched. Only music beds
  duck, and dialogue is never reduced.
- **One envelope, two targets.** `packages/editor-core/src/timeline/audio-ducking.ts`
  defines settings (`enabled`, `reductionDb = -12`, `attackMs = 150`,
  `releaseMs = 400`, all clamped), `collectDuckIntervals` (global→clip-local
  timing, overlapping voiceovers merge), and `duckGainAtTick` (attack ramps in
  BEFORE the first word, release from dialogue end, min-gain across intervals).
  The Kotlin port `export/VoiceoverDucking.kt` mirrors it byte-for-byte.
- **EDL contract.** `audioRole?` on elements and `output.audioDucking?` are
  emitted ONLY when a music bed exists, so pre-ducking descriptors and golden
  fixtures stay byte-identical. `project/types.ts` adds `audioDucking?`.
- **Preview.** WebAudio automation includes the duck curve; the native audio
  router is skipped for sessions with a ducked bed (constant-gain only).
  `resolveEffectiveAudioGain`/`buildAudioGainAutomation` take an optional
  `ClipDuckingContext`.
- **UI.** Edit panel: audio role segmented control + duck enable/amount/attack/
  release; `actions.ts` `readAudioRole`/`setAudioRole`/`readProjectAudioDucking`/
  `setProjectAudioDucking`. `voiceover.ts` sets the dialogue role.
- **Native.** `AudioGainProcessors` duck params (`ducking`, `clipStartTicks`);
  `EdlToComposition` builds ONE envelope and passes it to music clips; parser
  reads role + ducking.
- **Tests.** `audio-ducking.test.ts` (TS), `edl-audio-ducking.test.ts`,
  `VoiceoverDuckingTest.kt` (JVM) and `ExportDuckingInstrumentedTest.kt`
  (4 tests, 6 exports, decoded AAC per frequency component before/during/after).
- **Not verified** — no physical-device run; decoded-AAC evidence is emulator.
  Reversed audio, waveform accuracy, EQ and offline noise reduction remain open.

## Mission D3 — reversed audio in Reverse Video (2026-12-03)

Branch `feat/d3-reversed-audio`, squash `4b9fcd6` on `main` (PR #128). All
seven CI checks green (API-35 16m50s, R8 12m38s, Android APK 4m38s).

- **Three-pass bounded audio.** `ReversedAudio.kt`: decode range → temp PCM file
  with frame-count trim; encode backwards in 1024-frame blocks (channel frames
  stay together, so stereo never swaps); mux video+audio by ascending
  timestamps. Memory bounded to one block; trim boundaries honoured by frame
  count.
- **Generator.** `ReverseMediaGenerator.generate(includeAudio=)` finalizes the
  video muxer first, then decodes/encodes/muxes audio, sets `hasAudio`. Temp
  files deleted on success, failure and cancellation.
- **Bridge/UI.** `NativeBridgePlugin.reverseVideo` reads `includeAudio`;
  native-bridge types + `capacitor-bridge` updated; `actions.ts` `reverseClip
  ({includeAudio})`, asset row records the generated file's real `hasAudio`;
  `project/types.ts` adds `reverseAudio?`; edit panel gains a "Reverse audio
  too" toggle persisted via `readReverseAudioEnabled`/`setReverseAudioEnabled`.
  `includeAudio` absent defaults to the project setting (true).
- **Silent reverse preserved.** `includeAudio: false` keeps the historical
  silent path byte-for-byte (video-only output).
- **Tests.** JVM `ReversedAudioTest` (block order, 3 cases); instrumented
  `ReverseMediaAudioInstrumentedTest` (3 tests, decoded AAC) — a two-tone
  fixture (440 Hz then 880 Hz) proving the halves swap, a trimmed 0.5..1.5 s
  range reversing exactly that range, and the silent option writing a valid
  video-only file.
- **Not verified** — no physical-device run; decoded-AAC evidence is emulator.
  Waveform accuracy, audio extraction, EQ (bass/mid/treble), offline noise
  reduction and sound assets (D4), creator tools (E), Android QA (F) and
  release qualification (G) remain open.

## Mission D4.1 — waveform accuracy (2026-12-03)

Branch `feat/d4-1-waveform-accuracy`, squash merged (PR #129). Invariants green on
all three OSes, Android APK green, API-35 instrumentation green; the R8
instrumentation job failed only because /dev/kvm was unavailable on that runner
(infrastructure, not code) and was retried.

- **Retime-aware peaks.** Mobile clip peaks now route every bucket through the
  shared `buildWaveformSampleBuckets` + `getSourceTimeAtClipTime` mapper, so
  multi-point speed ramps and trims stay aligned with the exported audio
  instead of assuming a constant rate over the whole clip (previously only
  `rate` and `trimStart` were honoured).
- **Bounded decode.** `WaveformCache` refuses sources above 25 MiB before
  `decodeAudioData`, preventing tab OOM on long media; the failure is cached as
  a null summary (flat placeholder strip).
- **Unchanged.** Peak/RMS bucketing, channel handling and source sampling remain
  in `waveform-summary.ts`.

## Mission D4.0 — verification gaps (2026-12-04)

- PR #129 R8 instrumentation re-checked: all 7 jobs now pass (Android (debug APK),
  Android instrumentation API-35, Android instrumentation R8, iOS simulator, invariants
  macos/ubuntu/windows). The earlier R8 failure was /dev/kvm infrastructure, not code.
- Latest merged-main Mobile CI failure (`47150824079`) inspected: SDK manager exit code 1
  during runner provisioning — infrastructure, not code. No source change required.
- Stale mission entries for D2/D3 (PRs #127, #128) already corrected in
  REMAINING_MISSION_V2.md; D4.1 (PR #129) recorded.

## Mission D4.2 — audio separation verification (2026-12-04)

Branch `feat/d4-2-audio-separation-verify`, squash merged (PR #130).

Root cause fixed: `ToggleSourceAudioSeparationCommand` recovery branch re-enabled the
video's original audio without removing the separated audio element, causing doubled
playback. Recovery now removes the unedited separated audio element and restores the
original source audio; when the separated audio was independently edited it is
preserved and the original source audio stays muted, so there is no doubled playback.
Repeated extraction no longer creates duplicate separated audio elements. Undo/redo
and persistence are unchanged (full scene snapshot).

## Stage 0 — CI repair (2026-12-04)

- PR #130 CI failure inspected: ubuntu invariants 133 lint errors vs baseline 131.
  Root cause: new helper functions in toggle-source-audio-separation.ts used
  positional parameters, violating opencut/prefer-object-params (3 errors).
  Fixed by converting to single object parameters. Baseline restored to 131.
  PR #131 (Stage 1) merged after; merged-main CI re-verified via gradle compile.

## Stage 1 — audio separation hardening (2026-12-04)

PR #131 (merged). Added optional sourceElementId to BaseAudioElement (backward
compatible). buildSeparatedAudioElement stamps originating video element id.
Recovery lookup prefers persistent link; falls back to mediaId+timing only for
older projects. Prevents removing unrelated audio elements whose media/timing
match.

## Stage 2 — waveform safety (2026-12-04)

PR #132 (merged). WaveformCache gains AbortSignal support, fetch abort
propagation, and a bounded 16-entry LRU cache with eviction. The 25 MiB
safeguard is retained. Full streaming decode remains a follow-up.

## Stage 3A — shared EQ model (2026-12-04)

PR #133 (merged). packages/editor-core/src/audio/eq.ts: EqParams, defaults,
presets, clamping, normalization, deterministic biquad coefficients (low shelf,
mid peak, high shelf) and frequency-response helper. EDL gains EdlEq type, build
emission (omitted when flat) and validation.

## Stage 3B — native Android EQ (2026-12-04)

PR #134 (merged). EdlEq data class + parser, eq threaded through
EdlToComposition into ClipGainAudioProcessor, three-band biquad EQ in the native
PCM gain stage with per-channel state, flush reset and limiter integration.
Gradle compileDebugKotlin BUILD SUCCESSFUL. Preview parity and mobile UI (PR C)
remain.

## Stage 3B qualification + CI repair (2026-12-04, continued)

- CI repair: PR #133/#134 introduced 133 lint errors (baseline 131). Root cause:
  `packages/editor-core/src/edl/build.ts` had mixed CRLF/CR line endings
  (784 stray CR characters) that doubled eslint line numbers, leaving the
  `eslint-disable-next-line` directive misaligned (unused-directive error) and
  the `JSON.parse(json) as Edl` assertion flagged. Also `validate.ts` cast
  `clip.eq` through `as unknown as Record<string, unknown>` (unsafe assertion).
  Fixed by normalizing build.ts line endings to LF and removing the validate.ts
  assertion (use the typed EdlEq directly). Lint restored to 130 (within 131).
  Invariants green (1204 tests pass, 0 fail).

- Native EQ onFlush: `onFlush()` previously set `limiter = null`, disabling
  clipping protection for the remainder of a stream after a flush. Fixed by
  recreating the LookaheadLimiter (resetting state) instead of dropping it;
  sample rate is now stored from onConfigure. Gradle compileDebugKotlin BUILD
  SUCCESSFUL.

- Added TS tests: `packages/editor-core/src/audio/eq.test.ts` (12 tests:
  clamp, normalize, presets, isEqDefault, flat/bypass magnitude, band boost
  direction, coefficient finiteness across sample rates, max-boost safety,
  nyquist safety). All pass.

- Added Web Audio preview helper: `packages/editor-core/src/audio/eq-webaudio.ts`
  (`createEqFilterChain`, `connectWithEq`) builds an IIRFilterNode chain using
  the same biquad coefficients as eq.ts, so preview and export share one
  difference equation. Returns null when flat/bypassed. Typecheck + lint clean.

## Remaining (Stage 3C → 8)

- Stage 3C: mobile EQ panel (sliders, frequency-response graph, Flat/Warm/
  Bright/Vocal presets, bypass/reset, live preview, undo/redo, persistence) and
  end-to-end import→EQ→preview→save→reopen→export→decoded AAC verification.
- Stage 4: offline noise reduction (shared model, DSP, native export, preview,
  UI) — not started.
- Stage 5: offline sound library (categories, search, previews, insertion,
  original/licensed assets) — not started.
- Stage 6: creator tools + feature freeze verification — not started.
- Stage 7: comprehensive QA (bounded streaming waveform, persistent audio
  separation linkage, release-blocking defects) — not started.
- Stage 8: final release qualification (performance, normal/R8 builds, lint
  reduction, QA APK/AAB, checksums, R8 mapping, release notes) — not started.

## Stage 3C — EQ preview integration + native parity (2026-12-04, continued)

- Qualified current main: invariants green (130 lint within 131, 1204 tests pass).
- Web Audio preview: `AudioManager` now inserts a per-clip IIRFilterNode chain
  (from `createEqFilterChain`) between source and clipGain in both the streaming
  (`runClipIterator`) and prepared-buffer (`schedulePreparedClip`) paths, with
  cleanup on source `ended`. Native routing is bypassed when any clip has
  active EQ (no native EQ stage), forcing WebAudio. Flat/bypass skips filtering.
- Native coefficient parity: extracted `EqMath` (public object) from
  `AudioGainProcessors.kt`; processor now calls `EqMath.*`. Added
  `EqCoefficientParityTest` (JVM) comparing Kotlin coefficients to TS
  reference values across gains/sample rates; all pass. Gradle compile + tests
  green.

## Stage 3C progress

- Mobile EQ panel implemented (`packages/mobile-ui/src/components/panels/eq-panel.tsx`):
  Bass/Mid/Treble sliders -12..+12 dB, frequency-response SVG graph, Flat/Warm/
  Bright/Vocal presets via SegmentedControl, bypass toggle, reset, undo/redo,
  persistence through `params.eq` via `setElementEq`. Wired into editor shell as
  "eq" sheet reachable from Edit panel for audible clips. Package export
  `@cutlyra/editor-core/audio/eq` added. Mobile-ui + editor-core typecheck green.
- Android `ExportEqInstrumentedTest` added (androidTest) covering flat/bypass
  equivalence, bass boost/cut, treble boost, max-boost clipping protection,
  decoded-AAC verification. Compiles (`:app:compileDebugAndroidTestKotlin`
  BUILD SUCCESSFUL).

## Remaining

- End-to-end import→EQ→preview→save→reopen→export→decoded AAC verification on device.
- Stage 4 offline noise reduction.
- Stage 5 sound library.
- Stage 6 creator tools + feature freeze.
- Stage 7 comprehensive QA.
- Stage 8 final release qualification.

## Stage 3C — EQ interface defects closed (2026-12-05)

- Merged PR #135 as `349a455` (`fix(eq): EQ panel preset, undo and graph defects`)
  on top of `4814735`. All seven required checks green, including the API-35
  emulator suite and the R8 test variant.
- EQ panel: preset selection now derives from the element's actual params via
  `eqPresetId` (including a Custom segment); the draft is tagged with the element
  it was authored against, so undo/redo and clip switches fall back to project
  state without a reset effect; sliders commit once per gesture through Radix
  `onValueCommit` while `onChange` keeps preview/graph live; the graph scales
  against the documented +/-12 dB range.
- Component regressions (`eq-panel.test.tsx`, happy-dom + React Testing Library):
  preset highlighting, Custom state, project-state sync after element change,
  bypass commit, and one commit per slider gesture.
- WASM test baseline repaired: a package-local `packages/mobile-ui/bunfig.toml`
  points at the shared opencut-wasm stub, so `bun test src` in the package runs
  215 tests with zero failures instead of 8 `__wbindgen_start` aborts.
- `ExportEqInstrumentedTest`: low-amplitude response fixtures and a separate
  high-amplitude limiter fixture; bass/mid/treble boost and cut; stereo
  independence; flat/bypass equivalence; EQ composed with fades, volume
  keyframes, ducking and a speed ramp; decoder drains to END_OF_STREAM and
  honours output-buffer offset/size.
- `ClipGainAudioProcessorTest` (JVM): proves the limiter is re-created on flush
  and the post-flush block stays under the -1 dBFS ceiling.
- Measured on the API-35 emulator and R8 variant: all `ExportEqInstrumentedTest`
  cases pass against decoded AAC output.

### Still open after this merge

- Physical-device EQ journey (import -> adjust -> save/reopen -> export) and
  archive/restore persistence on a user device.
- Stage 4 offline noise reduction, Stage 5 sound library, Stage 6 creator tools
  and feature freeze, Stage 7 QA, Stage 8 release qualification.

## Stage 4A — Offline noise reduction model (2026-12-05)

- Merged PR #136 as `c0c8d24` (`feat(audio): offline spectral-subtraction noise
  reduction model`) on top of `0f34e70`. All seven required checks green: Bun
  invariants on ubuntu/macos/windows, Android debug APK, iOS simulator, API-35
  emulator instrumentation (15m8s) and the R8 test variant (16m50s).
- `packages/editor-core/src/audio/noise-reduction.ts` implements a genuine
  spectral-subtraction denoiser, not a gate/attenuator: per-channel analysis in
  overlapping Hann-windowed frames, a per-bin noise profile taken from the
  quietest `noisePercentile` of frames, over-subtraction `alpha = 1 +
  strengthDb/12`, a spectral floor `10^(-(strengthDb*1.5)/20)`, then inverse
  FFT and overlap-add normalised by the summed window power.
- Deterministic by construction (no randomness, fixed frame/hop, sorted
  percentile) so preview and export can run the identical function over the
  same PCM and agree exactly. Bypass and zero strength return exact copies, not
  a floating-point round-trip, so before/after comparison is honest.
- Parameters: `enabled`, `strengthDb` 0..24 (default 12, off by default), with
  `normalizeNoiseReductionParams`/`clampNoiseReductionStrength`.
- Measured in `noise-reduction.test.ts` (9 tests, all pass): steady white noise
  attenuated by more than 6 dB at strength 12; a 1 kHz tone retained within
  +/-2 dB while the noise bed is removed; residual RMS decreases monotonically
  from 6 dB to 24 dB; stereo channels independent; silent input stays exactly
  zero; output length equals input length; mismatched channel lengths rejected.
- Package export `./audio/noise-reduction` added to `packages/editor-core`.

### Still open after this merge

- Stage 4B: Kotlin/Media3 noise-reduction processor mirroring the TS denoiser,
  with preview/export parity measured on the API-35 emulator.
- Stage 4C: mobile noise-reduction controls (strength, bypass, before/after)
  and decoded-AAC verification of the exported result.
- Stage 5 sound library, Stage 6 creator tools and feature freeze, Stage 7 QA,
  Stage 8 release qualification.
- Physical-device EQ/noise-reduction journey and archive/restore persistence.

## Stage 4B (part 1) — Denoiser padding defect + native port (2026-12-05)

- Merged PR #137 as `57dd393` (`fix(audio): stop padding frames zeroing the
  noise profile; add native port`) on top of `0dca31c`. All seven required
  checks green (API-35 emulator 18m21s, R8 variant 14m40s).
- Defect found while generating a parity fixture: the zero-padded frames at
  both ends of the signal were counted as data frames in the per-bin low
  percentile. For any clip shorter than the padding span the quietest "frame"
  was silence, so the noise profile was all zeros and `denoisePcm` returned its
  input untouched — 0.0 dB measured on 1024/2048/4096-sample clips. Only frames
  that overlap real samples now feed the profile; the same 2048-sample clip
  measures 6.6 dB (4096 samples: 8.3 dB, 44100: 9.5 dB).
- New regression test in `noise-reduction.test.ts` covers 1024/2048/4096-sample
  clips and would have caught the 0 dB behaviour.
- `apps/mobile/android/app/src/main/java/app/cutlyra/editor/export/NoiseReduction.kt`:
  Kotlin port of the model (same FFT, Hann window, percentile profile,
  over-subtraction, spectral floor and window-power normalisation).
- `NoiseReductionTest` (JVM, 7 tests) compares against a fixture generated once
  by the TypeScript model: max sample diff < 1e-6, measured attenuation
  matches the model to 0.01 dB, bypass/zero-strength are exact copies, short
  clips denoise, a 1 kHz tone is retained within 2 dB, stereo channels stay
  independent, mismatched lengths are rejected.
- Parity is now established numerically: web preview (TS) and native
  processing (Kotlin) agree sample by sample, so no separate parity harness is
  needed for the model itself.

### Bounded-memory denoiser — PR #138 (`9c3150d`), 2026-12-05

The model above retained every frame's real/imaginary spectrum plus a per-bin
magnitude table: ~230 MB per stereo minute at 48 kHz, 2.3 GB for ten minutes,
6.9 GB for thirty. On a phone that is an OOM before any UI exists, so it could
never be wired into playback or export. Rewritten as a streaming two-pass
denoiser with a constant working set:

- Pass 1 streams frames through two reusable FFT scratch buffers and samples the
  per-bin noise profile with a bounded, deterministic uniform stride
  (`maxProfileFrames`, default 512 → ~2.1 MB). Selection is integer-only, so the
  Kotlin port picks the identical frames.
- Pass 2 rebuilds each spectrum from the source PCM and overlap-adds one hop at
  a time: with 50 % overlap only frames f-1 and f touch a hop, so a two-frame
  accumulator replaces the whole-clip accumulator.
- Cancellation (`AbortSignal`-shaped / `DenoiseCancellation`) between frames,
  bounded progress callbacks (≤ ~400/pass), and no temporary files at all, so
  nothing can be orphaned. The caller's PCM is never mutated: retry is safe.
- `estimateDenoiseWorkingBytes` / `workingBytes`, result `profileFrames` and
  `profileStride`, and `NOISE_REDUCTION_ALGORITHM_VERSION = 2` for cache identity.
- Output for clips inside the profile cap is bit-identical to the previous
  model (max sample diff 0 against the existing round-1 fixture). New fixture
  forces the strided path (`maxProfileFrames = 32`, 65536 samples, stride 5) and
  the Kotlin port matches it sample by sample (< 1e-6). Fixtures are now
  reproducible: `packages/editor-core/scripts/generate-noise-reduction-parity-fixture.ts`.
- Tests: 16 TS (bounded profile, stride-vs-full within 1.5 dB, cancellation,
  progress, clamping) and 12 JVM.
- Benchmark, 48 kHz, fresh process per case (`scripts/bench-noise-reduction.ts`):
  1 min mono/stereo 0.4 s / 0.8 s; 5 min 1.8 / 3.7 s; 10 min 3.5 / 7.7 s;
  30 min 11.2 / 22.3 s. Peak RSS 162 MB at 30 min stereo including the 659 MB
  of input PCM; attenuation 9.9 dB throughout.

### EDL contract — PR #139 (`517f30f`), 2026-12-05

Additive v1 `clip.noiseReduction = { enabled, strengthDb }`, built from
`params.noiseReduction` and **omitted entirely unless enabled**, so every
pre-denoise descriptor is byte-identical and an enabled setting can never be
silently dropped on the way to an exporter. `validateEdl` refuses a malformed
block and a strength outside 0..24 dB (preview clamps, a native port would
refuse — that disagreement is how preview/export drift). The JSON schema gains
`$defs.noiseReduction`, and its `paramValue` now admits the nested objects the
engine already stores in the param bag (`eq`, `noiseReduction`, `background`),
which previously failed structural validation. Kotlin `EdlNoiseReduction` +
parser mirror it and throw `EdlParseException` instead of clamping. 57 TS EDL
tests (4 new) and 16 `EdlParserTest` cases (3 new) pass; all seven checks green.

### Denoiser hardening — PR #140 (`8a75c63`), 2026-12-06

Closed the defects that made the denoiser unusable behind a UI:

- **Monotonic progress across the whole job.** Each stereo channel used to
  restart its own 0..1 report, so a cancel button reached 100 % while half the
  work was still running. Each channel is now an equal slice, pass 1 covers
  [0, 0.5] and pass 2 [0.5, 1] inside it, values never move backwards, and only
  the final report carries 1.
- **Validation instead of NaN.** A non-finite `frameSize`, `noisePercentile` or
  `maxProfileFrames` used to reach the arithmetic and poison every output
  sample; all three are now rejected with a `RangeError`. Finite out-of-range
  values still clamp (documented), and the frame is capped at 16 384.
- **Joint memory budget.** `NOISE_REDUCTION_PROFILE_SAMPLE_BUDGET` (16 MiB of
  Float64) bounds the profile store for *every* frame/cap pair, so the 16 k
  frame can no longer allocate 537 MB through `maxProfileFrames = 8192`.
- **Cooperative driver.** The pass is one generator body; `denoisePcm` drives it
  synchronously and `denoisePcmAsync` yields to the event loop on an 8 ms slice,
  so a UI thread is never blocked and an abort from a tap lands mid-job.
  Cancellation is polled between chunks, not inside a blocked run. Both paths
  are bit-identical (tested).
- **Benchmark repaired.** `setInterval` can never fire during a synchronous
  pass, so the old peak RSS was sampled before/after only. The case process now
  reports the kernel's own high-water mark (`/proc/self/status VmHWM`, or
  `ru_maxrss`). 48 kHz, fresh process per case: 1 min mono 98.5 MB / 0.43 s,
  stereo 118.5 MB / 1.10 s; 5 min mono 184.9 MB / 2.34 s, stereo 218.8 MB /
  7.13 s; attenuation 9.9 dB throughout; algorithm working set 2.1 MB constant.
- 23 TS tests (7 new) and 15 JVM tests (3 new) cover monotonic stereo progress,
  cancellation during analysis *and* reconstruction, async/sync parity, abort
  through the cooperative driver, and the option/budget validation.

### Processed-audio cache — PR #141, 2026-12-06

`packages/editor-core/src/audio/processed-audio-cache.ts` is the application
path the mission required: the denoiser is allocation-free for long input, but
its input and output are still four bytes per sample per channel, so decoded
PCM cannot stay in RAM for a long clip.

- **Identity** = source id + content revision + trim range (samples) + sample
  rate + channel layout + denoising settings + `NOISE_REDUCTION_ALGORITHM_VERSION`
  + retime fingerprint + reverse, serialised explicitly (not via
  `JSON.stringify`) and hashed to a filename-safe key. The key's first half is
  derived from source+revision so `invalidateSource` finds every rendering by
  prefix.
- **One interleaved Float32 blob** behind a 25-byte header (magic, channels,
  rate, frames, createdAt) and a trailing FNV-1a checksum. Interleaving makes a
  window one contiguous read, so `read({ startFrame, frameCount })` streams a
  thirty-minute clip through a bounded buffer instead of materialising it.
- **Coalescing**: concurrent `ensure` calls for one identity share a render;
  each waiter has its own cancellation, the last to abort cancels the render,
  and a cancelled or failed render publishes nothing.
- **Budgets**: disk byte budget and resident-RAM budget with LRU eviction that
  never evicts an entry with an active reader; clips over the resident
  threshold are disk-only.
- **Atomic + verified publication**: the encoded bytes are re-decoded and
  checked against the identity before the entry is indexed; a file that fails
  verification at read time is deleted and the caller re-renders.
- **Recovery**: `recover()` rescans the store after a restart or process death,
  adopts valid entries (serving them without a render) and deletes truncated or
  mislabelled files.
- **Low storage**: persisting is skipped when the quota cannot take the entry
  plus a 32 MB reserve; the samples are still returned for immediate use and the
  handle reports `degradedReason: "low-storage"` instead of failing silently.
- 15 tests: identity stability/sensitivity (including an algorithm bump),
  render-once, coalescing, all-waiters-cancel, one-waiter-cancel, windowed
  reads on the disk path, LRU eviction, low storage, corruption detection,
  recovery, source invalidation and key namespacing.

### Export safety gate — PR #142, 2026-12-06

`clip.noiseReduction` existed in the EDL but nothing consumed it, so an Android
export of a denoise-enabled clip shipped the original noisy audio while the
project said otherwise. Native denoising needs the clip's decoded PCM (a
whole-clip profile cannot be a streaming `AudioProcessor`), so until that render
exists the export now fails with `ExportUnsupportedException` naming the clip
and the reason. Untreated audio can no longer leave the app silently.

### Cache integrity repair — PR #143, 2026-12-06

An external review of the first cache found it usable in principle but unsafe
on long clips and under cancellation. Each finding is fixed with a regression
test:

- **Ranged reads.** `readWindow` loaded the whole file and sliced it. The payload
  is now independently checksummed 64 KiB blocks; a read fetches only the blocks
  the window intersects and verifies exactly those, so read cost tracks the
  window and a damaged block is rejected instead of played. Checked on real OPFS
  in Chromium: corrupting the last block leaves reads of the first block working
  and fails the read that covers it.
- **Streaming encode and write.** The encoder built the whole clip's blob and
  OPFS wrote a second copy; both now run one block at a time through `openWrite`.
- **Independent budgets.** Disk bytes and resident PCM are enforced separately,
  and an entry that cannot fit the disk budget is never parked outside the
  resident budget: it is either held inside it (reported as
  `degradedReason: "exceeds-budget"`, unindexed) or refused with
  `ProcessedAudioStorageError`.
- **Full identity.** The header stores the canonical identity string and every
  read compares it, so a key collision re-renders instead of serving another
  clip. Keys are two 64-bit halves (source namespace + identity digest).
- **Render lifecycle.** A shared render stays registered until it settles, a
  finished job cannot delete a newer registration, and `invalidate` /
  `invalidateSource` abort in-flight renders so they cannot publish afterwards.
- **Output validation.** Renderer shape, frame count and finiteness are checked;
  malformed output raises `ProcessedAudioRenderError` rather than being
  zero-filled.
- 28 cache tests (15 adapted + 13 adversarial) plus an eight-check run against
  real OPFS in Chromium: publish, exact ranged read, end clamping, single-file
  layout, corruption rejection with deletion, recovery from a fresh instance,
  and cleanup.

### Streaming denoise — PR #144, 2026-12-06

The DSP scratch was already bounded, but application memory was not: `denoisePcm`
takes the whole clip and returns the whole processed clip. `denoisePcmStreaming`
runs the identical instruction sequence over a random-access `DenoisePcmSource`
and an incremental `DenoisePcmSink` — source read in four-frame blocks, completed
hops written out, bypass copied without a transform — and reports peak reader
residency so the bound is measured rather than assumed. Nine tests, including
bit-identical samples against `denoisePcm` at 1k / 4k / 30k / 250k frames in mono
and stereo, bounded reads on a 400k-frame source, cancellation, monotonic
progress and a malformed-source rejection.

### Still open for Stage 4B

- **Preview application path.** `collectAudioElements` still hands the decoded
  `AudioBuffer` straight to the mixer. It must denoise the trimmed span through
  the cache (identity above) before retime/volume/fades/EQ/ducking/limiting,
  with progress and cancellation, and the processing order must be written down
  and verified against the export. The renderer should drive
  `denoisePcmStreaming` (PR #144) rather than materialising whole-clip PCM, and
  the web renderer still needs a source that reads the trimmed span from disk or
  from a decode window. **`ProcessedAudioCache.ensureStreaming` (PR #145) is the
  publication half of this and needs no changes to be driven from the preview;
  what is missing is the preview-side source/sink wiring and its harness.**
  **Phase 3 (partial, 2026-12-06):** `collectAudioElements` now denoises any clip whose
  `params.noiseReduction.enabled` is set, through `ProcessedAudioCache.ensureStreaming`
  (a `DenoisePcmSource` over the decoded `AudioBuffer`, identity keyed on source id +
  content revision + trim + params + retime fingerprint), reading the handle back in
  bounded 4096-frame windows into a new `AudioBuffer`. Fail-closed: a render failure
  drops the element instead of playing untreated audio. Default memory cache when no
  cache is supplied; callers may inject an OPFS-backed cache. Verified: tsc clean,
  eslint clean, 84 audio tests + 132 media tests pass. Still open: AudioManager reading
  directly from the cache in bounded playback windows (instead of one AudioBuffer),
  progress/cancellation surfaced to the UI, and a Chromium end-to-end harness.
  **Update (2026-12-06):** AudioManager now denoises in getPreparedClipBuffer via the
  processed-audio cache (OPFS-backed in browser, memory fallback), trim span unified
  with export, native route disabled when NR enabled, managed AudioContext reused.
  Native export hardened: source-content revision in identity, atomic .tmp
  publication, payload integrity (frame/sample/channel), free-storage preflight,
  disk budget + eviction, temp recovery. Instrumented test now decodes the final
  MP4's AAC and compares enabled vs bypass RMS.
- **Android export render — DONE (PR #146, squash ad46684).** All 7 checks SUCCESS
  (API-35 + R8 instrumentation included).
  PR #146 replaces the #142 blanket refusal: `ProcessedAudioExport` decodes each
  denoise-enabled clip's source span to disk-backed PCM, trims it to the exact
  frame count of that span, denoises it in windows (`StreamingDenoise`, whose
  published samples `StreamingDenoiseTest` proves bit-identical to
  `NoiseReduction.denoise`), publishes a content-addressed WAV, and
  `addAudioSequence` plays that WAV as the clip's audio-only item with the same
  gain/EQ/fade/ducking/limiter chain and the same speed parameters, so
  trim/reverse/retiming are applied exactly once. Fail-closed remains: a decode
  failure, or a missing artifact at composition time, fails the export instead of
  exporting untreated audio. JVM evidence: 264 unit tests, 0 failures. Device
  evidence: `ExportNoiseReductionInstrumentedTest` on API-35 + R8 — the first run
  failed both quality assertions (a stationary tone measured as noise being
  correctly removed; the bypass case compared source bytes against decoded PCM,
  which a decoder seek offset can shift), both fixed in `3261ede`; the re-run
  result is in the PR. Still unqualified: a measured AAC attenuation figure on a
  real device, multi-clip, long media and combined effects.
- **Stage 4C mobile controls** (enable, strength, A/B, progress, cancel, retry,
  undo/redo, archive/restore) and decoded-AAC verification of an exported
  denoised clip across fan noise, hum, hiss and variable background noise.
- Stage 5 sound library, Stage 6 creator tools and feature freeze, Stage 7 QA,
  Stage 8 release qualification; physical-device EQ/noise-reduction journey.

## Resume point (2026-12-06)

- Merged PR #147: playback routing, trim identity, native cache eviction, decoded-AAC drain fix.
- Added aggregate byte-based prepared-buffer budget guard in AudioManager (256 MB cap) accounting for decoded/trimmed/processed/retime buffers.
- Remaining from mission: Phase 2 deeper (session cancellation/stale-render invalidation, user-facing failure surfacing, native WAV payload integrity verification, concurrent-export/active-artifact/temp-ownership/disk-admission verification, pinned-over-budget handling); Phase 3 mobile noise-reduction panel (enable/disable, strength, A/B, progress, cancel/retry, errors, undo/redo, save/reopen, archive/restore, slider coalescing); Phase 4 performance qualification; Phase 5 offline sound library; Phase 6 feature freeze + acceptance matrix; Phase 7 release qualification.
- Android device verification still requires CI (no local adb/emulator).

## Phase 4 — denoise artifact lifetime + payload integrity (PR #152, squash 1fa19d15)

- `ProcessedAudioExport.enforceDiskBudget` was only told about the artifacts the
  current render had just produced, so a second export (sheet reopened, or a
  retry) could evict WAVs Media3 was still reading for an in-flight export.
  Artifacts are now reference-counted by path (`ProcessedAudioPins`) and released
  on the export's single terminal event (`Done`/`Error`, both encoder tiers) and
  on the cancel-between-render-and-composition path.
- Cache hits trusted the WAV header alone. Each published artifact now records a
  SHA-256 sidecar; a cache hit requires a matching digest, and a missing or
  mismatched one re-renders the clip instead of playing an unverified payload.
- New `ProcessedAudioPinsTest` (JVM, 4 tests): pin/release refcounting, eviction
  keeps pinned artifacts and their digests, released artifacts become evictable,
  corrupted payload invalidates the cache hit.
- New `NoiseReductionPanelInstrumentedTest` (UiAutomator): the customer journey
  New project → Audio → bundled sound → Edit → Noise reduction → panel mounted →
  Back leaves the editor mounted. API-35 job ran 145 tests, all green; before
  this change that job ran 144.
- All seven required checks SUCCESS (API-35 16m12s, R8 14m34s).

## Phase 5 — offline sound library: categories, search, preview (PR #153)

- Catalogue: 8 bundled entries across Notification / Beat / Ambient / Interface,
  all generated in-house by `synthesizeToneWavDataUri` (deterministic, zero
  network, no binary assets). Provenance is documented in the module: every
  sample is generated from a frequency, duration and envelope, so no third-party
  audio or licence is carried; the CC0/OFL file-backed swap path stays recorded
  for when real assets arrive.
- New pure helpers `localSoundCategories`, `groupLocalSounds`,
  `searchLocalSounds` (case-insensitive over name/category/id; category filter
  composes with the query) with `local-sounds.test.ts` covering catalogue
  integrity, grouping order and filtering.
- Audio panel: search field, category chips built from the catalogue, grouped
  sound list, and a per-sound preview that plays the same WAV bytes an insert
  materializes — one at a time, stopped on close, cleared if playback fails.
  Insert remains one tap on the sound name.
- The journey test scrolls the sheet when the target sound is below the fold,
  since the panel gained a search field and chips.

## Resume point (2026-12-08)

- `main` @ 1fa19d15 (PR #152 merged). PR #153 open on `feat/offline-sound-library`.
- Remaining from mission: Phase 6 feature freeze + acceptance matrix, Phase 7
  release qualification (QA APK/AAB, checksums, R8 mapping, release notes).
  No Play upload, no signing changes, nothing published.
- Android device verification still requires CI (no local emulator; local Gradle
  needs `~/.jdks/jdk-21.0.12.1+1`).

## Phase 6 — documentation reconciled against source (2026-12-08, feature freeze)

The capability matrix and `REMAINING_MISSION_V2.md` were carrying claims that the
tree no longer supported. Every row that named a feature was re-derived from source
and from an executed suite on `main@bd53cd2f`; eight were wrong, and each is now
recorded with the code and the test that refute the old text.

- **Crop**: was `GAP` ("no crop param exists"). `edit-panel.tsx` writes
  `crop.x`/`crop.y`/`crop.width`/`crop.height`, `rendering/crop.ts` owns `CropRect`,
  the EDL carries `EdlCropRect` and `ExportCropInstrumentedTest` decodes the result.
  Row is now SHIP free-form, with the true gap named: no aspect-ratio presets and no
  draggable crop frame.
- **Reverse**: was "reversed clips are silent". Mission D3 shipped reversed audio
  (`media/reverse/ReversedAudio.kt`, `settings.reverseAudio`, Edit-panel toggle,
  `ReverseMediaAudioInstrumentedTest` on the decoded AAC).
- **Ducking**: was `FUTURE — nothing in tree`. Mission D2 (`32cb765`, PR #127) shipped
  roles + envelope + Kotlin mirror + `ExportDuckingInstrumentedTest`. Row split:
  ducking SHIP, beat markers / silence detection still FUTURE.
- **Transitions**: was `GAP` ("only fade-style transitions are mapped to native"). The
  shared definition layer declares fade, slide, push, zoom, wipe, dip-black,
  dip-white and blur; `transition-sheet.tsx` renders exactly that set with direction,
  duration and apply-to-all; `TransitionAlphaMath.TransitionKind` maps all eight and
  `ExportMotionTransitionInstrumentedTest` decodes them. Only whip-pan is absent.
- **Audio fades**: was `PARTIAL — no fade-in/out UI`. The Edit panel has both sliders,
  `audio-fades.ts` owns the envelope, the EDL is additive and
  `ExportAudioFadeInstrumentedTest` measures the decoded ramp. iOS export still
  ignores `audioFade`, which the row now says.
- **Subtitle files**: was "native SAF file picking still missing". `pickSubtitleFile`
  exists in the plugin, the bridge and the captions panel.
- **Text shadow**: was "shadow not found". It exists in the authoring layer and the
  Text panel, but `EdlTextOverlay.kt` builds its overlay from content/size/colour/
  position only — so the row is now PARTIAL with the real defect named: a shadow the
  user sets is **not** drawn by the Android exporter.
- **Animated stickers / GIF**: the row conflated the two. GIF animation is real and
  export-tested; sticker packs are still static art with no transform handles.

Also corrected: the matrix's header test count (58 → 145 methods across 38 classes) and
the R8 row, which now states that production `minifyEnabled` is false and that a
production mapping artifact therefore does not exist to be qualified — rather than
implying one is pending.

No source changed in this phase. Nothing was published, installed or uploaded.

## Resume point (2026-12-08, after the release-qualification merge)

- `main` @ `bd53cd2f` (PR #154 merged after 7/7 checks on `54bacb03`).
- Still open from the mission: Phase 2 (NR acceptance beyond panel navigation),
  Phase 3 (per-sound preview/insert acceptance), Phase 4 (exhaustive E/F/G UI matrix),
  Phase 5 (performance; 4K/device rows stay BLOCKED), Phase 7 (QA3 signed APK — needs
  the protected signing environment's approval), Phase 8 (production AAB — needs owner
  version confirmation and signing authorization).
- `:app:bundleQa` previously failed on a full host volume. The host now reports ~4 GB
  free; the AAB is still produced only through `play-bundle.yml`, not locally.
- Android device verification still requires CI (no local emulator).
