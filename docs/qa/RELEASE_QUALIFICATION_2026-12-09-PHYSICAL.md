# Physical qualification on POCO — 2026-12-09

**Tested source:** `abdb7a16503f12195cf1828237d1631a1721ef23` (QA3 run 48290476633)
**APK:** `app-qa3.apk`, SHA-256 `739e6d05426320baceb9a7d4287e7cfbd267c31308e8bd7fa70909ffcaadb01e`, artifact 16276453496
**Signer:** CN=Cutlyra QA3, SHA-256 `13457361f9f405147c8ada63de9c4ee876816383f403ffab9afd29324ce2f7cf` (apksigner-verified on the downloaded bytes before install)
**Device:** `CIUWEMJBPBDUWC7D`, model `22031116AI` (POCO M4 Pro 5G), Android 13 (SDK 33), `arm64-v8a`, 1080×2400 @440dpi. Battery 52%→54% USB-powered during tests, temp 29.5°C→34.6°C. /data 8.6 GB free of 49.8 GB.
**Install:** `adb install -r` only. Success. `firstInstallTime=2026-11-18` unchanged → in-place update. All 7 Cutlyra packages still listed (`app.cutlyra.editor` v0.1.0 untouched, qa, qa2, qa3, rc, rc2, qa.test).

**Follow-up (evening session, same device):** export-resolution defect fixed in PR #160 → merged source `aa68d1c7254fbf301d813bbdc4512880907f5cb6`; main CI green; QA3 rebuilt (run 48364095595, APK SHA-256 `87dd3cd9c58d345c77fdff673c4ec79d4807e48fa0d891b1d039397f1dbf1f5a`, signer unchanged). Install of the fix build is BLOCKED by `INSTALL_FAILED_USER_RESTRICTED` (on-device confirmation needed) — see the addendum at the end. Evidence was preserved to `Downloads/cutlyra-qa-evidence-20261209/` (outside the repo), including `fix-aa68d1c7/app-qa3-aa68d1c7.apk` with checksums.

## Backup before install (non-destructive, no restore needed)

`run-as tar` of `no_backup/` (media, proxies, thumbnails) + WebView IndexedDB (`app_webview/Default/IndexedDB`, where projects live) → `/tmp/qa3-backup-20261209/` (local temp, not committed):

- `qa3-backup.tar` — 20 MB, SHA-256 `7611fed841d1533756f53bb6cedb116e0cbef23ec5c7ded4666ece490d057704`
- `qa3-idb.tar` — 278 KB, SHA-256 `17f1665d9cc182fe5d6f582e5bb39e08532cd4c6d6d3c7a2e820f83f5140b916`

Install was in-place (`-r`); data was not cleared. Old projects survived (proved below).

## Results — PASS with evidence on the POCO UI

Automation: ADB + UiAutomator dumps + `screencap` (saved under `/tmp/qa3-*.png` during the session; key frames retained in session temp). Gestures were single-pointer `input tap/swipe` — see BLOCKED rows.

