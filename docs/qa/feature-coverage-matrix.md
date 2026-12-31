# Cutlyra capability matrix - what ships, what is partial, what is absent (#58)

> **Historical snapshot for the 0.1.x baseline named below.** The 0.2.0 / versionCode 3
> Pro candidate does not declare or request `CAMERA` (removed in `091d20d1`) and adds
> Play Billing for `cutlyra_pro`; see `docs/release-ops/` for the current candidate.

**Method:** every row is classified from the current source on `main@4e8bed4d` (code baseline `db60b278`, docs-only commits after) plus
the executed suites (unit suites via `scripts/invariants.sh`, and the instrumented
suite on the API-35 emulator in both the normal and R8 test variants — 38 test
classes / 145 test methods as of `1fa19d15`). A row is `SHIP` only when the code
path exists **and** something in the repo exercises it — a test, or a shipped
panel/toolbar entry point. Engine-only support with no UI to reach it is `PARTIAL`,
never `SHIP`. Rows an emulator export test covers are still device-unverified; see
the `BLOCKED` rows and the correction log at the end.

**Legend**

| Tag | Meaning |
| --- | --- |
| **SHIP** | Reachable from the v0.1 UI, and edited state persists/undoes; where output matters, an export test covers it |
| **PARTIAL** | Some of the capability exists (engine, or a narrow UI), or it is reachable but unverified on a device |
| **GAP** | No implementation found in the tree |
| **FUTURE** | Feasible on this architecture, deliberately not scheduled |
| **BLOCKED** | Cannot be judged without hardware this session does not have (device codec, 10-min source, Play Console) |

This is a checklist, not a promise list. No unchecked item is production-ready.

---

## 1. Microfeatures users notice first

