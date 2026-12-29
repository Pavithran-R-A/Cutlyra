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

NOT verified on 16 KB YET on 2026-12-26: media import, timeline editing, preview, native
processing, transcription, export, reopen. The tap sequence used here landed back on the
projects screen because the 16 KB AVD is 1080x2340 rather than the 1080x2400 the script
assumed, so the editor was not reached before this session ended.
(All of these were completed on 2026-12-29 - see the closing section at the bottom.)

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

================================================================================
CLOSING RECORD - 2026-12-29: A12 customer journey COMPLETE on the 16 KB AVD
================================================================================
Read qa-evidence/ps16k-20261226/A12-20261229-JOURNEY.md first; it is the
authoritative record for this date. Summary:

  Environment : AVD cutlyra_ps16k, -memory 3072, cold boot, PAGE_SIZE 16384
                (re-asserted in the same shell as the journey), WebView
                com.google.android.webview 124.0.6367.219 (TrichromeLibrary
                636771938), app.cutlyra.editor 0.1.1 (versionCode 2) =
                production artifact 00e07e3e / sha256 d9d48756...0e7c79a.
  Journey     : PASS end to end -
                launch -> + New project -> Add clip -> DocumentsUI picker
                (sdk_gphone16k_x86_64 / Movies list view, tapped the file
                label ps16k-fixture.mp4) -> clip imported and selected
                (ps16k-fixture.mp4, 9.0s, selected; readout 00:00 / 00:08;
                Trim clip handles; Clip tools row) -> deselect -> playback to
                end (00:08 / 00:08; c2.goldfish.h264.decoder + AAudio in
                logcat) -> pause mid-clip at 00:01 / 00:08 -> select clip ->
                Split -> "ps16k-fixture.mp4 (left), 1.5s" +
                "ps16k-fixture.mp4 (right), 7.5s, selected" + Add transition
                -> Export sheet -> Quality Low -> Export video ->
                "Saved to Gallery - Movies/Cutlyra..." ->
                MediaStore _id=1000000022 Cutlyra-c25af845-....mp4 8916 ms
                720x720 _size 2,781,708 -> pulled a12-export.mp4 2,781,708 B
                -> ffprobe h264 720x720 yuv420p 30/1 266 frames + AAC 22050 Hz
                mono 191 frames, 8.866667 s, 2,509,811 bps, full ffmpeg null
                decode exit 0 -> after app death relaunched, Project 11
                reopened with both halves + Add transition and readout
                00:00 / 00:08.
  Driver      : assertion-driven; focused-window check before every action
                block, wait_for on live nodes, bounded timeouts, FAIL-*
                screenshot+hierarchy on timeout. Repo copy:
                scripts/qa/ps16k_journey.py (rewritten 2026-12-29).

  The Chromium MemoryInfra SIGTRAP did NOT go away at 3072 MB. This section
  supersedes every earlier "3 GB clean" / "no SIGTRAP observed" note below.

  Same cold-boot session, -memory 3072, three crashes with one signature:
    crash 1  pid 4241 tid 4333 MemoryInfra  uptime 38 s   cold-boot LMK storm
             (155 LMK kills); WebView sandboxed renderer pid 4314 tid 6514
             MemoryInfra SIGSEGV at the same instant
    crash 2  pid 7483 tid 7530 MemoryInfra  uptime 203 s  while idle at
             00:08 / 00:08 after playback; no LMK kill in the prior ~2 min,
             MemAvailable 2.07 GB 52 s later
    crash 3  pid 10288 tid 10332 MemoryInfra uptime 189 s  16 s AFTER export
             completed; export file already written and validated
  All three: "Fatal signal 5 (SIGTRAP), code 128 (SI_KERNEL), fault addr 0x0",
  17 frames all in TrichromeLibrary.apk!libmonochrome_64.so with identical pc
  offsets (#00 0x3edc194 ... #14 0x291fab9), rax 0x746e756f63666572
  ("refcount" ASCII), rip 0x7fbe92640194. No Cutlyra frame, no Cutlyra
  native library in any trace.

  Reading (keep the limits): a deterministic fault in WebView 124's
  MemoryInfra path reached ~3 minutes into a process lifetime (38 s in the
  cold-boot LMK storm), NOT a simple "out of memory at that instant" story,
  and NOT a Cutlyra code fault on this evidence. Unproven: WebView 124 bug vs
  16 KB-page interaction inside Chromium vs emulator software GL / memory
  history. Carried as an open environment risk in the A23 review; the 16 KB
  app readiness claim rests on install + native libs + full journey passing,
  not on WebView stability.

  Crash write-ups: crash-3072mb-20261229.txt (+ -raw, -logcat-slice),
  crash-3072mb-20261229-2nd.txt, crash-3072mb-20261229-3rd-window.txt,
  a12b-crashbuf-end.txt. Journey log: a12b-attempt3-log.txt,
  a12b-reopen-log.txt. Screens/hierarchies: a12b-01..14 (a12b-08 was not
  written; a12b-07 is the playback/end state from attempt 2). A failed
  attempt-3 launch is preserved as FAIL-attempt3.* (driver waited for
  Add clip; the reopened clip project exposes Add clip at 0,0 - fixed by
  testing on the clip label).
  Invalid runs: FAIL-editor_Close_project_.* is from 2026-12-26.
  The AVD was stopped with `adb emu kill` after the run; only POCO remained
  attached.
