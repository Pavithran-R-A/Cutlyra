# Feature acceptance matrix (release-ops summary)

The detailed capability table lives in `docs/qa/feature-coverage-matrix.md`
and the release checklist in `docs/qa/CONSOLIDATED_ACCEPTANCE_CHECKLIST.md`.
This summary tracks acceptance evidence classes for release gates.

Evidence classes: **UNIT** = Bun/JVM tests; **INSTR** = Android
instrumentation (emulator debug + CI API35/R8); **PHYS** = physical POCO
evidence with a file/measurement; **OWNER** = owner-only.

| Feature area | UNIT | INSTR | PHYS | Remaining gap |
| --- | --- | --- | --- | --- |
| Project create/open/save/reopen/delete/duplicate | Yes | Partial | PASS earlier QA3 | Re-verify on final candidate after any change |
| Import video/photo/audio/GIF, multi-select | Yes | Yes | PASS (single/GIF/multi earlier; audio import 3ecb649e) | Unicode/corrupt fixture matrix partially covered |
| Timeline scroll/selection/zoom/pan/playhead | Yes | Yes | Partial (agent pan/pinch/trim on earlier QA3; pinch not ADB-driven on 3ecb649e) | OWNER pinch+pan, trim feel |
| Trim/split/merge/duplicate/reorder | Yes | Partial | PASS earlier QA3 | Merge/reorder gesture feel owner |
| Undo/redo | Yes | Partial | PASS earlier | Broader command-stack assertions tracked in feature matrix |
| Multi-track/overlay/PiP | Yes | Yes | PASS earlier | - |
| Transitions (8 kinds) | Yes | Yes | PASS earlier (B7 crossfade, template exports) | - |
| Speed/ramp/reverse/freeze | Yes | Yes | PASS (reverse/freeze 3336daa4, ramp applied 919b2b8b) | OWNER speed-ramp/volume-keyframe UI journey |
| Crop/framing/rotate/flip/aspect | Yes | Yes | PASS (export pixels earlier) | %-crop not separately probed |
| Text/captions/fonts/stickers/emoji | Yes | Yes | PASS (SRT/VTT/burn-in earlier; emoji+animated rocket 3ecb649e) | - |
| Keyframes/animation/interpolation | Yes | Yes | PASS (rocket motion 3ecb649e) | - |
| Filters/colour/effects/masks/chroma | Yes | Yes | PASS earlier (chroma/mask export pixels) | - |
| Audio import/waveform/volume/fades/mixing | Yes | Yes | PASS (8-min waveform 3ecb649e; fades/templates earlier) | - |
| Voiceover/EQ/ducking/NR | Yes | Yes | Objective PASS (EQ/NR/ducking/voiceover 5e71cb8d-audio); NR panel test 44/44 | OWNER listening (bundled sounds, voiceover, NR A/B, ducking) |
| 12 shipped templates | Yes (EDL + planner) | Yes | PASS all 12 on QA3 919b2b8b | Not all re-exported on 3ecb649e |
| Thumbnails/filmstrip | Yes | Yes | PASS earlier QA3 | OWNER visual feel |
| Preview accuracy/playback | Yes | Yes | PASS earlier | - |
| Export settings/progress/cancel/retry/gallery | Yes | Yes | PASS Gates A-C on a76dae0c; emoji exports 3ecb649e | OWNER cancel+retry UI; strict during-finalization retry unexercised |
| Save/close/reopen/migration/crash recovery | Yes | Partial | PASS earlier | - |
| Missing media/relink | Yes | Yes | PASS 5e71cb8d | - |
| Archive backup/restore | Yes (31 backup tests incl. D-018 extension, D-019 caps and malformed manifest) | Yes (GIF backup + crafted-archive rejection `BackupArchiveSecurityInstrumentedTest`; D-019 `BackupArchiveImportLimitsTest`) | PASS earlier | D-019 fixed in `122b34fd` (streaming import + resource caps); physical retest waits on QA3 install approval |
| Accessibility / TalkBack | Partial unit labels + `panel-sheet.test.tsx` (accessible names) | Some harness | NOT RUN | OWNER/agent session; D-020 dialog accessible name fixed in `53e30eae` |
| Gate D6 10-min export / low storage | Global video-export preflight D-012 added (PR #191) | Controlled low-storage still-materialization refusal/cleanup/retry PASS (emulator); `ExportStoragePreflightInstrumentedTest` (refusal, no residue, retry) PASS in CI API35 + R8 | NOT RUN (physical) | 10-min physical D6 not run; QA3 rebuild pending |

## Known advertised limitations (do not treat as defects)

- 4K is offered but not qualified; safe refusal proven.
- HEVC/HDR/transparency export not authored; device encoder selection may
  produce HEVC on some templates.
- iOS is compile-checked only, not a v0.1.0 shipping target.
- GIF export is not a feature (GIF import/decode is).
- NR/denoise and some audio export paths are Android-only.
