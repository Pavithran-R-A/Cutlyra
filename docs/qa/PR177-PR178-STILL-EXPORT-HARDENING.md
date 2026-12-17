# PR #177 / #178 — still-image export defect and hardening evidence

Date: 2026-12-15. Emulator CI evidence only in this document. Emulator
qualification is not physical acceptance. Physical retests on the POCO
are still outstanding (see the last section).

## The original defect (Product Ad template, POCO `CIUWEMJBPBDUWC7D`)

The Product Ad template placed a still element (0/720000 ticks) before a
video (720000/720000 ticks). Three exports on the device each produced a
file of exactly 676,642 bytes: 720x1280, 30 fps, 5.600 s, 168 frames.
The timeline should reach 11.6 s after transition overlap. IndexedDB
proved both elements were correct; the fault was in native export.

Root cause (Media3 1.11.0 bytecode): the image loader is used only when
the item looks like an image (mime type, content type, or URI path
extension) AND an image duration is set. A custody still stored as a
one-frame MP4 under a `.png` file name fails all three tests, so Media3
plays it as video and the clip ends at the source end. The first segment
was cut at the fade start (1.6 s in the small reproduction).

## PR #177 — reproduction and first fix (merged `292b96dc`)

Commits in order:

- `ccae3379` reproduction test. RED: `stillfirst: lumaA@189.0 lumaB@189.0`
  (weak oracle: `OPTION_CLOSEST` read the same nearest frame twice).
- `5396331e` emulator EGL signature fix.
- `2dae3bfe` stronger test: sample times read first.
- `9b1be058` `isStillImageClip` routing.
- `d99afb5d` companion fix. Clean RED: `stillfirst: samples=48 first=0
  last=1566666`, `timeline truncated: last video sample at 1566666us,
  expected near 3600000us`, `durationUs=1600` (`audit/pr177-red/`).
  This proves a file-name-only fix is not enough: identical truncation.
- `293d5b53` `StillProxyMaterializer`: a one-frame MP4 behind a still is
  decoded to a real PNG and routed through the image pipeline with the
  clip's full duration.
- `f0df76ed` guard restore.
- `47150adf` duration helper fix: `METADATA_KEY_DURATION` is
  milliseconds (3600 for a correct 3.6 s file); the test now reads the
  video track format duration. The 3.6 s expectation did not change.

Squash-merged as `292b96dcfaf49fee459bd3c1e5312643ff8321f8`. Main Mobile
CI 49499306699 SUCCESS; Bun CI 49499306559 SUCCESS (verified after the
merge).

## PR #178 — hardening (merged `db60b278`)

Squash-merged as `db60b278b00b69c7d1139bf1135f22e294c119d5` after all seven
PR checks passed on head `6f40765a` (Mobile CI 49578942721, Bun CI
49578942797; instrumentation API 35 job 152669500737 pass 17m56s,
R8 job 152669500772 pass 20m3s).

### Preparation (Phase 1)

- Still preparation runs on the background prepare executor, never the
  main thread, with cooperative cancellation checks.
- Each attempt owns one attempt directory (`ExportWorkspace`), claimed
  and released by that attempt; cleanup is transactional on success,
  failure, cancellation and process death (sweep at next export start).
- Classification is by container, not file name: `StillSourceProbe`
  reads up to two samples. One valid video sample is required for
  `STILL_PROXY`; image magic bytes (PNG/JPEG/GIF/WebP/BMP/HEIF-AVIF)
  prove `NOT_AV_CONTAINER`; a corrupt or unreadable file is
  `UNREADABLE` and is distinguished from a positive non-A/V answer.
  The extractor is released on every path, including a
  `setDataSource` failure. A URI extension never skips the probe
  (`6051b9d1`): the container probe is the only classifier.
- `isStillImageClip` (kind only, authoritative) is split from
  `isStillImageClipCandidate` (name hint only). Genuine animated
  GIF/WebP and genuine moving video named `.png` keep their motion.
- TypeScript originating defect: `templateAssignmentForAsset` returns
  `null` when a still is fitted to a video template slot, so the slot
  stays empty instead of storing the wrong kind. The refusal reason
  rides `summary.warnings` into the editor notice; prior selections are
  untouched. Historical projects are not modified; the exporter still
  repairs legacy shapes.

### Semantic verification (Phase 2, release-blocking)

`ExportOutputVerifier` compares the encoded file against the canonical
composition plan (`MainTrackPlacements` / `EdlToComposition` arithmetic,
placed clips after transition compression):

- Video coverage must start at the timeline start and reach the
  expected visual end; it must not run long either.
- Audio is required only from actual audible placements and export
  policy (muted clips, excluded audio, silent projects need none).
  Required audio with no track or no samples fails; there is no silent
  pass.
- Sample timestamps are judged by minimum/maximum presentation time,
  never by extraction order: B-frame timestamps step backward
  legitimately and pass.
- Tolerances are fixed bounds, never a share of the timeline: video
  end allowance is one output frame interval plus 120,000 µs; audio
  end allowance is 250,000 µs. A negative control (a 600 s expectation)
  proves the allowance stays below 200,000 µs.
- Verification (probe and scan) runs on the prepare executor, checks
  cancellation, and publishes exactly one terminal outcome. A rejected
  file is deleted before any success is reported, so it can never
  reach MediaStore/Gallery publication (the bridge publishes only on
  `Event.Done`).
- Known limits, recorded honestly: no interior-gap check (the magnetic
  main track has no gaps by construction); `audioEndUs` equals the
  visual end because the composition pads audio sequences to the
  project end.

