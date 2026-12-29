# Emulator requalification - candidate `4624e359` from `74bbfc8f`

Device `emulator-5554` (AVD `cutlyra_ps16k`, `PAGE_SIZE=16384`). Installed with
`adb install -r` over the previous build, **data preserved**; provenance verified:
installed sha256 `4624e359f02306ae9691cafcb5694294d40c7bd0b152da3f80d9a524c3ad692d`,
`source_commit 74bbfc8f...`, `source_dirty False`.

## A04 - PASS

Editor with a clip selected and both trim handles present: **22 interactive nodes,
`UNNAMED=0`** (`editor.xml`). Home: 16/0 (`home.xml`).

Under TalkBack (`tb.xml`) the analyzer counts **1** unnamed node. It is the WebView host
container itself - `class=android.view.View`, package `app.cutlyra.editor`, full-screen
bounds `[0,136][1080,2276]`, no resource id. It is not an app control: every labelled
control on screen has a name, and the node does not exist when TalkBack is off.

## A21 - delete path, persistence, media reference guard

| Step | Evidence | Result |
| --- | --- | --- |
| Upgrade install | `home.xml` | 9 projects preserved across the install |
| Open a project | `editor.xml` | `(left) 2.6s` + `(right) 6.4s` intact |
| Delete a QA project (`Project 10`) | `dialog.xml`, `after-del.xml` | confirmation dialog, then the tile is gone; the other eight remain |
| Live project media after the delete | `p12afterdel.xml` | `Project 12` still plays both clips - the reference guard did not clear media another project uses |
| Second delete (repeat) | `after-del.xml` | no false failure, no error toast |
| Restart | `restart.xml` | deleted project does **not** come back; `Project 12`/`11` still `0:08` |
| Crash lines throughout | `logcat -b crash` | **0** |

This is the D-059 path end to end: the pause barrier is taken for the record write, the
media scan and the clear, and the list stays consistent across a force-stop.

## A05 - staged, not listened

`scripts/qa/a05_talkback_stage.sh stage` snapshots the accessibility settings, attaches
TalkBack, verifies it through `dumpsys accessibility`, then launches the app **after**
the attach (the D-058 mitigation). With the fix to the script's launch step
(`MainActivity` is not exported, so `am start -n` is refused - it now uses the launcher
intent), the staged session ran **25 s with zero crashes** (`a05b/`). The restore half
returned the device to `enabled_accessibility_services=null`, `accessibility_enabled=0`
(the pre-session snapshot `a05/accessibility-snapshot.env`), verified afterwards.

Not listened: the emulator runs with `-no-audio`, and the phone cannot install.
