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
state, no sideloaded fixtures into project storage. Two OS-level exceptions are
recorded explicitly: the viewer/share-sheet probes (a21b-11..13) were started
with adb `am start` intents because the owner's MIUI App Lock guards every
viewer app; the app itself was never driven by intents.

MATRIX
  create project ............... PASS  "+ New project" produced Project 5/6
  import media ................. PASS  system Photo Picker -> "Video taken ...
                                        with duration 00:06" -> Done; timeline
                                        showed 00:00 / 00:06 and the clip name
  edit (split) ................. PASS  (2026-12-29 follow-up, a21b-05..10)
                                        Split at the very start of a clip is
                                        correctly refused (no-op, one clip). On
                                        the restored copy, played to
                                        00:05 / 00:06, paused, tapped empty
                                        timeline space to deselect, tapped the
                                        clip (ToggleButton) -> clip action row
                                        Split / Delete / Duplicate / Select /
                                        Cut gaps / Edit -> Split.
                                        Timeline then showed
                                        "1000219730.mp4 (right)" "0.6s, selected"
                                        plus "Add transition" at the ~5.4 s
                                        boundary (a21b-07). After Close project
                                        -> force-stop -> relaunch -> reopen:
                                        start shows "1000219730.mp4 (left)"
                                        "5.4s" + "Deep Pulse" "1.5s",
                                        00:00 / 00:06; playing to the end shows
                                        "1000219730.mp4 (right)" "0.6s" +
                                        "Add transition" at 00:06 / 00:06
                                        (a21b-09) -> both halves persisted
  playback ..................... PASS  Play advanced the timeline readout
                                        00:00 -> 00:02 -> 00:06 and stopped at
                                        the end, with the toggle returning to
                                        "Play". The earlier NOT VERIFIED was a
                                        sampling artefact: a 6 s clip finishes
                                        between 1.2 s polls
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
  backup ....................... PASS  Backup & restore -> Project 5 -> Back up
                                        -> SAF save to Downloads. Archive
                                        "Project 5 backup 2026-12-29.cutlyra-backup",
                                        1,055,376 B, pulled and validated:
                                        5 entries (project.json 49,625 B,
                                        proxy.mp4 1,406,751 B, proxy.wav,
                                        source.wav, manifest.json 1,520 B),
                                        zipfile.testzip() clean. UI confirmed
                                        '"Project 5 backup 2026-12-29.cutlyra-backup" saved.'
  restore ...................... PASS  (2026-12-29 follow-up, a21b-01..10)
                                        Restore archive... -> SAF picker ->
                                        selected the archive. Project list then
                                        shows 8 tiles: restored copy top-left
                                        "0:06 Project 5 29/12/2026", original
                                        top-right "0:06 Project 5". Opened the
                                        restored copy (a21b-02): 00:00 / 00:06,
                                        preview renders the color-bar clip,
                                        timeline shows "1000219730.mp4" "6.0s"
                                        + "Deep Pulse" "1.5s" - matching the
                                        backup manifest (project id
                                        a8d434cc-8cef-4b74-9b9f-70a1c6ddfe56,
                                        project.json sha256 2cda7021...,
                                        media 1000219730.mp4 320x240 6 s fps 5,
                                        Deep Pulse wavs). Playback advanced
                                        00:04 -> 00:06 and ended at
                                        00:06 / 00:06 with the toggle back to
                                        Play (a21b-03). Reopened the original
                                        top-right Project 5 afterwards: still
                                        single clip "1000219730.mp4" "6.0s" +
                                        "Deep Pulse" "1.5s" (a21b-04), and again
                                        after the split work on the restored
                                        copy (a21b-10) -> original unchanged
  sharing ..................... PASS with caveat (a21b-11..13)
                                        Cutlyra has no in-app share control; its
                                        export-complete message says "Saved to
                                        Gallery - Movies/Cutlyra. Open Photos or
                                        Gallery to play or share your video."
                                        The exported MediaStore item is
                                        _id=1000219757
                                        Cutlyra-1310725e-2479-4149-9fea-cebfc48547e2.mp4
                                        in Movies/Cutlyra/, duration 6024 ms,
                                        640x480 (the validated a21-export.mp4).
                                        Tapping an "Open with" target and the
                                        Photos / File Explorer / Video Player /
                                        Gallery external-view routes all land on
                                        the owner's MIUI App Lock
                                        (com.miui.securitycenter/
                                        com.miui.applicationlock.
                                        ConfirmAccessControl, FLAG_SECURE - the
                                        a21b-12-*.png screencaps are 0 bytes for
                                        that reason; the *.xml dumps are kept).
                                        The lock was backed out with Back each
                                        time and no pattern was attempted.
                                        The system share sheet was then invoked
                                        directly on the exported item:
                                          am start -a android.intent.action.SEND
                                            -t video/mp4
                                            --eu android.intent.extra.STREAM
                                              content://media/external/video/media/1000219757
                                            --grant-read-uri-permission
                                            -f 0x10000000
                                        -> android/com.android.internal.app.
                                        MiuiResolverActivity, titled "Share",
                                        targets: Quick Share, File Explorer,
                                        Save to TeraBox, Video Player, Upload to
                                        Photos, Add to chat, Add to Maps,
                                        Bluetooth, Remember my choice, Cancel
                                        (a21b-13-share-sheet.png/.xml). Cancelled
                                        with Back without choosing any target:
                                        no contact, app or service received the
                                        video; nothing left the phone. Focus
                                        returned to app.cutlyra.editor.rc3/
                                        .MainActivity. The only resolver task in
                                        recents is visible=false sz=0.
                                        Caveat: the OS-side share path (exported
                                        URI + system share sheet) is verified,
                                        but a share from inside Photos/Gallery
                                        could not be exercised because the
                                        owner's App Lock guards those apps.

