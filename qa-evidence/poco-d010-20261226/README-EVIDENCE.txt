D-010 physical low-storage refusal — attempt 2026-12-26 (NOT RUN, blocked on test setup)
========================================================================================
Link      : wireless ADB 192.168.0.102:41553 (POCO 22031116AI), reachable, shell ok
Candidate : app.cutlyra.editor.rc3 installed 15:02:12, sha256 3fd4e5bd..., web bundle
            e34d9798, signer 9001715e...e6bcda
Free space: 3157 MB before, 3156 MB after
Gallery   : 176 files before, 176 after (nothing partial was published)

What the run showed
  - the project opened and the timeline clip was selected
  - "Duplicate" was issued, but the timecode still read 00:00 / 10:00 afterwards, so
    the project was NOT lengthened and the export never asked for more space than
    is free. With a 10-minute project at the default preset the preflight estimate
    is far under 3 GB, so no refusal was expected and none occurred.
  - RESULT: FAIL, meaning "the test did not create the condition", not "the app is
    broken". Nothing was written and no storage was consumed (3157 -> 3156 MB).

Exact next action
  Make the project long enough that the production estimate
  ((bitrate + 192 kbps) * duration + 64 MiB) exceeds the ~3.1 GB free: duplicate the
  clip until the timecode reads 20:00 or more (2 x 10:00 at the 20 Mbps Very High
  preset is already ~3.03 GB, over the current free space), then export at that
  preset and assert the refusal message, zero new gallery files, and a successful
  normal export afterwards.
  The driver is scripts/qa/d010_physical.py; it already has the abort reserve
  (500 MB) and the gallery-count check, and it needs the duplicate step to verify
  the timecode actually changed before continuing.

JVM + instrumentation evidence for the same preflight remains valid and unchanged:
ExportStoragePreflightTest and the D-025 archive tests.

--- second attempt, USB with the new cable (2026-12-26) ---
Link     : USB CIUWEMJBPBDUWC7D, `device`, works with the replacement cable
Free     : 3167 MB parsed correctly from `df -k /data/user/0`
Threshold: refusal needs duration > 1227 s (20.4 min) at 20 Mbps
Target   : 1827 s (30.4 min), i.e. two more 10-minute imports

Blocker found, precisely: with a clip already on the timeline the "Add clip"
button reports bounds [0,0][0,0] - it is positioned past the last clip
(`left = edgePadding + mainTrackEnd + 8`) and is off-screen, so a tap does
nothing. Horizontal swipes at y=1660 did not bring it into view, which suggests
the swipe is landing on the ruler rather than the track's scroll container.

