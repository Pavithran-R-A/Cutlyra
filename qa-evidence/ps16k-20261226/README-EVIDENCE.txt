16 KB page-size runtime qualification — 2026-12-26
==================================================
Environment : emulator-5554, AVD cutlyra_ps16k,
              system-images;android-35;google_apis_ps16k;x86_64 (3.8 GB, downloaded
              from sdkmanager on this Windows x86_64 host — NOT an arm64 host, which
              is what an earlier report wrongly claimed was required)
              Android 15 / SDK 35, kernel 6.6.50-android15-8
              emulator 36.6.11.0, -gpu swiftshader_indirect, cold boot

The environment is real, proven twice:
    adb -s emulator-5554 shell getconf PAGE_SIZE -> 16384
    adb -s emulator-5554 shell getconf PAGESIZE  -> 16384

Candidate   : production artifact cutlyra-0.1.1-00e07e3e.apk
              sha256 d9d4875658ad48a193381f95663f2d909037607e792de24d08da9edca0e7c79a
              package app.cutlyra.editor, versionCode 2 / 0.1.1
              Installed over adb on the 16 KB image: Success.

Verified so far
  - install succeeds on a 16 KB device (the APK's uncompressed libs are 0x4000-aligned)
  - launch: FirstRunActivity renders, then the projects screen
  - no page-size faults anywhere in logcat ("page size", "16 kb", "misaligned", "ELF": 0 hits)
  - the app never appears in the crash buffer (grep -c "app.cutlyra" on -b crash = 0)

Platform crash seen, NOT ours
  com.google.android.gms.persistent, FATAL EXCEPTION in ReferenceQueueDaemon:
  NullPointerException at java.lang.ref.ReferenceQueue.enqueuePending. That is Play
  Services on the ps16k image, a different process from app.cutlyra.editor, and it is
  recorded here rather than silently ignored so nobody later misreads it as ours.

NOT verified on 16 KB yet: media import, timeline editing, preview, native processing,
transcription, export, reopen. The tap sequence used here landed back on the projects
screen because the 16 KB AVD is 1080x2340 rather than the 1080x2400 the script assumed,
so the editor was not reached before this session ended.

Files: 01-first-run.png, 01-ui.xml, 02-editor.png, 02-ui.xml (projects), 03-ui.xml.

--- 16 KB journey automation, checkpoint 2026-12-26 ---
Driver: scripts/qa/ps16k_journey.py — selector-based (text/content-desc/class +
element bounds), no absolute coordinates, asserts state after each step and
writes FAIL-<step>.png/.xml evidence on timeout.

Proven on the 16 KB AVD (PAGE_SIZE re-asserted 16384 at the start of every run):
  PASS  launch -> projects screen
  PASS  create project -> editor open
  NOW   "Add clip" opens Android DocumentsUI (com.android.documentsui
        PickActivity), not the photo picker, and its "Recent" view says
        "No items" — the pushed fixture at /sdcard/Movies is not listed there.

EXACT NEXT ACTION: in the driver, after Add clip, drive DocumentsUI instead of
the photo picker: tap 'Show roots' -> 'Movies' -> select ps16k-fixture.mp4
(the hierarchy above is FAIL-picker.xml, which shows those exact labels), then
continue with clip assert -> split -> play -> export -> pull+ffprobe -> reopen.
No environment work is needed; the AVD, the artifact and the fixture are all in
place.