| Area | Result | Evidence |
| --- | --- | --- |
| Cold start | PASS | `am start -W` cold: Status ok, TotalTime 1159 ms to `MainActivity` |
| Home lists old projects | PASS | `Project 1 18/11`, `Project 1 19/11` visible on the new build |
| Open pre-existing project | PASS | 0:11 project opens; timeline shows 2 video tracks + `Soft Chime` audio track; preview renders |
| New project + media import | PASS | `+ New project` → Project 2; `Add clip` → system picker; selected video → timeline `1000218347.mp4`, `00:00 / 00:04` |
| Play | PASS | Play tap advances playhead to `00:04 / 00:04` |
| Split / Undo / Redo | PASS | Split creates `1000218347.mp4 (right)`; Undo removes it; Redo restores it |
| Export (720p default) | PASS | Export sheet → `Export video` → "Saved to Gallery — Movies/Cutlyra"; file `Cutlyra-47abc592-….mp4` (523,488 B) pulled by adb |
| Exported file is real H.264/AAC | PASS | ffprobe: h264 1920×864 @30fps 4.0 s + AAC 4.06 s. (1920×864 = source clip size; "720p" preset did not upscale — correct behaviour, noted not a defect) |
| Audio panel: 8 bundled sounds | PASS (visible) | Panel lists Airy Pad, Beat, Bright Ping, Deep Pulse, Glass Bell, Low Rumble, Soft Chime, Tick Pop, Warm Hum + Import audio + Record voiceover. Audible preview NOT verified (automation cannot listen) → belongs to owner listen check |
| Captions panel | PASS (visible) | Generate (on-device), Import SRT/VTT, Export SRT, styles (Classic, Minimal, Simple, Bold Highlight, Cyan Karaoke, drop shadow, black border), language note (tiny.en) |
| Templates panel | PASS (visible) | Categories All/Celebration/Cinematic/Minimal/Promo/Romance/Social/Travel visible. Applying all 12 through UI NOT done this session → see matrix: only category shell verified |
| Stickers/Flags panel | PASS (visible) | Country list (Flags) renders. Shapes/Emoji/animated-graphics pickers not individually tapped this session |
| Transcript panel | UNSUPPORTED (by design) | Panel states: "Transcript editing is not in Cutlyra yet — use Captions" |
| Adjust / Chroma key with no clip selected | PASS | Correct guard message: "Select a clip on the timeline first." |
| Overlay panel | PASS (visible) | `Add overlay` + opacity/blend guard text |
| Back: editor → home | PASS | Back from editor returns to project list; Project 2 row shows `0:04` — edits persisted |
| Save/reopen | PASS | Project 2 saved with split edit; reopened from home; state intact (split clips) |
| Memory | measured | TOTAL PSS 287 MB with clip loaded; 214–223 MB idle editor. No OOM/ANR in logcat during session |

## BLOCKED (need owner hands/ears — automation cannot do these)