Next executable step: scroll the track container itself (or use the clip action
row's Duplicate with an assertion that the timecode changes) until the timecode
reads 30:00, then continue: export sheet -> Very High -> Export -> assert the
refusal message, zero new gallery files, and a successful normal export after.

Status: NOT RUN for D-010. The environment and the arithmetic are now correct;
only the timeline-extension step is unsolved.

=== THIRD ATTEMPT - condition created, protection did NOT engage (2026-12-27) ===

The refusal condition was finally created correctly, and the result is a defect.

Setup (all asserted, not assumed):
  candidate      : app.cutlyra.editor.rc3, embedded source 00e07e3e (web bundle
                   built 2026-12-25T14:05Z), 156.6 MB installed base.apk
  fixture        : d010-long-20min.mp4, 1200.000 s, 9,898,763 B, 320x240 @ 5 fps
                   (duration drives the estimate; the media itself is 10 MB)
  project        : fresh project, one clip, timeline asserted as 00:00 / 20:00
  quality        : Very High, VISUALLY confirmed selected (screenshot
                   04-export-sheet-veryhigh-and-truncation-error.png). The
                   uiautomator `checked` attribute is always false for these
                   WebView radios and cannot be used to verify selection.
  free space     : 2,913 MB before the tap (2,846,412 KiB on /data/user/0)
  required       : 2*ceil((20,000,000+192,000)/8) * 1200 + 64 MiB + 16 MiB
                   = 6,141,486,080 B = 6.14 GB  -- 2.1x the free space
  provenance     : preflight class AND its call-site log string both present in
                   the installed dex; installed JS bundle passes
                   `bitrate: QUALITY_BITRATE[quality]` = 2e7 into the EDL

Result: NO REFUSAL.
  - `storage preflight refused export` never appears in logcat.
  - the export STARTED ENCODING: free space fell 2913 -> 2729 MB (~180 MB),
    MediaCodec reported 6001 encoded frames, c2.mtk.avc.encoder destroyed.
  - it then failed its own semantic check and deleted the temp file:
    "semantic verification failed ... export video ends at 1199800.0s but the
     timeline should reach 1200000.0s - the export is truncated"
  - gallery count 176 -> 176 (no partial output published: correct).
  - free space recovered to 2912 MB (temp removed: correct).

So two distinct defects are now on record, both reproduced on hardware:
  D-036 (release-blocking): the global storage preflight did not refuse an
        export requiring 2.1x the free space.
  D-037 (usability): a 5 fps source is rejected as "truncated" (200 ms short =
        exactly one source frame) and the user gets no file.

A13 / D-010 status: FAIL on hardware. The protection did not engage, so this is
not a passed gate; it is a defect that must be repaired and requalified.

=== candidate built from the D-036/D-037 fix (2026-12-27) ===

source commit : 427be191 (pushed to fix/d033-webview-toggle-slider-names)
artifact      : qa-evidence/cutlyra-rc3-427be191.apk
sha256        : 6ba4d14c2bf6749025da2bb295b4232a01c14e159afcde38a5aea2344347b680
size          : 106,245,135 B unsigned -> zipalign -p -f 4 -> apksigner (v2)
signer        : CN=Cutlyra Play Upload, O=Cutlyra
signer sha256 : 9001715e20cf3303f14a4a50f2b3ab11550b6543f2bee3158713b88bf5e6bcda
variant       : rc3, applicationId app.cutlyra.editor.rc3 (release twin)
dex check     : "Could not check free storage before exporting" present (1 dex)
                "ExportStorageAdmission" present (1 dex)

NOTE the embedded build-info still says source_commit e34d9798 / built
2026-12-26T07:07:34Z. That is the WEB BUNDLE commit: the web asset task was
UP-TO-DATE, so only native/Kotlin changed and build-info.json was not
regenerated. The native fix IS in this APK (verified by dex string), but the
artifact cannot yet claim full provenance for commit 427be191 - see A14.

INSTALL BLOCKED: `adb install -r` returns
  INSTALL_FAILED_USER_RESTRICTED: Install canceled by user
twice, with no on-device confirmation prompt appearing and
install_non_market_apps=1. That combination means the MIUI developer option
"Install via USB" is off, not a missing dialog tap. A13 therefore remains
requalification-pending on this candidate; no device-side test was run against
it and none is claimed.

=== A13 REQUALIFIED - PASS (2026-12-27, candidate 0e5ff31c) ===

Candidate : app.cutlyra.editor.rc3 built from 0e5ff31c
            sha256 0c9de27cb57faa3e4fa69ab1cf1af01cbc38548e1dc7d789720cd0d1e3ac9734
            signer CN=Cutlyra Play Upload, cert 9001715e...e6bcda
            installed over the existing rc3 (data preserved, all 4 projects intact)
Project   : "20:00 Project 3", asserted 00:00 / 20:00 in the editor
Quality   : Very High selected (20 Mbps), confirmed on screen
Free      : 2740 MB before the tap

REFUSAL (right reason, right numbers this time):
  "Not enough free storage to export this video
   (2613 MB available, needs 5857 MB). Free some space and try again."
  logcat: storage preflight refused export:
          (required for 1200000000us at 20000000bps) <same sentence>

  5857 MiB == 2*ceil((20,000,000+192,000)/8)*1200 + 64 MiB + 16 MiB
  == 6,141,486,080 B, i.e. the production formula verbatim.
  2613 MB available is a REAL measurement (df reported 2740 MB; StatFs
  subtracts reserved blocks).

ACCEPTANCE CRITERIA
  refusal before unsafe allocation ...... PASS  encoder mentions in logcat: 0
  no partial output ..................... PASS  gallery 176 -> 176
  no substantial allocation ............. PASS  free 2740 -> 2739 MB (-0.4 MB)
  actionable error ...................... PASS  names available and required MB
  project intact ........................ PASS  4 projects preserved, still 20:00
  next export succeeds .................. PASS  0:11 project at Low: gallery
                                                 176 -> 177, pulled and validated:
                                                 h264 720x720 + AAC, 11.230708 s,
                                                 2,963,312 B, ffprobe clean

TWO DEFECTS FOUND *BY* THIS REQUALIFICATION, BOTH FIXED HERE
  D-036  gate failed open  -> fails closed (ExportStorageAdmission)
  D-038  StatFs was called on the export OUTPUT file, which does not exist yet,
         so the measurement threw on every real export. The old code hid it as
         Long.MAX_VALUE ("unlimited"), the first fail-closed build surfaced it as
         "0 MB available" (refuse everything). availableBytes now measures the
         nearest existing ancestor. Both numbers in the PASS above are real.

A13: PASS on hardware. D-010 closed.
