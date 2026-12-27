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