### Regression matrix (Phase 3)

`ExportStillCombinationMatrixInstrumentedTest` generates every fixture
in its own setup: still to video crossfade, video to still, still to
video hard cut, still to still, alternating still/video/still, single
still at a custom duration, portrait and landscape stills, crop/mask/
keyframed still, the real freeze shape (IMAGE asset over a real PNG,
per `freeze-frame.ts`), the legacy malformed freeze shape (VIDEO asset,
one-frame MP4, repaired), a valid one-frame video-kind clip stretched
past its container (must be rejected, no file left), audio spanning
stills (decoded RMS windows in both segments), verifier negative
controls, genuine moving video named `.png` (temporal colour change),
cancellation mid-preparation, and square-source FIT in a landscape
canvas (centre and pillarbox bars judged in separate regions).

### CI failure history and resolutions

Original run 49521918973 on `81b72904`: 7 failures (three
`export video track has no samples`, two `Asset loader error`, one
`semantic verifier requires the audio track`, one
`NoSuchFileException ... still-v.mp4`). All were root-caused as
verifier/materializer/fixture defects and fixed; the count fell
7 to 3 (run 49551523781) to 1 (run 49557297258).

- Video-first truncation at 1.967 s: the materializer skipped the
  container probe for `.png` names, so the proxy kept an MP4 URI.
  Fixed by removing the extension early-skip (`6051b9d1`).
- Freeze legacy luma 222.0 against an expected 166: the expectation
  was wrong; the materialized path reads pure segment B past the fade.
  Corrected to 210 ± 35 at 3.0 s (`6051b9d1`).
- Audio RMS helper `MediaCodec$CodecException: index out of range
  (index=16)`: `INFO_OUTPUT_FORMAT_CHANGED` (-2) was fed to the buffer
  calls as an index. Rewritten to mirror the proven `decodeAudio`
  pattern (`6051b9d1`).
- Real-freeze luma 166.5 at both 3.0 s and 3.4 s (runs 49557297258,
  49563911634): identical values at two times rule out a fade tail.
  Commit `5b573604` changed only the EDL metadata to 320x240, but
  `ColorBlockVideoFactory.create` still generated 320x320 by default,
  so the square video was FIT-fitted into the 320x240 canvas and black
  pillarbox bars lowered the whole-frame mean (210 × 240/320 = 157.5,
  plus codec ringing = 166.5). Commit `6f40765a` passes
  `width = 320, height = 240` to the factory, probes the generated
  source with `MediaExtractor` and asserts it matches the metadata,
  adds a mid-fade probe at 1.8 s, and adds
  `square_source_fit_in_landscape_canvas` for the square case.
  Runs 49578942721 and 49578942797: all seven checks green.
- One API35-only voiceover failure with an empty assertion line on run
  49563911634 did not recur on the final head; it is recorded here as
  unexplained and watch-listed, not as a pass.

## QA3 build from qualified main

QA3 workflow run 49592080663 (2026-12-15T16:39:33Z to 16:44:25Z)
succeeded on ref `main`, checked out `abca2a53` (docs-only descendant of
qualified code SHA `db60b278`). The workflow guard proved the source is
main CI-qualified before signing; the emulator smoke job (API 35,
install, launch, coexist) passed.

Artifact verified locally after download:

- Package `app.cutlyra.editor.qa3`, versionName `0.1.1`, versionCode 2.
- SHA-256 `1907fc8d55dd4dfa2eba88f2058000f3305f82474274d30c8ec381250594514a`
  matches the artifact checksum file.
- V2 signer certificate `13457361f9f405147c8ada63de9c4ee876816383f403ffab9afd29324ce2f7cf`
  (same QA3 key).

Install on POCO `CIUWEMJBPBDUWC7D` was attempted once with device-scoped
`adb install -r` and failed with
`INSTALL_FAILED_USER_RESTRICTED: Install canceled by user`. The MIUI
settings read `install_via_usb=1` and `verifier_verify_adb_installs=0`,
but the restriction still applies; no dialog appears on the phone. No
further install attempts were made. All seven Cutlyra packages were
present after the attempt. Device free storage was 6.2 GB (87% used).

## Physical acceptance still outstanding

Update 2026-12-17: the owner enabled Install via USB, and QA3 (run
49592080663, SHA-256 `1907fc8d…4514a`, code `919b2b8b`, main `6197e6e2`)
installed in place with device-scoped `adb install -r` (Success;
`lastUpdateTime` 2026-12-17 08:38:28; `firstInstallTime` 2026-11-18
preserved; 7 packages; projects intact). Product Ad was re-exported and
validated PASS: `Cutlyra-59944df8…mp4`, 11.600 s, 348 frames, 1280x720
rotation -90, video-only by template definition; validator PASS. The five
other template exports (Minimal Slideshow re-export, Poetry Quote,
Before & After, Daily Vlog, Celebration Montage) also PASS on the same
build; see `POCO_SESSION_AFTER_QA3_INSTALL_2026-12-16.md`.

Emulator CI does not prove device behaviour. Still required on the
POCO (see the consolidated checklist):

- Freeze Frame and Reverse journeys with decoded-frame proof.
- Timeline thumbnail screenshot, missing-media recovery, speed/keyframes,
  EQ/ducking/NR, animated graphics motion, long-media waveforms,
  accessibility audit, physical memory qualification (Gate D6; storage
  rule ~86% used / 6.7 GB free → NOT RUN).
- One owner session for human-only checks (pinch zoom, trim handles,
  listening checks, cancel+retry).

No production AAB has been dispatched. No Play upload is authorised.