DATA SAFETY
  All eight project tiles present after the run: the owner's four (Project 1
  x2, Project 2, Project 3) plus QA Project 4, 5, 6 and the restored copy of
  Project 5. Nothing was deleted and no personal media was touched. The older
  differently-signed app.cutlyra.editor 0.1.0 was never installed over or
  uninstalled. Export-added MediaStore rows: gallery 178 -> 179 (a21-export.mp4,
  _id=1000219757); nothing else written. No share target was selected.

DEFECTS
  None reproducible in this session. Two automation mis-taps (Split landing on
  the Audio panel toggle, and a stale-coordinate tap) were driver errors, not
  product faults - the app stayed alive with a clean crash buffer throughout
  (logcat -b crash count for the package: 0).

NOT CLOSED
  A21 is complete for the customer journey on the qualified candidate
  (create, import, playback, mid-clip split, persistence after force-stop,
  export, backup, restore, system-share-sheet presentation).
  Residual caveats, not product defects:
    - Sharing was verified at the OS share-sheet boundary only; the in-gallery
      route named by the export-complete copy is behind the owner's MIUI App
      Lock on this phone and was not exercised. Nothing was sent anywhere.
    - The a21b-12-*.png screenshots are 0 bytes because the App Lock screen is
      FLAG_SECURE; the matching *.xml dumps show the lock text.

ARTEFACTS
  a21-export.mp4                     exported video (validated)
  project5-backup.cutlyra-backup     the backup archive (validated)
  a21b-01..04                        project list, restored copy open + playback,
                                     original open (a21b-01..04)
  a21b-05..07                        paused at 00:05, clip selected (clip action
                                     row), after Split (right clip 0.6s)
  a21b-08..10                        project list, reopened after force-stop at
                                     end showing both halves, original unchanged
  a21b-11..13                        VIEW resolver, App Lock dumps (0-byte png),
                                     system share sheet (a21b-13)
