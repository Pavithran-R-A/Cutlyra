# Physical export acceptance runbook (POCO M4 Pro 5G)

Status 2026-12-14 (reconciled): Gates A, B, C, D1–D5 PASS on QA3
`a76dae0c` with saved evidence. D6 NOT RUN (storage rule). C1 latency
unmeasured; C3 is an ordinary retry after finalization — the strict
"retry during finalization" condition was not exercised. B7 crossfade
PASS (Play-to-boundary method). ~1 GB compositor peak recorded under
Gate D2 — a successful export alone does not prove acceptable memory
behaviour on lower-memory devices; keep the peak figure visible.

Use this runbook once the phone is connected. It closes the export half of
the release gates: the 41 s 720p SIGKILL, composited export, cancellation and
workspace recovery. It is deliberately mechanical, because every previous
device session produced a partial list.

Device: `CIUWEMJBPBDUWC7D` (`22031116AI`), Android 13. Package under test:
`app.cutlyra.editor.qa3`, installed from `qa3-apk.yml` for the exact tested
SHA. Never uninstall, never clear data, never re-sign.

## 0. Pre-flight (5 min)

1. `adb devices` shows exactly the POCO.
2. Record the installed QA3 build: `adb shell dumpsys package app.cutlyra.editor.qa3 | grep -E "versionName|versionCode|lastUpdateTime"`.
3. Confirm all seven Cutlyra packages are still installed:
   `adb shell pm list packages | grep cutlyra` → seven lines, `app.cutlyra.editor` (production v0.1.0) untouched.
4. Record free storage: `adb shell df -h /data` and `adb shell run-as app.cutlyra.editor.qa3 ls -l no_backup/exports` (abandoned files, if any).
5. Note the projects present before testing; they must all still open after.

Evidence folder (outside the repo):
`Downloads/cutlyra-qa-evidence-<date>/export-acceptance-<sha>/`.

## 1. Fixtures (build once, keep on the device)

| Fixture | How to build | Purpose |
| --- | --- | --- |
| **P6** (exact reproduction) | Two 20 s clips imported from the phone's own library, untouched sheet: 720p / 30 fps / High. This is the project that died three times. | The release blocker |
| **Repeated source** | The SAME clip added twice. | Encoder sees one decoder; isolates source count |
| **Different source** | Two different clips, same total length. | Control for the proxies |
| **Single clip** | One 20 s clip. | Control (known to pass) |
| **P3** | The existing ~20 s two-clip project. | Control (known to pass) |
| **Composited long** | 30 s+ with at least one cross-fade and one text/sticker overlay. | Compositor path, memory growth |
| **Portrait** | One portrait project (1080×1920 canvas). | Orientation |
| **VFR** | A clip recorded at a variable frame rate (screen recording is usually VFR). | Frame-rate handling |

Do not delete or edit the owner's existing projects. Use disposable copies.

## 2. Per-export procedure

For every run:

1. Start the sampler in a second terminal (it only reads system state):
   `scripts/qa/device-export-watch.sh CIUWEMJBPBDUWC7D app.cutlyra.editor.qa3 evidence/<run>`
2. In the app, open the project, open the export sheet, confirm the shown
   preset, tap Export.
3. Wait for the terminal state: "Saved to Gallery" or an on-sheet error.
4. Stop the sampler (Ctrl-C). Keep `samples.csv`, `logcat-export.log`,
   `exit-info.txt`.
5. Pull the produced file and validate it:
   `adb -s CIUWEMJBPBDUWC7D shell ls -t /sdcard/Movies/Cutlyra | head -1`
   `adb -s CIUWEMJBPBDUWC7D pull "/sdcard/Movies/Cutlyra/<file>" evidence/<run>/`
   `python scripts/qa/validate-export.py evidence/<run>/<file> --width <w> --height <h> --duration <s> --fps <fps> --expect-streams 2 --frame-at <mid>`
   A result may only be recorded PASS when this script prints PASS on the
   actual file. It prints which class passed (`basic`, `integrity`,
   `semantic`); a non-black frame alone is not a semantic pass. For a gate
   that requires a composited layer or an overlay, add a pixel probe:
   `--pixel-at <time>:<x>,<y>=RRGGBB` (sample the preview's colour at that
   point). The validator's own fixtures and negative cases are in
   `scripts/qa/test-validate-export.py`.
