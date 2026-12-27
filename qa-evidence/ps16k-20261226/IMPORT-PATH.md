# 16 KB emulator: reaching the media import picker

Environment confirmed: `adb -s emulator-5554 shell getconf PAGE_SIZE` -> **16384**.
Host image `android-35;google_apis_ps16k;x86_64`, AVD `cutlyra_ps16k`.

## The picker differs by device

`Add clip` hands off to a SYSTEM picker, and which one you get depends on the device:

| device | resolved activity |
|---|---|
| POCO 22031116AI (Android 13) | `com.google.android.photopicker` (Photo Picker) |
| 16 KB emulator (API 35) | `com.android.documentsui.picker.PickActivity` (DocumentsUI) |

Earlier attempts stalled because they looked for DocumentsUI on the phone and for a
photo grid on the emulator. Both are correct on their own device.

## DocumentsUI path that works (emulator)

1. `Add clip` -> DocumentsUI opens on **Recent files**.
2. **Do not tap items in Recent.** They are Google-Photos-backed, so a tap opens
   `com.google.android.apps.photos` instead of returning a URI.
3. `Show roots` -> `sdk_gphone16k_x86_64` -> `Movies` (scroll down: Alarms,
   Android, Audiobooks, DCIM, Documents, ... Movies).
4. Switch to **List view** (grid view shows a whole-tile `Preview the file ...`
   node, whose tap is a preview action).
5. In list view tap the **file label** `ps16k-fixture.mp4` (left of the separate
   `Preview the file ...` button), which is the select action.

## Gotchas already hit

- `ImmersiveModeConfirmation` overlay intercepts the first tap after an immersive
  activity starts. Suppressed with
  `adb shell settings put secure immersive_mode_confirmations confirmed`.
- Force-stopping the app while the picker is open leaves the picker task to be
  restored on next launch, so a driver that assumes "launch -> project list" will
  act on the picker instead. Check the focused window before tapping.
- The editor needs longer than 10 s to show `Add clip` on this emulator after
  `+ New project`; poll for the node rather than sleeping a fixed time.

## Fixture

`/sdcard/Movies/ps16k-fixture.mp4` - 9 s, 720x720, h264 + AAC, 1,929,016 B,
contains synthesised speech. Pushed and media-scanned from the host.

## Status

Import not yet completed end-to-end on this environment. The navigation above is
verified step by step (each screen was reached and dumped); the final select is
the remaining step. A12 stays open.

## WebView native crash seen on this emulator (2026-12-27)

While driving the import, the app process died and the launcher came back.

    F libc : Fatal signal 5 (SIGTRAP), code 128 (SI_KERNEL), fault addr 0x0
             in tid 9094 (MemoryInfra), pid 9047 (.cutlyra.editor)
    crash  : -----BEGIN CRASHPAD MINIDUMP-----
    DEBUG  : #04..#09 pc ... /data/app/...TrichromeLibrary.apk!libmonochrome_64.so
    exit   : process=app.cutlyra.editor reason=5 (APP CRASH(NATIVE)) subreason=0

Classification on the evidence available:
  - The faulting thread is Chromium's `MemoryInfra` and every frame below it is
    in `libmonochrome_64.so`. No Cutlyra native library appears in the stack.
    This is a WebView (Chromium) crash, not a Cutlyra code defect.
  - It is INTERMITTENT: the identical flow (launch -> new project -> Add clip)
    succeeded on the immediately following attempt, and had also succeeded
    earlier in the day on this same AVD.
  - Environment: AVD `cutlyra_ps16k`, `hw.ramSize = 1536M`, MemTotal 2.5 GB,
    MemAvailable 1.5 GB, WebView `com.google.android.webview 124.0.6367.219`.
  - Not yet separated: whether this is 16 KB-page specific, a WebView 124 bug, or
    memory pressure on a 1.5 GB AVD. Ruling out the last one needs a larger
    `-memory` setting, which is a cheap retry, not a code change.

Do NOT file this as a Cutlyra defect without that separation. Tracked here, not
in the defect ledger, for exactly that reason.

## Driver note

The automation drifted into the `More options` popup ("Sort by...", "Select all",
"Show hidden files") when a tap missed `Show roots`. Assert the focused window is
still `documentsui` and the expected drawer node exists before each tap; the
picker is easy to steer wrong with blind coordinates.

## SIGTRAP: controlled-run results so far (2026-12-27)

Original failure preserved verbatim in `crash-before-ram-increase.txt`, captured
BEFORE any environment change (115 lines, AVD `hw.ramSize = 1536M`,
WebView 124.0.6367.219).

Run 1 - 1536 MB (as configured): SIGTRAP in Chromium `MemoryInfra`,
`reason=5 (APP CRASH(NATIVE))`, stack entirely in `libmonochrome_64.so`.
Seen once; the same flow then succeeded twice on the same AVD.

Run 2 - 3072 MB (`-memory 3072`, same AVD, same image, PAGE_SIZE still 16384,
MemTotal now 3,048,048 kB): crash buffer stayed empty across the launch /
new-project / Add-clip / picker flow, and a cold `am start -W` completed with
`Status: ok` and a live pid. No SIGTRAP observed.

Direction of evidence: consistent with memory pressure on the 1.5 GB AVD rather
than a 16 KB page-size incompatibility. NOT proven - the 1.5 GB failure was
intermittent, so "it did not recur at 3 GB" is weak evidence on its own. A fair
test needs N repeated full-flow trials at each memory size and a failure count,
which is not yet run.

What is NOT in question:
  - The 16 KB runtime itself is fine for Cutlyra: `getconf PAGE_SIZE` = 16384 and
    the app launches, renders and creates projects on it.
  - The faulting frames are Chromium's, not Cutlyra's.

Keep the AVD at 3072 MB for the remainder of A12; that is also the config the
crash did not appear under.
