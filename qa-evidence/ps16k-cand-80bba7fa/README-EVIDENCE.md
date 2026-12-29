# Emulator requalification - candidate `b7975bd5` from `80bba7fa`

Device: `emulator-5554`, AVD `cutlyra_ps16k`, `PAGE_SIZE=16384`, `MemTotal` 2,531,952 kB.
Install: `adb install -r app-release.apk` over the previous build, data preserved.
Provenance: `scripts/qa/verify_installed_build.py` reported
`installed sha256 b7975bd500795c17f5d33fca14d07e2a540d1847c33e33ee73980479473926ef`,
`source_commit 80bba7fa3a0a896720cc6bd266f8269f60104af1`, `source_dirty False`.

## A21 journey (all on the new candidate)

| Step | Evidence | Result |
| --- | --- | --- |
| Home after upgrade | `home3.xml` | 7 projects listed, `Project 12` new, all previous ones intact |
| Reopen a project | `reopen2.xml` | `ps16k-fixture.mp4 (left) 2.6s` + `(right) 6.4s`, `00:00 / 00:08` |
| Playback | `after-play.xml` | readout `00:00` -> `00:02`, toggle back to `Play` after pause |
| Mid-clip split | `after-split.xml` | one clip became `(left) 2.6s` + `(right) 6.4s` = 9.0 s total |
| Persistence | force-stop + relaunch -> `reopen2.xml` | both split clips still there, `0:08` on the home tile |
| Export (Low, 720p, 30 fps) | `after-export-start.png`, `post-export.png` | progress sheet 66% then "Saved to Gallery - Movies/Cutlyra" |
| Exported media | `export.mp4` (sha256 `bc6273f5...38ad`, 2,781,448 B) | h264 720x720 @ 30/1, 266 frames, 8.8667 s; AAC 8.8439 s; clean full decode; 0 black segments |
| Share | `share-chooser.png` | system chooser opened for the exported file (Photos, Bluetooth, Gmail, Chat, Drive); dismissed with Back, nothing sent |
| A04 | `home.xml` | 28 interactive nodes, `UNNAMED=0` |

## D-058 - SIGTRAP reproduced, cause identified

`crash-buffer.txt`: `Fatal signal 5 (SIGTRAP), code 128 (SI_KERNEL)` in
`pid 6206 (.cutlyra.editor), tid 6236 (MemoryInfra)` at `15:48:16`, which is the moment
`a05_talkback_stage.sh stage` attached TalkBack to the live app. All 17 backtrace frames
are in TrichromeLibrary `libmonochrome_64.so` (`BuildId 2fdf3a98...`); no Cutlyra frame
appears. `rax` = 0x746e756f63666572 = "refcount" ASCII, so it is a Chromium refcount
CHECK, not app logic.

Control runs: with TalkBack already attached the app launched (pid 8233), stayed up 30+ s,
and navigated Home -> `Project 12` -> both clips with **zero** crash lines.

Not committed here: `export.mp4` (2.7 MB) and the PNGs, to keep binaries out of history.
Local sha256:

```
bc6273f518a33dfa04c934adfa2939956cc8eb28f6eeb6fea61d4a80dea238ad  export.mp4
ba1c984835986805bbe116009e418ad1b052c4e398a1d02ae47e9b7ceba05231  after-export-start.png
67a97539f8c4bf7b3215581989f8b3f48cfe2fd323758e1f8330ac1a63c1d8f2  post-export.png
9c742f0c1e012472ff5f7e3cf562299781d67da63123f5b9492bdd20ef470521  share-chooser.png
360af16145c6fe97722b465f9f5241be4a1d52eea90f9c1f221c2a98f480834c  editor-state.png
```