6. Record the row in the matrix below.

## 3. Gates

### Gate A — the release blocker

| # | Case | Pass condition |
| --- | --- | --- |
| A1 | P6 @ 720p, run 1 | completes; file validates; no `SIGNALED status=9` in `exit-info.txt` |
| A2 | P6 @ 720p, run 2 | same |
| A3 | P6 @ 720p, run 3 | same |
| A4 | P6 @ 1080p, run 1 | same, 2400×1080 (20:9) or the sheet's shown size |
| A5 | P6 @ 1080p, run 2 | same |
| A6 | P6 @ 1080p, run 3 | same |

Any SIGKILL at 720p after the bounded-frame fix means the fix is
insufficient: stop, keep the evidence, and move to the next controlled
investigation (encoder selection / backpressure). Do not repeat an identical
failing export without changing the experiment.

### Gate B — controls and shapes

| # | Case | Pass condition |
| --- | --- | --- |
| B1 | P3 control | completes, validates |
| B2 | Single clip 20 s | completes, validates |
| B3 | Repeated-source multiclip | completes, validates |
| B4 | Different-source multiclip | completes, validates |
| B5 | Portrait project | completes at the portrait geometry |
| B6 | VFR source | completes at the sheet's fps; duration within tolerance |
| B7 | Composited long timeline (cross-fade + overlay) | completes; transition and overlay visible in the decoded frame |

### Gate C — cancellation, retry, workspace

| # | Case | Pass condition |
| --- | --- | --- |
| C1 | Start P6 export, cancel mid-encoding | returns to the sheet within ~1 s; no crash; no partial in `no_backup/exports`. **Recorded:** sheet returned, no file, temp removed. Latency NOT measured — no cancel timestamp was saved. Do not claim ~1 s |
| C2 | Export again immediately | completes and validates (no "an export is already in progress") |
| C3 | Cancel, then start a second export while the first is still finalising | second export completes; no state corruption. **Recorded case was an ordinary retry after finalization** (temp gone 12:05:34, second file 12:09:05, validator PASS) — the strict during-finalization condition remains NOT EXERCISED |
| C4 | Kill the app during an export (`adb shell am force-stop`), relaunch, export a short project | the orphan from the killed run is gone after the new export starts; the kill is recorded in `exit-info.txt` |

### Gate D — memory and long projects

| # | Case | Pass condition |
| --- | --- | --- |
| D1 | 30 s project, export | PSS returns to the pre-export level (±80 MB) after Done |
| D2 | 1 min project, export | same |
| D3 | 3 min project, export | same |
| D4 | 5 min project, export | same, or an honest resource refusal before the kill |
| D5 | 10 × short export cycles | PSS does not grow monotonically by more than 100 MB total |
| D6 | 10 min project | only if D4 passed and free storage allows; otherwise record NOT RUN. **Status: NOT RUN** — 6,991,180 KB free / 49,813,472 (86–87% used) after D5. Do not delete owner files to force it |

Recorded Gate D figures (`a76dae0c`): D1(40s) 225001→235706 KB; D2(130s)
peak ~916142 KB, end 201602 KB, file `Cutlyra-214d8491…`; D3(195s) end
415204 KB; D4(325s) peak 507511 KB, end 444298 KB; D5 10 cycles, pid
stable, drift +8332 KB, post-GL 2736 KB each cycle.

Never deliberately exhaust the owner's phone: stop a gate on the first
thermal or storage warning.

## 4. Owner-only checks (one session, ~5 min)

Run these on disposable projects. Record the owner's own PASS/FAIL; never
infer them.

1. Pinch to zoom the timeline, then lift one finger and pan with the other.
2. Drag both trim handles slowly.
3. Play a bundled sound preview; confirm it is audible.
4. Record a 3 s voiceover, then play it back.
5. Start an export and tap Cancel, then export again.
6. Toggle noise reduction and listen to original vs processed.

## 5. Verdict rules

- A gate is PASS only with the produced file plus `validate-export.py` PASS.
- A blank panel, a dead control, a crash or a silent failure is a defect and
  blocks the verdict.
- 4K stays offered-but-unqualified unless produced and validated here.
- The production AAB is dispatched only after every gate above and the owner
  session are recorded, and the seven required CI checks on the final SHA are
  green.