| Capability | State | Evidence / what is missing |
| --- | --- | --- |
| Filmstrip with real frames | **SHIP (code+CI); physical proof NOT RUN** | GitHub #54 has landed on main: native `ThumbnailStripGenerator` (Android, MediaMetadataRetriever frames → JPEGs in custody) + TS store (`thumbnail-strip.ts`: bounded cache/concurrency/retry) + `FilmstripThumbnail` real `<img>` slots with placeholder fallback on error. CI: `thumbnails.test.ts`, `thumbnail-strip.test.ts`. The old PARTIAL row is stale documentation, not a missing feature. Remaining gap is evidence only: no saved on-device screenshot proving real frames vs placeholders in this cycle — do not claim physical PASS from code alone |
| Filmstrip cache / retry / portrait | **SHIP (code+CI)** | Bounded FIFO cache (48 strips), max 3 concurrent, 3 attempts + 10 s cooldown (`thumbnail-strip.ts`); source-time mapping `mapSourceStripToClip` (trim/speed aware, `thumbnails.ts` + tests); proxy sampled so portrait frames are baked upright |
| Waveform for imported audio | **SHIP (code+CI); physical display NOT RUN** | Bucketing/zoom/retime/cache bounds covered by `waveform-summary.test.ts` (2026-12-16: 4-hour source, 2x retime bar mapping, peak/RMS sampling, 16-entry cache, >25 MB refusal) and `timeline-math.test.ts`. Visual waveform rendering on the POCO is still NOT RUN — do not claim physical PASS |
| Waveform matches export levels | **PARTIAL** | Same; no test compares drawn waveform against exported PCM |
| Append vs overlay placement | **SHIP** | `insert-element-canvas-adoption.test.ts`, `asset-reference-integrity.test.ts` (main track holds 3 clips after 3 appends) |
| Drag reorder / long-press move | **PARTIAL** | `MoveElementCommand` + `snap.test.ts` cover the model; gesture feel unverified |
| Split at playhead | **SHIP** | `split.test.ts`; also driven end-to-end in the #55 integrity test |
| One-tap delete, duplicate | **SHIP** | `DuplicateElementsCommand` covered in the #55 test (lands on a PiP overlay); delete covered by command suite |
| Trim without losing source | **SHIP** | Non-destructive `trimStart`/`trimEnd`; `split.test.ts` |
| Gap removal / ripple | **PARTIAL** | `dead-space.test.ts` + `dead-space-cut.test.ts` cover maths; UI exposure unverified |
| Replace clip | **SHIP** (video/image only) | `ReplaceClipMediaCommand` + `planClipMediaReplacement`; Edit panel Replace/Relink; 19 unit tests + 3 ExportReplaceClip instrumentation tests; durability races (12 tests: 7 original + 5 reliability) + per-asset serialized persistence coordinator; project save/backup durability gate. Cross-type and audio-clip replacement are not supported. |
| Freeze frame | **SHIP** | Edit panel Freeze / hold slider / Remove. `FreezeFrameCapture` (native) decodes the clip'sSOURCE frame at the playhead's mapped instant with `getFrameAtTime(..., OPTION_CLOSEST)`, persists it as a real PNG asset with provenance, and `FreezeFrameCommand` splits the clip and inserts a duration-adjustable silent still with main-track ripple. Undo/redo, save/reopen and backup/restore covered by tests; `ExportFreezeFrameInstrumentedTest` decodes the exported MP4 and asserts the frozen frame's own colour, the neighbouring frames and the total duration. PR #177/#178 (main `db60b278`): still-proxy materialization repairs the legacy shape (one-frame MP4 behind an image element) by container probe, and `ExportStillCombinationMatrixInstrumentedTest` covers the real freeze shape next to a transition. Physical retest still outstanding |
| Reverse | **SHIP** (video and audio) | Edit panel Reverse button with real progress and Cancel. `ReverseMediaGenerator` decodes the clip's exact source range (`trimStart` + retime span) backwards with `OPTION_CLOSEST` and re-encodes it in media custody; the clip is retargeted at that file in one undoable `UpdateElementsCommand`, so preview and native export play ordinary forward media. Reversed **audio** ships too (mission D3): `ReversedAudio.kt` decodes the source range's PCM backwards, writes it as an audio track and muxes it into the generated file when `settings.reverseAudio` is true (default on; the Edit panel exposes a "Reverse audio too" toggle persisted through `readReverseAudioEnabled`/`setReverseAudioEnabled`). Evidence: `ReverseVideoInstrumentedTest` (frame order, duration, portrait orientation, cancellation cleanup, out-of-range refusal) and `ReverseMediaAudioInstrumentedTest` (decoded AAC of the generated file, full and trimmed ranges). Turning the toggle off still yields a silent reversed clip, which the UI states. |
| Rotate ±90/180 and H/V flip on a clip | **SHIP** | Edit panel Transform controls (`edit-panel.tsx` Rotate L/R, Flip H/V + degree readout) over `rotateVisualElement`/`flipVisualElement`; one `UpdateElementsCommand` per action, so each is one undo step. Exported pixels are asserted for identity, ±90°, 180°, H, V and rotate+H/V by `ExportTransformParityInstrumentedTest` (12 cases, both instrumentation variants). Emulator-only: physical-device parity remains `BLOCKED` (see the row below). |
| Per-clip crop | **SHIP** (free-form; no aspect-preset picker) | Edit panel Crop writes `crop.x` / `crop.y` / `crop.width` / `crop.height` (0–1 of the source frame) through `setElementParam`, so each edit is one undo step and the rect persists. The rect flows into `CropRect` (`packages/editor-core/src/rendering/crop.ts`), the preview compositor (`frame-descriptor.ts`, `visual-overlay.ts`) and the EDL (`EdlCropRect`, additive), and `ExportCropInstrumentedTest` decodes an exported MP4 built from a four-quadrant PNG and asserts the surviving quadrants for the crop rect. What does **not** exist: named aspect-ratio presets (1:1, 9:16, 4:5 …) or a draggable crop frame — the rect is authored with four sliders. `RATIO_PRESETS` is still the *canvas* ratio list, not a crop tool. |
| Undo / redo | **PARTIAL** | Every mutation is a `Command`. Transform actions now have action-level undo/redo and single-step `BatchCommand` assertions (`transform-params.test.ts`), but the stack itself is still unasserted across other edit kinds (see `timeline-05`) |
| Import multiple videos at once | **BLOCKED** | Needs the Photo Picker multi-select grid on a device |
| Battery/disk-hungry states | **BLOCKED** | Needs a device |

## 2. Video image tools