- **Two-finger pinch + finger-lift pan** (issue #89 class) — `adb input` is single-pointer. Still needs fingers. Same for **trim-handle drag** precision.
- **Audible checks**: bundled-sound previews, voiceover recording + playback, ducking audibility, NR A/B listening, mic input. Panels and engine are proven on CI; ears are not automatable.
- **Live microphone voiceover** — permission + speech required.
- **Applying each of the 12 templates through the UI**, Shapes/Emoji picker taps, speed-ramp/keyframe drags: not exercised this session; engine-level apply is covered by PR #157 tests (19 template tests pass), UI shell verified only.

## 4K

Export sheet offers `4K`, but the offered-resolution list is a fixed UI list; no 4K output was produced or verified on the POCO. Not qualified. (Matrix already records 4K as PARTIAL/unproven — unchanged by this pass.)

## Defects

None confirmed on the POCO in this session. No source change was made, so the tested SHA stands as the QA3 candidate. One navigation note (not a defect claim): pressing Back once from a panel with no sheet open exits the editor to Home — this matches the #13 ordering contract (sheet → editor → home → exit) verified by `BackNavigationInstrumentedTest` on CI.

## Not done this session (honest list)

Background/process-death recovery, archive/restore round-trip, missing-media recovery, export cancel/retry tap-flow, GIF import tap-flow, subtitle-file import tap-flow, EQ/NR/ducking panel taps, speed curves/freeze/reverse UI taps, multi-select import, crop/Fit/Fill/mask taps. Of these, the underlying engines are covered by the 149-test instrumented CI suite on this SHA; the POCO UI taps were not all driven. They must not be marked PASS from this report.

## Owner phone check still needed (≈2 min, §9 of RELEASE_QUALIFICATION_2026-12-09.md)

1. Pinch in/out + lift-one-finger pan (no jump).
2. Trim both handles slowly (no jump at drag start).
3. Listen: play a bundled sound preview; record 3 s voiceover; play back.
4. Export → cancel mid-export → export again.
5. Record PASS/FAIL per line. Any FAIL on 1–4 blocks the verdict.

## Production AAB

NOT built in this session. Owner confirmed versionCode 2 is unused; production packaging follows the owner phone checks above. If the owner confirms PASS on the five lines, dispatch `play-bundle.yml` from the final SHA and verify the AAB (package `app.cutlyra.editor`, 0.1.1/2, upload cert, 16 KB alignment, model, legal notices) before any upload.

---

## Addendum — evening session (final acceptance pass)

**Scope discipline:** feature freeze active; disposable QA3 projects only; production `app.cutlyra.editor` (v0.1.0) untouched; no uninstall/clear-data.

### Export resolution defect (CONFIRMED, FIXED in PR #160)

The earlier "1920×864 is correct, not a defect" note above is superseded. Investigation:

- Preset semantics = **short side** (`720p` on 20:9 = 1600×720; on 16:9 = 1280×720; `1080p` on 20:9 = 2400×1080). Native `EdlToComposition` honours `edl.output.resolution` correctly.
- Defect was in `export-sheet.tsx`: the chip was only the *nearest* preset, applied to the canvas on tap; `buildCurrentEdl()` never passed `output.resolution`, so `build.ts` fell back to canvas size. Untouched sheet showed `720p` but produced 1920×864.
- POCO proof on the old build (same source): explicit 720p tap → 1600×720; explicit 1080p tap → 2400×1080 (ffprobe-verified). Only the untouched path was wrong.
- Fix (PR #160, merged `aa68d1c7`): new `export-resolution.ts` (mirrors `export-frame-rate.ts`); sheet passes `output.resolution` explicitly; tapping a preset no longer rewrites the project canvas. 12 new unit tests; none exist for sheet rendering, so device retest is required.
- **Device retest DONE (2026-12-10, see retest addendum below).** The owner enabled "Install via USB" in Developer options; the verified APK (SHA-256 `87dd3cd9…1dbf1f5a`, signer `13457361…e2f7cf`) then installed in place (`adb install -r`, Success, `firstInstallTime=2026-11-18` unchanged, all 7 packages and all projects intact). Export resolution re-probed with ffprobe on the fixed build.

### Automatable POCO tests driven this session (disposable projects)

- Template journey: **PASS** — "Romantic Memories" detail → Use template → 3 photo picks → new project "Romantic Memories: 6 clips added", timeline 00:16. (All-12 UI journeys still not driven; engine apply covered by PR #157 tests, 19/19.)
- SRT import: **PASS** — Captions → Import subtitles from file… → `test.srt` → "Imported 1 cue from test.srt", caption editor with cue text/timing shown. SRT export button present (not driven end-to-end).
- Process-death recovery: **PASS** — `am force-stop` + relaunch → all projects intact (Project 1/2/3, Romantic Memories).
- Memory (longer project, 16–20 s timeline): TOTAL PSS 341,708 KB with clip loaded; 259,847–373,598 KB across session states. Short-project figure (287 MB) superseded by these.
- Panels browsed: Stickers Flags list, Emoji grid (18 items), Shapes grid (16 items), Text (Add text + style guard), Audio (8+ bundled sounds, Import audio, Record voiceover), Adjust guard ("Select a clip…"), Overlay (blend modes). Shape insert: Circle tapped -> `circle` element selected in editor (Delete/Duplicate actions shown) — PASS. Emoji insert: grid tap registered; element-state assertion not confirmed — visible-only.
- Media import via Add-clip picker: **PASS** (video imported, timeline extended to 00:20). Multi-select import: not driven.
- GIF import: **NOT PROVEN on device.** `anim.gif` fixture placed in Pictures; picker grid has no filenames and repeated cell taps imported device videos instead. No GIF claim made.
- Export cancel/retry: **NOT PROVEN by automation.** Export of the 16 s project shows progress + Cancel button and completes in seconds; uiautomator polling could not tap Cancel before completion. Stays on the owner checklist (line 4). Retry after success works (second export produced a new file).
- Archive/restore: no in-app Archive button exists (archive = Backup & restore export/import, proven earlier in evidence screenshots 30–42). Missing-media recovery: not driven. Crop/Fit/Fill/masks, speed ramps/keyframes/freeze/reverse, EQ/ducking/NR panel taps: not driven this session; CI engine coverage only — **not PASS**.

### Transcript reconciliation

Panel text is truthful: there is no transcript editor; caption text/timing editing lives in Captions (`TranscriptEditor` inside Captions panel). Coverage matrix already records transcript editing as PARTIAL. PR #160 fixed the stale `toolbar-defs.ts` comment that wrongly called Template a "not in Cutlyra yet" sheet.

### 4K

PR #160 adds a truthful in-sheet note when 4K is selected ("not yet verified on this device; 720p and 1080p are verified"). 4K remains PARTIAL/unqualified in the matrix; no 4K output was produced.

### Owner checks still open

Pinch/pan, trim handles, audible previews, voiceover record/playback, export cancel, NR listening — all still owner-only (unchanged). Plus now: approve the QA3 fix install so the untouched-default export can be re-probed.

### Production AAB

Still NOT built. Blocked by (a) fix-build device retest and (b) owner PASS on the five lines above. No upload without final verified artifact presented first.

---

## Retest addendum — 2026-12-10 (fix build on device)

**Installed:** QA3 fix APK (`aa68d1c7`, run 48364095595, SHA-256 `87dd3cd9…1dbf1f5a`, signer `13457361…e2f7cf`) via `adb install -r` after the owner enabled "Install via USB". Success; `firstInstallTime` unchanged; all 7 Cutlyra packages and all projects (Project 1 ×2, Project 2, Project 3, Romantic Memories) intact. Evidence: `Downloads/cutlyra-qa-evidence-20261209/retest-aa68d1c7/` (mp4s, decoded frames, `SHA256SUMS.txt`).

### Export resolution on the fixed build (ffprobe, decoded files)

| Case | Result | File (SHA-256) |
| --- | --- | --- |
| Untouched sheet (fresh / first open) | **PASS** 2400×1080 on Project 2 (persisted canvas 2400×1080, short side 1080, so the nearest preset is 1080p); shown and produced agree. See the correction below for Project 3/Project 4 (1920×864, default 720p) | `Cutlyra-7e3e291d…` (`8ec6b06e…`), second fresh run `Cutlyra-56c3d72f…` (`0d6cafd7…`) also 2400×1080 |
| Explicit 720p tap | **PASS** 1600×720 | `Cutlyra-15b21dd7…` (`869fe4b6…`) |
| Explicit 1080p tap | **PASS** 2400×1080 | `Cutlyra-ad244e50…` (`f6cf26c1…`, byte-identical size to untouched runs) |
| Project 3 untouched (persisted canvas 1920×864 — see correction below) | **PASS** 1600×720, the 720p preset at 20:9 aspect | `Cutlyra-874bbb5f…` (`7dcdedfd…`) |
| 4K tap + export | **SAFE REFUSAL** — sheet shows "4K export is not yet verified…", export fails with "4K export isn't supported on this device with these settings. Try 1080p."; no file produced | — |

Notes:

- **Correction (2026-12-10, live IndexedDB read): the default chip is correct; the sentence above in earlier revisions was wrong.** 864 is 144 px from 720 and 216 px from 1080 — it is **not** equidistant, so there is no tie. `nearestResolutionOptionId` correctly picks 720p for short side 864, and its unit test expects exactly that. A live read of the running app's IndexedDB (`video-editor-projects`, via WebView DevTools) gives the persisted canvases: Project 1 and its restore 720×1280 (preset), Project 4 (fresh, this session) 1920×864 (preset), Romantic Memories 1080×1920 (custom), **Project 2 2400×1080 (preset)** and **Project 3 1920×864 (preset)**. So Project 2's untouched 1080p/2400×1080 exports and Project 3's untouched 720p/1600×720 exports are both the helper's correct nearest preset for their own canvas; the fresh Project 4 (1920×864 source) opened with a 720p pill, an untouched 720p sheet selection, and produced 1600×720 (`Cutlyra-a04ec07f…`, SHA-256 `188e9d01…`), with the canvas still 1920×864 afterwards. Earlier raw LevelDB `canvasSize` hits (3840×1728, 4800×2160, 3840×2160) were superseded log records and prefix-compressed fragments, not live project state. The fixed-build invariant — shown preset == produced size — holds in every case. Full reconciliation: `Downloads/cutlyra-qa-evidence-20261209/retest-aa68d1c7/fresh-canvas-resolution-2026-12-10.md`.
- **Canvas not mutated:** after 720p, 1080p and 4K export attempts, Project 2 reopened with its canvas and timeline intact (00:04, same clips). Preset taps are sheet-local as designed.
- **Appearance at different output size:** decoded frame from the Project 3 untouched export shows the white `circle` shape and "Hello captions" text rendered correctly at output size — transforms preserved.
- **EDL handoff regression test added** (PR #162, `export-resolution-edl.test.ts`): proves `buildEdl` carries an explicit `output.resolution` verbatim while `meta.canvas` stays the project canvas.

### Toolbar reachability (Adjust / Filters / Chroma key)

The toolbar itself is **not broken**. Root cause of the earlier failures: slow `input swipe` drags (280–500 ms) do not scroll the bar; fast flicks (120 ms) do. With flicks, all 13 primary items are reachable: `Edit Audio Text Overlay Filters Adjust Chroma key` at start, `Captions Stickers Transcript Aspect ratio Background Template` after one flick. Adjust, Filters and Chroma key each open and show the correct guard "Select a clip on the timeline first." (Project 2 editor, no clip selected). **PASS (user accessibility confirmed by correct automation).**

### Emoji / shape insertion

- Shape `circle` insert: **PASS** (previous session; still present in Project 3).
- Emoji insert: **PASS** — Stickers → Emoji → cell tap inserted a `wink` element, selected in the editor (Split/Delete/Duplicate/Select actions shown).

### Memory

Project 3 editor (20 s timeline, text + shapes + captions): TOTAL PSS **830,901 KB** with swap PSS 296,633 KB. This is materially higher than the 16–20 s readings in the previous session (341,708 KB). No crash or ANR was observed during this retest, but a genuinely long-project memory qualification was **not** performed and this figure is recorded as measured, not passed.

**Root cause found later the same day (see the `d6b48133` addendum):** `dumpsys activity exit-info` shows the two background deaths of 2026-12-10 11:52/11:54 were `reason=3 (LOW_MEMORY)` LMK kills of the cached/background process (importance 400), consistent with the post-export native-heap retention above. The ××1 GB readings in this section are a mixture of the old build's unreleased prerendered-overlay bitmaps and the WebView renderer's own total (the 830,901 KB figure is main+renderer combined in that session's accounting). PR #164 recycles those bitmaps at the export's terminal event; the fixed build was retested on device below.

### Still NOT TESTED on device this session

GIF import via picker (fixture placement unchanged; picker grid has no filenames), all-remaining template UI journeys, multi-select import, SRT/VTT export sound-end, crop/Fit/Fill/mask journeys, speed curves/keyframes/freeze/reverse UI, EQ/ducking/NR panel journeys beyond the guards, missing-media recovery, backup/restore round-trip. Engine-level CI coverage stands; no PASS is claimed for these.

### Owner checks still open (unchanged)

Pinch/pan, trim handles, audible previews, voiceover record/playback, export cancel, NR listening. The production AAB remains blocked until these return PASS and release-blocking items above are closed.

---

## Addendum — 2026-12-10 (memory fix `d6b48133`, GIF, multi-select, 40 s export death)

**Source:** main `d6b4813391314eefc18fac08090646a7b28dc6f9` (PR #164 squash-merged; Bun CI 48557931436 SUCCESS, Mobile CI 48557931168 SUCCESS — all seven checks green on the merged main).
**QA3:** run 48563363206 SUCCESS; APK SHA-256 `2c9b69c84c7cfdfe8977e4f9a2aa013ac2ff2f0bda93e7b8f5df3a46ac801be4`; signer verified locally with apksigner (v2, CN=Cutlyra QA3, SHA-256 `13457361…e2f7cf`, matches the pinned digest). Installed in place with `adb install -r` (Success; `firstInstallTime=2026-11-18` unchanged; `lastUpdateTime` advanced to 19:44:43). All projects intact after install.
**Evidence:** `Downloads/cutlyra-qa-evidence-20261209/retest-d6b48133/` (APK download + `mem-retest-d6b48133.json`, `p3-preshot.png`) and `retest-aa68d1c7/` for the GIF export below.

### Memory retest on the fixed build (Project 3, same 20 s project, `install -r` in place)

Controlled same-project measurements (main + WebView renderer PSS, KB):

| State | Old build (`aa68d1c7`) | Fixed build (`d6b48133`) |
| --- | --- | --- |
| Fresh launch (home) | — | sum 314,059 (main 180,713, native heap 43,514, GL 8,836; renderer 133,346) |
| Project 3 open, idle | ~317k–350k | sum 427,233 (main 270,027, native 51,543; renderer 157,206) |
| After export, back in editor | main PSS spiked to **1,038,197**, native heap 162,280, still 1,028,873 on return | main PSS **211,025**, native heap **10,945**, GL 4,788; sum 291,778 |
| Home 20 s background | survived | sum 305,520 (main 209,617, native 1,109; renderer 95,903); process alive |
| Cycle 2 (reopen + export again) | — grows with each export | open sum 338,709 → after export sum 304,815 (main 220,739, native 10,898). No growth across cycles. |

Pre-install baseline on the old build (same session, just before `install -r`): main PSS 487,792 (GL 331,208) + renderer 133,811. After install and first launch the GL figure is 4,788–8,836 KB — the 331 MB GL retention did not survive the process restart, and post-export totals are lower on every measure than the old build's post-export state. No new LOW_MEMORY death was recorded during the fixed-build retest; the only new exit-info entries are the installer's own force-stop (19:44:43, `installPackageLI`) plus one renderer `ISOLATED NOT NEEDED` exit. Measurement file: `mem-retest-d6b48133.json`.

### GIF import + export — PASS

The Photo Picker surfaces the fixture under a distinct content description, `GIF taken on 09-Dec-2026 8:07 pm` (this is what earlier attempts missed by tapping the newest cells). Disposable Project 5 → Add clip → GIF cell → Done: clip `1000219067.gif` on the timeline at 00:02; copied media `5fd505e6…gif` (119,263 B, byte-equal to the fixture). Untouched export `Cutlyra-93b2e960-7b1c-469e-8fa7-7c1f44811be0.mp4` — ffprobe: HEVC 1600×720, 30/1 fps, duration 2.000 s, 1,570,467 B, SHA-256 `ba6f0d09084870192bcfbfb389f2796da21b4d3b3638e8514690b540c6e21214`. The sheet reported "Saved to Gallery — Movies/Cutlyra". (Export run on installed `aa68d1c7`; the code it exercises is unchanged by #164's post-export recycle.)

### Multi-select import — PASS (import side)

New project → Add clip → two video cells selected (picker showed count `2`) → Done: both clips on the timeline, total duration 00:40 (new Project 6). The export side of this project is **FAIL** — see the next section. No file was produced by the killed exports.

### RELEASE-BLOCKING DEFECT: 40 s export kills the app (SIGKILL) on the POCO

Exporting the 40 s two-clip Project 6 (untouched sheet: **720p selected, 30 fps selected, High quality selected** — screenshot `/tmp/p6-sheet.png`; the sheet notes that the two clips keep their own 29 fps) on the fixed build dies about 10–20 s in, every run: `dumpsys activity exit-info` records `reason=2 (SIGNALED) status=9` (SIGKILL) at `importance=100` (foreground — not LMK, not a background kill), `pss=0.93–0.94 GB, rss=0.91–0.92 GB`, three times in a row (19:49:48, 19:54:47, 19:59:43). The launcher returns, no output file appears, and the app must be relaunched (projects intact). Controls run the same evening to isolate it:

- Back at the project list does **not** exit the app (Capacitor `App.exitApp()` backgrounds it; pid survives) — so the kill is not a back-handler exit.
- The editor idle for 60 s with no input: survives (pid unchanged). The kill needs the export running.
- 20 s Project 3 exports on the same build succeed twice (above), each in ~6 s. The 40 s export's sheet warns that the two 29 fps clips keep their own frame rate (variable frame rate), which Project 3's single 25 fps clip also does without dying.

**Correction (2026-12-11): this section previously said "1080p default". The sheet was 720p / 30 fps / High, and the output geometry being encoded is 1600×720.**

The app's own cache (`files/`, `cache/`) holds no Media3 buffer files (5.2 MB total, all WebView), so the ~0.94 GB is in-process. `minifyEnabled false` in production makes this the shipped configuration. **This blocks the production AAB (Phase 7) until it is fixed and retested**; it is reproduced, not yet fixed. Do not raise the timeout or hide the failure — the fix must make a 40 s two-clip 720p export either complete or fail with a clean on-sheet error, never a silent process kill.

#### Isolation results (2026-12-10/11, disposable QA3 projects only)

- **Size-dependent, not duration- or codec-dependent.** The same Project 6 timeline saved completely at **480p** (`Cutlyra-d741741c…mp4`, 5,089,073 B, GL peaked 792 MB then drained to 3.4 MB) and died at **720p/24 fps** as well as 720p/30 fps.
- **Not the source media.** A single 20 s clip with identical bytes exports fine at 720p (`Cutlyra-70a906b6…mp4`, 592 frames to 20.429 s), and Project 3 (two different clips, ~20 s total) exports fine at 1600×720. Both projects export from the same 1200×544 proxy files that Project 6 uses; the three proxies pulled from the device are stream-identical (1200×544, 592 video frames, 961 audio packets).
- **Stall shape.** A streamed `logcat` capture from before the Export tap shows progress frozen at fraction 0.64 (~25.6 s of 41 s) while the MTK encoder's output stash climbs to its 400-entry ceiling (`pushToStash -- pending size`), GL memory rising 276 MB → 745 MB, and native heap falling. No `lowmemorykiller` line names the app; the killer is still unidentified. The hardware→software retry never runs because the process dies before media3 raises an exception.
- **Partial outputs.** Each killed run leaves a ~3.4–4.4 MB partial in `no_backup/exports/` (seven accumulated), because only a handled `ExportException` deletes them today.

#### Fix under test

PR #166 bounds the encoder in-flight frames with media3 1.11.0's `Transformer.Builder.experimentalSetMaxFramesInEncoder` (4 frames from 960 px long edge up, 16 for SD), makes cancellation terminal, and gives the export staging area explicit ownership (abandoned outputs removed when the next export starts). The physical acceptance run required by Mission 2 (720p ×3, 1080p ×3, Project 3 and single-clip controls) has **not** been performed yet; this document must not record the defect as fixed before it is.

### Still open after this addendum

Remaining Phase 4 journeys (template UI journeys beyond Romantic Memories, SRT/VTT file export end-to-end, crop/Fit/Fill/masks/chroma, speed ramps/keyframes/freeze/reverse, EQ/ducking/NR interactions, missing-media recovery, backup/restore round-trip, export-cancel with a long fixture) — the long-fixture cancel journey is blocked by the defect above. Owner checks unchanged (pinch/pan, trim handles, bundled-sound and voiceover listening, export cancel/retry, NR listening) — never measured by automation. 4K: still safe-refused on the POCO, not qualified.

### Production AAB

**NOT built.** Blocked by (a) the 40 s SIGKILL defect above, which must be fixed and retested on device, and (b) the six owner checks. `play-bundle.yml` is ready to dispatch from final main SHA (it gates on versionCode 2 / versionName 0.1.1, Play upload signing, 16 KB ELF alignment, model hash `921e4cf8…`, legal assets) once both clear. No upload without final owner authorization.


---

## Addendum — 2026-12-14 (final-SHA reconciliation, QA3 `a76dae0c` / `d47b1643`)

**Source:** main `d47b1643e519afe563c1ed1ef0279783a08107fa` (PR #175 squash-merged;
Mobile CI 49253309872 SUCCESS, Bun CI 49253309897 SUCCESS — seven checks green).
PR #175 fixes Freeze/Reverse refusing custody-relative source paths on device
(`Source media is not a local file: proxies/…`); new `resolveNativeSourceRawPath`
+ 5 unit tests. Physical retest pending install (below).

**QA3:** run 49303794121 from `d47b1643` SUCCESS; APK SHA-256
`c5cd18ba98a5f3918fd632cadfd2a4667539831c88dc6d186d04c6dbfe32c1fa`; package
`app.cutlyra.editor.qa3` 0.1.1/code 2; signer CN=Cutlyra QA3 SHA-256
`13457361f9f405147c8ada63de9c4ee876816383f403ffab9afd29324ce2f7cf` (apksigner
v2 verified on downloaded bytes); libs: only `libcutlyra_whisper.so`; caption
model `assets/models/ggml-tiny.en.bin` 77,704,715 B. **Install NOT done:** the
POCO lock screen (pattern) blocked automation 2026-12-14 evening; device-scoped
`adb install -r` must be run/herded after owner unlock. Installed build remains
`a76dae0c` (run 49138743890, SHA-256 `f50d5431…3283`, lastUpdateTime
2026-12-14 10:52:17, firstInstallTime 2026-11-18 preserved, 7 packages).

**Physical results on `a76dae0c`** (saved evidence outside repo:
`Downloads/cutlyra-qa-evidence-2026-12-13/export-acceptance-ba8c6291/RESULTS.txt`):

- Gates A–D1–D5 PASS (see consolidated checklist §3; D6 NOT RUN, storage rule).
- B7 crossfade PASS (`Cutlyra-9db53bde…`, decoded centre YAVG 126.984@64s →
  104.282@65s vs hard cut 124.578@64.5s → 104.287@65s). Method: Play to the
  boundary (playback-follow scrolls the strip) then tap the selection square.
- Framing Fit/Fill PASS (export pixels), Chroma key PASS (effect pixels),
  Captions PASS (SRT import; Bold Highlight chip; SRT/VTT export verified;
  burn-in pixel delta), Templates Reel Pop / Short Hook / Birthday Wish
  (PASS-WITH-NOTE, video-only by definition) / Travel Montage / Cinematic
  Intro PASS with probed MP4s.
- Minimal Slideshow: applied via UI (5 clips, timeline 00:14) but the export
  produced no new gallery file in the saved log (`tpl-minimal.log`:
  before == after) — re-export required; not recorded PASS.
  Update 2026-12-17: re-exported on QA3 `919b2b8b` (installed 2026-12-17)
  → PASS: `Cutlyra-066ae5a9…mp4`, 720x720, 14.200 s, 426 frames, validator
  PASS. Product Ad and the other four templates also PASS on `919b2b8b`;
  see `POCO_SESSION_AFTER_QA3_INSTALL_2026-12-16.md`.
- Freeze/Reverse on `a76dae0c`: DEFECT (custody-relative path refusal) — fixed
  by PR #175; retest on `d47b1643` pending.

**Still NOT RUN / owner-only:** 6 template exports (Minimal re-export,
Product Ad, Poetry Quote, Before & After, Daily Vlog, Celebration Montage);
speed ramps/keyframes; EQ/ducking/NR physical journeys; masks (no panel in
current tab set); animated-graphics motion; missing-media recovery;
long-media waveforms; accessibility (TalkBack) audit; %-crop export probe;
filmstrip physical screenshot proof. Owner session (pinch+lift-pan, both trim
handles, bundled-sound listening, voiceover record/playback, cancel+retry by
hand, NR A/B listening) NOT RUN.

**Production AAB:** NOT built. Blocked until the above are dispositioned, the
owner session is closed or deferred with evidence, and explicit owner
authorisation is given. No Play upload.
