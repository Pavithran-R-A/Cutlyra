# CUTLYRA — FINISH THE REMAINING APP (MISSION V2)

Repo: Pavithran-R-A/Cutlyra
Baseline: main@b8b686890656fbd0301352f180bc6fdc3ad81760

MISSION: Continue autonomously through ALL phases below. Do not stop after one phase.
Resume from this file after runner restarts.

PRs #102–#110 are merged. Do not repeat completed work.

## A. Subtitle completion
Qualify b8b6868 with full CI. Test actual Android SAF import/save. Fix invalid encoding
handling, extension/content validation, cancellation, empty VTT exports and failed writes.
Add SRT/VTT round-trip tests. Implement the real Transcript panel: editable words, cue
timing, split/merge, timeline seeking, styling, undo/redo, persistence and exported
caption pixels.

## B. Multi-select import — DONE (PR #112, `fef6b1a`)
Mixed video/photo selection, stable picker-order insertion, append vs overlay
placement, template slot assignment into partly-filled templates, within-batch
duplicate collapse, cancellation, per-item progress and persistent custody are
merged and tested. The pick-result ClipData read + custody/probe loop now live in
`MediaPickBatch` and are driven by a real multi-item ClipData in
`MediaPickBatchInstrumentedTest` (API-35 and R8 CI jobs). **Limitation:** the
system picker activity itself and Capacitor's `PluginCall` promise are stubbed
(CI cannot tap a system UI); no physical-device picker run was made.

## C. Remaining editing features
Wipe, dip-to-black/white and blur transitions are DONE (PR #113). Frame stepping is DONE
(PR #114). Speed ramps are in progress as three staged PRs (baseline `dd09f23`):

- **PR A — shared retime engine: MERGED (`7827d77`, PR #115).** `RetimeConfig.ramp`
  (multi-point, linear/smooth), integrated timeline<->source mapping with an exact
  inverse, duration = sourceSpan/meanRate, split/trim slicing, EDL `speedRamp` +
  validation, persistence, undo/redo and preview video/audio timing. Ramped audio is
  pitch-changing by policy; constant-speed pitch preservation is unchanged.
- **PR B — Android native export: MERGED (`b94e01b`, PR #118).** `RampSpeedProvider`
  over the pinned Media3 1.11.0, EDL parse/validation, ≤64 exact-integral steps keyed
  by clip-local source time, variable-speed video/audio, explicit rejection of
  unsupported combinations, and green API-35 decoded-MP4 gates (0.5x/1x/2x/4x,
  multi-point curves, trimmed/split ramps, portrait timing, mixed constant/ramped).
  **Limitations:** a single-clip portrait EDL still exports a 320x240 landscape
  container (pre-existing exporter geometry, asserted for timing only); ramped audio
  pitch matching was not measured on decoded MP4 audio tracks.
- **PR C — curve editor: MERGED (`784a60f`, PR #120).** Normal/Curve modes,
  draggable points, easing, live duration/scrubbing, reset and undo/redo, with
  `SPEED_RAMP_UI_ENABLED` now `true` because PR B is green.
- **Batch selection: MERGED (`a914b77`, PR #121).** A **Select** verb arms
  multi-select; taps add/remove clips, every selected clip is highlighted, and
  the contextual row becomes Duplicate/Delete/Done with the count. Batch delete
  is one magnetic undo step. That closes Phase C's last named gap — snapping,
  ripple/gap removal, blend modes and the keyframe graph were already in.

Snapping, ripple/gap removal, multi-selection, blend modes, keyframe improvements and
additional native effects remain. Inspect existing implementations first. Require
preview/export parity and decoded-frame tests.

## D. Advanced audio
Implement volume envelopes, ducking, reversed audio, waveform accuracy, EQ and practical
offline noise reduction. Preserve voiceover privacy and existing limiter behaviour.
Verify decoded AAC samples.

**Volume envelopes: DONE end to end (`335ded6` PR #122, `8fb3d45` PR #126).** The Android
gain stage evaluates the `volume` channel per CLIP-time frame through the shared evaluator
and applies it inside the limiter; Media3 runs its speed stage in pre-processing, so the
D0.3 source-clock retime was wrong and has been removed. Decoded-AAC gates now cover trim,
2x/1x/0.5x, speed ramps and mute, each window compared with the unshaped control over the
same window. The mobile UI authors keys in a new **Volume keys** panel (add/drag/nudge,
dB level, linear/smooth/hold, jump, reset, undo/redo, persistence).
**Outstanding in D:** ducking, reversed audio, waveform accuracy, EQ and offline noise
reduction; the new editor panel is unit-tested but was not driven on a device.

## E. Creator tools
Verify all 12 templates, Emoji/Flags/Shapes, animated stickers and GIFs through actual
Android UI-to-export journeys. Improve template previews and asset variety. Investigate
multilingual offline captions and stabilization. Use original/licensed assets only.

## F. Comprehensive Android QA
Build an emulator-driven UI acceptance harness. Exercise EVERY visible tab, button, slider,
modal and editing operation. Test import, edit, undo/redo, save/reopen, crash recovery,
archive/restore, cancellation, retry and gallery export. Fix confirmed defects. No
unexplained empty panels or nonfunctional controls.

## G. Performance and release
Test long multitrack projects, memory, startup, scrolling, filmstrips, low storage,
720p/1080p/4K, Android 10–16, edge-to-edge, accessibility and R8. Investigate issue #57.
Reduce lint debt without suppressions. Reconcile issues #22, #47–#52, #56–#58.

## Execution contract
For every feature: inspect, implement, test, verify actual exported media, commit, push, PR,
green CI, merge, verify merged main, update ledger, continue.

Use GitHub Actions API-35 emulator and macOS CI when local tooling is unavailable. Skip only
genuinely blocked operations; continue independent work.

Preserve existing Play AAB, signing, tester enrollment, protected POCO packages and user
projects. No uploads, publication or spending. Keep Cutlyra free and offline.

Produce a qualified isolated QA build and evidence report. Never claim physical microphone,
human gestures or 4K verification without actual evidence.

Start with A, then execute B–G automatically. Do not ask which phase comes next.

END_OF_COMPLETE_MISSION