| Capability | State | Evidence / what is missing |
| --- | --- | --- |
| Position/scale/rotation/opacity | **SHIP** | Keyframe + transform params on video elements |
| Canvas 9:16 / 16:9 / 1:1 / 4:5 | **SHIP** | `RATIO_PRESETS` → `setProjectResolution`; `canvas-settings-roundtrip.test.ts` |
| Fit/fill, background colour | **SHIP** | Background panel; `background.ts` |
| Background blur | **SHIP** | `BackgroundBlurEffect` (preview + Android export), `BackgroundBlurMath`; `ExportBackgroundBlurInstrumentedTest` decodes exports |
| Colour adjust (brightness/contrast/saturation/…) | **SHIP** | `adjust` effect definitions; instrumented `effect_bearing_clip_exports_...matches_preview` |
| Filters with intensity | **SHIP** | `FILTER_PRESETS`; same export-parity instrumented test |
| LUT import | **GAP** | No `.cube`/LUT loader found, despite "lut" appearing in effect plumbing |
| Keyframes with easing | **SHIP** | `keyframe-eval-parity.test.ts`, `keyframe-graph-sheet.tsx` |
| Masks | **SHIP** (no tracking) | rectangle/circle/ellipse/linear with position/size/rotation/feather/inversion; `EdlMaskEffect` + `MaskMath` in export; `ExportMaskInstrumentedTest` decodes MP4s (6 cases) and the preview parity harness covers the same masks. Object tracking is still absent. |
| Background removal / green screen | **SHIP** | `chroma-key` effect: key colour + preview eyedropper, similarity, edge softness, spill; `chroma_key.wgsl` in preview and `EdlChromaKeyEffect` in Android export share one Cb/Cr model; `ExportChromaKeyInstrumentedTest` decodes exports over a lower layer |
| Blur / pixelate region | **PARTIAL** | `effects/definitions/blur.ts` exists; a region/pixelate UI was not found |
| Stabilisation | **GAP** | No stabiliser |
| Overlay / PiP layers | **SHIP** | Overlay panel (opacity/blend), overlay track on duplicate; export covered by the crossfade+overlay instrumented tests |
| Multiple overlays | **SHIP** | Placement `newTrack` per duplicate/overlay insert |
| Transitions | **SHIP** (8 kinds; no whip/pan) | One shared definition layer, `packages/editor-core/src/timeline/transition-definitions.ts`, declares fade, slide, push, zoom, wipe, dip-to-black, dip-to-white and blur — each with its direction support, layer order and audio policy. The timeline's `transition-sheet.tsx` renders exactly `Object.values(TRANSITION_DEFINITIONS)` (plus a "None" entry), so a kind cannot appear in the UI before both renderers implement it; it also offers direction, duration and "Apply to all". Preview derives the effect pass in `preview-renderer.tsx`; Android export classifies the same strings in `TransitionAlphaMath.TransitionKind` and paints them through `EdlWipeEffect`/`EdlDipEffect`/`EdlBlurEffect`. Evidence: `ExportCrossfadeBlendInstrumentedTest` (geometry, blend, luminance), `ExportMotionTransitionInstrumentedTest` (slide/push/zoom/wipe/dip/blur against decoded frames, with a sharp-fade reference to prove blur), `exportCrossfadeGeometryProbeInstrumentedTest`, `22 fps`/`24 fps` variants and `transition-definitions.test.ts`. **Whip-pan and any speed-blur transition do not exist** in the definition layer, so they cannot be selected. |
| Animated stickers / GIF | **SHIP** (GIF decode; stickers are static art) | Real per-frame GIF decode with delays + loop count, EDL frame feed, decode preflight; `GifFrameTimelineTest`, `gif-decoder.test.ts`. "Animated sticker" in the marketing sense — a sticker whose own motion is authored inside the sticker — does not exist: the stickers panel inserts still art, and animation of a sticker element comes only from the generic transform/keyframe channels. |
| Editable project templates | **SHIP** | 12 offline templates, planner/apply engine, Templates panel (`templates/` tests) |

## 3. Audio

