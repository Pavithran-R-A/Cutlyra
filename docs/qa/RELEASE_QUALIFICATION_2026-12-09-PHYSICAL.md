# Physical qualification on POCO — 2026-12-09

**Tested source:** `abdb7a16503f12195cf1828237d1631a1721ef23` (QA3 run 48290476633)
**APK:** `app-qa3.apk`, SHA-256 `739e6d05426320baceb9a7d4287e7cfbd267c31308e8bd7fa70909ffcaadb01e`, artifact 16276453496
**Signer:** CN=Cutlyra QA3, SHA-256 `13457361f9f405147c8ada63de9c4ee876816383f403ffab9afd29324ce2f7cf` (apksigner-verified on the downloaded bytes before install)
**Device:** `CIUWEMJBPBDUWC7D`, model `22031116AI` (POCO M4 Pro 5G), Android 13 (SDK 33), `arm64-v8a`, 1080×2400 @440dpi. Battery 52%→54% USB-powered during tests, temp 29.5°C→34.6°C. /data 8.6 GB free of 49.8 GB.
**Install:** `adb install -r` only. Success. `firstInstallTime=2026-11-18` unchanged → in-place update. All 7 Cutlyra packages still listed (`app.cutlyra.editor` v0.1.0 untouched, qa, qa2, qa3, rc, rc2, qa.test).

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
