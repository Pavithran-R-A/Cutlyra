A21 customer journey - POCO hardware, qualified candidate
==========================================================
Date      : 2026-12-27/29 (device clock advanced during the session)
Device    : POCO 22031116AI (CIUWEMJBPBDUWC7D), Android 13
Candidate : app.cutlyra.editor.rc3, installed sha256
            0c9de27cb57faa3e4fa69ab1cf1af01cbc38548e1dc7d789720cd0d1e3ac9734
            (built from 0e5ff31c; Play upload signer 9001715e...e6bcda)
            Provenance re-verified with scripts/qa/verify_installed_build.py
            immediately before the run.

Run through the customer-facing UI only. No adb-injected taps into app-private
state, no sideloaded fixtures into project storage.

MATRIX
  create project ............... PASS  "+ New project" produced Project 5/6
  import media ................. PASS  system Photo Picker -> "Video taken ...
                                        with duration 00:06" -> Done; timeline
                                        showed 00:00 / 00:06 and the clip name
  edit (split) ................. PASS with a caveat: with the playhead at 00:00
                                        Split is a no-op (still one clip, still
                                        00:00 / 00:06). Splitting at the very
                                        start of a clip is correctly refused,
                                        but this run did NOT demonstrate a
                                        successful split at a mid-clip playhead
  playback ..................... NOT VERIFIED  tapping Play and Next frame did
                                        not advance the timecode in this run;
                                        no audio was heard by the automation and
                                        playback is not claimed
  export ....................... PASS  Export -> Low -> Export video; Gallery
                                        178 -> 179; file pulled and validated:
                                        h264 640x480 @ 5/1, 30 frames, AAC
                                        44.1 kHz 261 frames, 6.024104 s,
                                        1,307,384 B, full decode clean
                                        (a21-export.mp4 in this directory)
  persistence .................. PASS  after force-stops and reopening the app,
                                        the project list still shows
                                        "0:06 Project 5" and reopening it
                                        restores 00:00 / 00:06 with its clip
  backup & restore ............ NOT RUN  the "Backup & restore" entry point was
                                        located on the project list; the flow was
                                        not exercised in this session
  sharing ..................... NOT RUN  no share flow exercised

DATA SAFETY
  All six projects present on the device after the run: the owner's four
  (Project 1 x2, Project 2, Project 3) plus QA Project 4, 5, 6. Nothing was
  deleted and no personal media was touched. The older differently-signed
  app.cutlyra.editor 0.1.0 was never installed over or uninstalled.

DEFECTS
  None reproducible in this session. Two automation mis-taps (Split landing on
  the Audio panel toggle, and a stale-coordinate tap) were driver errors, not
  product faults - the app stayed alive with a clean crash buffer throughout
  (logcat -b crash count for the package: 0).

NOT CLOSED
  A21 is NOT fully closed: playback and backup/restore remain unverified.