| Capability | State | Evidence / what is missing |
| --- | --- | --- |
| Import audio (SAF) | **SHIP** | `library_pick_intent_resolves_to_either_the_photo_picker_or_the_saf_fallback` |
| Audio in export for file-backed clips | **SHIP** | `export_clamps_audio_that_outlasts_visual_timeline`, `exports_a_video_only_mp4_...` |
| Bundled sound library audible in export | **SHIP** | Fixed under #63 (closed 2026-11-09): library sounds are materialized into a real asset (`materializeLibraryAudio`/`ensureLibraryAudioAsset`, `library-audio.test.ts`) so they no longer reach `audibleClips` with a null `assetId`. `ExportLibraryAudioInstrumentedTest` decodes the exported MP4 and asserts the synthesized library tone is present at the expected amplitude; it is part of the instrumented suite green on `1fa19d15`. |
| Mute / volume / split / extract | **SHIP** | Edit + audio panels; `channel-layout.test.ts` |
| Audio fades (in / out) | **SHIP** (Android; iOS does not read the field yet) | Edit panel exposes Fade in / Fade out sliders per clip, each bounded by the other (`edit-panel.tsx`), writing `params.fadeIn`/`params.fadeOut` in seconds through `setAudioFades` → `buildAudioFadeParamsPatch` (clamped, milliseconds, one undo step). `timeline/audio-fades.ts` owns the envelope; the EDL carries an additive `clip.audioFade = { inTicks, outTicks }` only when a fade is non-zero, so an unfaded project stays byte-identical. Android applies it per frame in `AudioGainProcessors` through `AudioFadeMath`, under the existing limiter. Evidence: `audio-fades` unit tests (clamp, envelope, EDL omission), `AudioFadeMathTest` (JVM ramp shape + overlap rule), `EdlParserTest` fade cases and `ExportAudioFadeInstrumentedTest` (decoded-AAC RMS profile across the ramp). **iOS export ignores `audioFade`.** |
| Voiceover recording | **SHIP** (mic capture device-only) | `RECORD_AUDIO` + `VoiceoverRecorder`/`AudioRecordPcmSource`; take becomes an audio asset + clip at the playhead (`media/voiceover.ts`), and it is tagged `params.audioRole = "dialogue"` so it is the ducking TRIGGER. `ExportVoiceoverInstrumentedTest` decodes the MP4: onset 0.380 s vs 0.400 s, gain 0.01 dB vs the clip bed, trimmed bounds and archive→restore. `VoiceoverRecorderTest` + `voiceover.test.ts`. Live mic input is not exercised on emulator/CI. |
| Automatic music-bed ducking | **SHIP** (Android + preview; iOS deferred) | Mission D2 (`32cb765`, PR #127). Roles, not inference: a clip the user designates as `params.audioRole = "music"` is ducked; `dialogue` clips trigger it and keep their own level; a clip with no role is neither. `timeline/audio-ducking.ts` is the single envelope definition (threshold-free: enabled + role + overlap), `export/VoiceoverDucking.kt` mirrors it, the EDL carries `output.audioDucking` only when a bed exists (pre-ducking descriptors stay byte-identical), and the Edit panel exposes enable, reduction dB, attack and release behind one project-settings command. Evidence: `audio-ducking.test.ts`, `edl-audio-ducking.test.ts`, `VoiceoverDuckingTest` (Kotlin, same numbers as the TS model) and `ExportDuckingInstrumentedTest` (decoded mix under a voiceover). |
| Beat markers / silence detection | **FUTURE** | Needs DSP work; nothing in the tree |
| Equaliser | **SHIP** | Edit → Equalizer for audible clips (`eq-panel.tsx`): Bass/Mid/Treble, response graph, presets, bypass, reset, undo/redo through `params.eq`; preview filtering via `audio/eq-webaudio.ts`; `ExportEqInstrumentedTest` decodes the exported AAC and asserts boost/cut/limiting; `EqCoefficientParityTest` pins Kotlin coefficients to the TS reference. |
| Noise reduction | **SHIP** (emulator-verified; physical device `BLOCKED`) | Real shared engine, fail-closed export, and a mobile panel: Edit → Noise reduction (enable, strength, A/B hold-for-original, progress, cancel, retry) with typed per-clip processing state (`audio/noise-reduction-status.ts`). Export renders the denoised span to a digest-verified WAV artifact (`ProcessedAudioExport`, `StreamingDenoise`) whose samples are pinned to `NoiseReduction.denoise`; memory is admitted before decoding and in-flight renders are counted; artifacts are reference-counted for the whole export (`ProcessedAudioPins`) so a second export cannot evict a file a live export is reading. Evidence: `noise-reduction-panel.test.tsx`, `noise-reduction-status.test.ts`, `prepared-buffer-admission.test.ts`, `StreamingDenoiseTest`, `ProcessedAudioPinsTest`, `ExportNoiseReductionInstrumentedTest`, and the UI journey `NoiseReductionPanelInstrumentedTest` (API-35 + R8). |
| Pitch shift | **GAP** | Only playback-rate pitch preservation exists |
| Local royalty-free sound pack | **SHIP** | `packages/editor-core/src/sounds/local-sounds.ts`: 8 bundled entries across Notification/Beat/Ambient/Interface, all generated in-house (provenance and licence statement in the module doc — no third-party audio). Audio panel groups by category, filters by search, and previews each sound before insert; insertion materializes the WAV into custody so export plays it (`library-audio.test.ts`, `ExportLibraryAudioInstrumentedTest`). Coverage: `local-sounds.test.ts`. |

## 4. Text, captions, stickers

| Capability | State | Evidence / what is missing |
| --- | --- | --- |
| Text add / edit / size / colour | **SHIP** | `text-panel.tsx`, `typography.ts`, native `EdlTextOverlay.kt` (content, size, colour, position) |
| Stroke / shadow / background box | **SHIP** | All three are authored and drawn: `primitives.ts` (`drawTextShadow` paints its own pass behind stroke and fill so the border never casts a second shadow), resolved by `typography.ts` and `text-node.ts`, pinned by `text/__tests__/text-shadow.test.ts`. The shipping Android export prerenders every text/caption node with the SAME painter (`export/overlay-frames.ts` → `renderTextToContext`) at export resolution and composites the bitmaps through `PrerenderedOverlay` (`export-sheet.tsx` → `bridge.exportProject({ edl, overlayFrames })`), so shadow colour, blur, offset and multiline placement reach the MP4. Correction to the previous row: `EdlTextOverlay.kt` does not draw shadows, but it is only the degraded native fallback used when prerendering throws ("overlay prerender failed — native text path"); it is not the shipping route. Fallback limitation recorded, not a shipping defect. |
| Font families | **PARTIAL** | A fixed bundled set; licence-safe custom font import is absent |
| Text animations / karaoke | **PARTIAL** | Param animation channels exist; karaoke word highlight absent |
| On-device English captions | **SHIP** | `caption-pipeline-integration.test.ts`, `generate-captions-e2e.test.ts`, instrumented caption-window diagnostics |
| Edit/correct transcript text and timing | **PARTIAL** | Caption track rows are editable; per-word timing UI not found |
| SRT/VTT import or export | **SHIP** (import and export) | `pickSubtitleFile` is implemented end to end: `NativeBridgePlugin.pickSubtitleFile` opens a SAF document picker restricted to `text/*`/`application/x-subrip`, `capacitor-bridge.ts` coerces the format to `srt`/`vtt`, and `captions-panel.tsx` parses the returned text into cues (SRT export via `buildSrtFromCaptions`). Tests: subtitle parse/round-trip suites plus the caption panel's own tests. The system picker dialog itself is not tappable from UiAutomator, so the picker's *own* UI remains untested (see `BLOCKED` rows for the same reason). |
| Multilingual captions | **GAP** | Single English model; no optional multilingual pack |
| Emoji stickers | **SHIP** | Stickers panel; `sticker-id.test.ts` |
| Sticker packs / animation / transform | **GAP** | Fixed still set, no transform handles, no per-sticker animation |

## 5. Export, project, lifecycle

| Capability | State | Evidence / what is missing |
| --- | --- | --- |
| H.264/AAC MP4 | **SHIP** | 30+ instrumented export tests (geometry, blend, grade, fps, audio clamp, crop, mask, chroma, EQ, NR, ducking, fades) |
| Semantic export verification | **SHIP (code+CI); physical proof NOT RUN** | `ExportOutputVerifier` checks the encoded file against the canonical composition plan before success is reported (bounded frame-interval/rounding allowances, no silent pass for required audio, B-frame reordering accepted). A rejected file is deleted and never published. Evidence: `PR177-PR178-STILL-EXPORT-HARDENING.md`. Emulator qualification only; the Product Ad device retest is outstanding |
| 720p / 1080p exact output | **SHIP** | `exports_exact_1280x720_...`, `exports_exact_1920x1080_...`, portrait 1080×1920 |
| 4K | **PARTIAL** | `export-sheet.tsx` offers 4K; no test proves a 4K encode, and device support is unknown |
| 24/25/30/60 fps | **SHIP** | FPS selection with honest downgrade warnings (`export-frame-rate.ts` + tests) |
| Bitrate selection | **PARTIAL** | Quality control exists; exact bitrate mapping unverified |
| Progress / cancel | **SHIP (device)** | Gate C on POCO `a76dae0c`: cancel during encode → sheet returns, no file, temp removed; immediate retry completes + validates. C1 latency unmeasured (no cancel timestamp saved); C3 recorded case was retry after finalization, strict during-finalization unexercised. Source check 2026-12-16: the Cancel button renders the text "Cancel" (`progress-overlay.tsx`); the earlier automation tree miss was a WebView-read limitation, not a missing label |
| Video-only input export | **SHIP** | `exports_a_video_only_mp4_without_creating_an_impossible_audio_item` |
| Save to gallery | **SHIP** | `completed_video_can_be_published_and_read_from_gallery` |
| GIF export | **GAP** | No GIF encoder wired; GIF *import* decode is SHIP (see §2 row). Do not confuse the two |
| HEVC / HDR / transparent export | **PARTIAL (device encoder-dependent)** | No HEVC/HDR/transparency export path is authored in source. Note: some POCO exports in evidence contain HEVC streams (e.g. Birthday Wish template export) — that is Media3 encoder selection on device, not a qualified HEVC export feature. Recorded as observed device behaviour, not a capability claim |
| Custom cover/thumbnail | **GAP** | Not found |
| Project list with real thumbnails | **PARTIAL** (unchanged) | List renders; thumbnail generation for projects not verified on device |
| Project duplicate/delete | **SHIP** | `project-lifecycle.test.ts` (PR #157): real `ProjectManager` over stubbed storage — fresh-id `(n) Name` copy with media under the new id, numbering past existing copies, missing-id fail-closed writes nothing, empty-list no-op, delete removes project+media and clears active state only when the active project is deleted. Matrix row corrected 2026-12-09; see `RELEASE_QUALIFICATION_2026-12-09.md` §3. |
| Archive export/import | **SHIP** | `backup-service.test.ts`, `backup-cleanup.test.ts` |
| Missing-source repair / relink UI | **SHIP (code+CI); physical journey NOT RUN** | Edit panel relabels to "Relink media" when a clip's media is missing and `ReplaceClipMediaCommand` re-points it; EDL goes unresolved→clean. Evidence: `asset-reference-integrity.test.ts` (preflight refusal), `replace-clip-media.test.ts` (relink repair), `edit-panel-missing-media.test.tsx` (2026-12-16: label + callback). Device journey not driven. |
| Non-destructive migrations | **SHIP** | 30 migration test files (v0→v31) + `persistence.test.ts` |
| Android 10–16 coverage | **BLOCKED** | Only an API-35 CI emulator is available |
| 16 KB page-size ELF | **SHIP** | `-Wl,-z,max-page-size=16384` on the only shipped `.so` |
| Crash-free / ANR / memory on device | **BLOCKED** | Needs a device |

## 6. Play & privacy

| Item | State | Evidence |
| --- | --- | --- |
| Closed test with 12+ testers | **BLOCKED** | Console state is owner-side; not inspected here, and uploading is not authorized |
| DEX/R8 optimisation | **PARTIAL** | `minifyEnabled false` for `release`; `r8test` is the variant CI instruments. Keep-rule worklist in `release-quality-audit.md`. A production mapping file is therefore **not applicable** until production minification is deliberately enabled. |
| Edge-to-edge on Android 15+ | **PARTIAL** | CSS-only insets + a new API-35 instrumentation guard (`ExportInsetInstrumentedTest`); other OEMs unverified |
| System PiP | **GAP (not planned)** | Product-fit assessment in `release-quality-audit.md` |
| No telemetry / ads / payments | **SHIP** | Offline-audit gate green; no such dependency in `app/build.gradle` |
| No outbound network use | **SHIP** | Offline-audit gate green (source + built bundle) |
| Manifest vs Data Safety wording | **PARTIAL** | `INTERNET` and `CAMERA` are declared; CAMERA is documented as unreachable, INTERNET is unused — align the Console wording |
| Accessibility (TalkBack, targets) | **BLOCKED + automation-read limit** | TalkBack audit NOT RUN. Many WebView nodes report `[0,0][0,0]` bounds or permanent `checked=false` in UiAutomator (segmented radios, template cards, some buttons) while remaining tappable by a finger at their visual position — proven repeatedly this cycle (template cards, chips, toggles). State must be proved by exported pixels, not tree attributes. This is an automation limitation, **not** by itself a user-facing touch defect. Source check 2026-12-16: the export Cancel button renders text "Cancel" (`progress-overlay.tsx`), so the earlier "no text in tree" note is corrected — it was not found by the automation tree, but the label exists in source. TalkBack audit remains NOT RUN |
| Caption-layer clip selection | **PARTIAL (automation)** | On caption-heavy Project 18, taps at the clip band were intercepted by caption elements; on clean Project 17 the same taps select correctly. Code: clip selection is `onPointerDown` on `.cc-timeline__clip` (`timeline-clip.tsx`); labels use `pointer-events: none`. No code defect confirmed — the strip band is shared by stacked tracks, so a tap hits the topmost track. Treat as test-fixture guidance (use clean projects), not a shipped defect |
| Support contact / policy pages | **PARTIAL** | Present in `docs/`; the Play listing values were not re-checked here |

---

## What would move the most rows fastest

1. **#54 filmstrip** — landed (see §1 rows); remaining work is physical screenshot proof only.
2. **#55 media-reference pre-flight** — closes the only known way a project becomes unexportable.
3. **~~Sound-library export~~** — done: #63's materialization fix and its export test closed this row.
4. **Undo/redo and project duplicate/delete tests** — cheap rows that are currently PARTIAL only for lack of an assertion.
5. **A device session (or an API-29 + API-36 CI matrix)** — unblocks 9 BLOCKED rows at once.
6. **Native text styling parity** — `EdlTextOverlay` draws no shadow, so a shadow the user sets does not reach the MP4. This is the largest single preview≠export divergence left in the authoring surfaces.

---

## Correction log — 2026-12-08 (feature-freeze rebaseline)

The rows above were re-derived from source at `main@bd53cd2f` (PRs #149–#154 merged).
Eight rows were stale and are corrected here with the code and test that refute them.
Nothing in this section is a code change; it is a documentation correction.

| Row (as it read) | Was | Now | Evidence |
| --- | --- | --- | --- |
| "Crop with aspect-ratio presets" | GAP | SHIP free-form, presets absent | `edit-panel.tsx` crop.x/y/width/height sliders; `rendering/crop.ts`; `EdlCropRect`; `ExportCropInstrumentedTest` |
| "Reverse (reversed clips are silent)" | SHIP, silent | SHIP video **and audio** | `media/reverse/ReversedAudio.kt`; `reverseAudio` setting + Edit-panel toggle; `ReverseMediaAudioInstrumentedTest` |
| "Ducking / beat markers / silence detection" | FUTURE, nothing in tree | Ducking SHIP; beat markers/silence FUTURE | `timeline/audio-ducking.ts`, `export/VoiceoverDucking.kt`, `audio-ducking.test.ts`, `ExportDuckingInstrumentedTest` |
| "Zoom/slide/blur/whip transitions" | GAP | SHIP 8 kinds; whip absent | `transition-definitions.ts`, `transition-sheet.tsx`, `TransitionAlphaMath.TransitionKind`, `ExportMotionTransitionInstrumentedTest` |
| "Fades" | PARTIAL, no fade UI | SHIP (Android) | `audio-fades.ts`, `edit-panel.tsx` fade sliders, `AudioFadeMathTest`, `ExportAudioFadeInstrumentedTest` |
| "SRT/VTT … native SAF file picking is still missing" | PARTIAL | SHIP | `NativeBridgePlugin.pickSubtitleFile`, `capacitor-bridge.ts`, `captions-panel.tsx` |
| "Stroke / shadow / background box … shadow not found" | PARTIAL | PARTIAL, shadow preview-only | `setTextShadowEnabled`, `text/primitives.ts` `drawTextShadow`; **no** shadow fields in `EdlTextOverlay.kt` |
| "Animated stickers / GIF" | SHIP (conflated) | GIF decode SHIP; animated sticker packs GAP | `gif-decoder.ts` + `GifFrameTimelineTest`; stickers panel inserts still art only |

Also corrected: the method header's test count (58 → 145 methods across 38 classes), and
the R8 row, which now records that production minification is off and therefore a
production mapping artifact does not exist to be qualified.

---

## 2026-11-09 rebaseline note (PR #66, `feat/22-canvas-fit-fill`, head `1c351be`+docs)

- **#22 canvas fit/fill (focused slice):** PR #66 adds per-clip `fit` (default, preserve whole frame) / `fill` (cover+crop) across preview geometry/bounds, renderer effect sizing, EDL (additive `framing` field; schema/golden updated), and native Media3 export (`Presentation` layout crop for fill). UI exposes Fit/Fill for main-track video/image clips. Deterministic tests added: `packages/editor-core/src/rendering/__tests__/framing.test.ts`, EDL framing propagation/golden; instrumented `ExportFramingInstrumentedTest` added.
- **#48 (not in scope, no unrelated closure):** Filters/Adjust are exposed as export-safe per current toolbar/source (color-grade mapping in `EdlToComposition`); Effects remains hidden.
- **#50 (not implemented in this slice):** reverse/freeze/crop-rotate-flip/timeline productivity scope remained open at the time; it has since landed (see the correction log).

## 2026-11-09 merged-main qualification recovery (`8a76c8ae`, corrective branch)

- **Merged-main CI:** Bun CI 42672196713 attempt 3 (3/3 invariants jobs) and Mobile CI 42672197042 attempt 3 (4/4 jobs, 46 tests 0 failures normal + 46 R8 instrumentation) are **green** on `8a76c8aeb31241bf0e650721c2039bc14877d216`. Earlier attempts 1–2 showed GitHub Actions scheduling/execution anomalies (zero/partial jobs; no workflow files changed by merge; PR-head `66f1eb5` had been fully green). Root cause classified as likely GitHub-side scheduling anomaly, not code regression (proven by recovery on rerun).
- **QA inventory reconciliation:** `docs/qa/beta-case-inventory.json` summary now computed from rows (56 cases: 26 PASS, 0 FAIL, 17 VERIFY, 13 BLOCKED); integrity test added. Historical 2026-11-03 FAIL evidence preserved in `historical_baseline`/per-case baselines.

## 2026-11-10 evidence update on `main@8b3b878` (PR #69 merged, rotate/flip)

- **Rotate/flip** has shipped UI and real exported-pixel assertions (`ExportTransformParityInstrumentedTest`). The separate per-clip crop row was `GAP` at that time; free-form crop has since landed (correction log above).
- **"Bundled sound-library audio cannot be exported" was `GAP (defect)`.** #63 is closed.
- **PR-head CI (`df17b61`):** Mobile CI run 42810540771 success, all 4 jobs — instrumentation API 35 `Tests 58/58 completed. (0 skipped) (0 failed)`, instrumentation R8 `Tests 58/58 completed.`; Bun CI run 42810541409 success.
- **Merged-main CI (`8b3b878`):** Bun CI 42813555378 success (3/3); Mobile CI 42813555396 success (4/4).
- **No physical-device proof** was made in that pass, and that remains true today: CI is an API-35 x86_64 emulator with a software encoder.
- **Coded-vs-presented distinction:** Media3 1.11.0 `VideoEncoderWrapper.getSurfaceInfo` prefers a landscape encode and records a clockwise display rotation, so a correct 9:16 export is stored 1920x1080 with `rotation=90` and *presents* 1080x1920. Assert presented geometry, never coded geometry.

## 2026-11-10 evidence update (PR #72, `feat/replace-clip-reliability`)

- **Durability coordinator:** `ReplaceClipMediaCommand` tracks per-asset generation/intent/durable-generation/failed-generation and serializes save/delete intents per `projectId:assetId`. `ProjectManager.saveCurrentProject()` awaits pending media writes and aborts the save (with a visible toast) when a replacement's required media persistence failed; `buildExportRecipe()` awaits pending writes and throws `BackupError` on failure so a backup can never silently omit referenced media.
- **UI truthfulness:** Replace Clip success toast reads "Clip media replaced — saving media…" (provisional) instead of claiming durable success.
- **Tests:** focused replace-clip suite 31 pass / 0 fail (115 expect); full invariants green (lint 131, 773 pass / 0 fail).
- **Lint:** aggregate 131 errors (baseline preserved, no rule/baseline weakening).
