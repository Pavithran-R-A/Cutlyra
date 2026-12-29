# POCO phone session - candidate `629ccd35` from `f750b60b`

Device `CIUWEMJBPBDUWC7D` (POCO 22031116AI, Android 13). Package `app.cutlyra.editor.rc3`,
installed with `adb install -r` **over the existing QA variant, data preserved**, once the
owner enabled Developer options -> Install via USB.

Provenance verified device-side: installed sha256
`629ccd35486a5445f96387e32437cfc5148d122c6ef2de9646aa2e6fcd24b706`,
`source_commit f750b60b...`, `source_dirty False`.

## A04 - PASS on hardware

| State | Interactive nodes | Unnamed |
| --- | --- | --- |
| Editor, no clip selected | 20 | **0** |
| Editor, clip selected + both trim handles | 28 | **0** |

`editor.xml`, `clipsel.xml`. Trim handles announce `Trim clip start` / `Trim clip end`;
`aria-valuetext` carries the numeric value (TalkBack reads it, `uiautomator` does not show
it as content-desc).

## A21 - PASS on hardware

| Step | Evidence | Result |
| --- | --- | --- |
| Launch after upgrade install | `home.xml` | owner projects intact: `Project 4` 0:11, `Project 5` 0:06 (both copies), `Project 6` 0:00, `Project 3` 20:00 |
| Open QA project | `editor.xml` | `1000219730.mp4 6.0s` + `Deep Pulse 1.5s` audio, `00:00 / 00:06` |
| Playback | `afterplay.xml` | `00:00` -> `00:02`, toggle back to Play |
| Mid-clip split | `aftersplit.xml` | `(left) 2.4s` + `(right) 3.6s` = 6.0 s |
| Export (Low, 480p, 24 fps) | `export.mp4` | h264 640x480 @ 5 fps, **30 frames, 6.000 s**; AAC 6.024 s / 261 frames; clean full decode; 1,307,384 B |
| Persistence | force-stop + relaunch -> `p5.xml` | both split clips still present, `00:00 / 00:06` |
| Share | `share.xml` | system chooser for the exported file: Quick Share, File Explorer, TeraBox, Video Player, Upload to Photos, Add to chat, Add to Maps; dismissed with Back, nothing sent |
| Crash lines throughout | `logcat -b crash` | **0** |

Owner projects were not modified: `Project 4` was opened read-only once (wrong tile during
a re-sorted list) and closed without an edit.

## A05 - staged on the phone, ready to listen

`enabled_accessibility_services=com.google.android.marvin.talkback/...TalkBackService`,
`accessibility_enabled=1`, TalkBack confirmed attached through `dumpsys accessibility`
(2 entries), app on the home list, **0 crash lines** during and after the attach.

Snapshot for the restore: `a05/accessibility-snapshot.env`.

Restore when the session is over:

```
bash scripts/qa/a05_talkback_stage.sh restore --serial CIUWEMJBPBDUWC7D \
  --from qa-evidence/poco-f750b60b/a05/accessibility-snapshot.env
```
