D-037 hardware verification - 5 fps source export
=================================================
Date      : 2026-12-27
Device    : POCO 22031116AI (CIUWEMJBPBDUWC7D), Android 13
Candidate : app.cutlyra.editor.rc3 built from 0e5ff31c
            sha256 0c9de27cb57faa3e4fa69ab1cf1af01cbc38548e1dc7d789720cd0d1e3ac9734
            signer CN=Cutlyra Play Upload, cert 9001715e...e6bcda

SOURCE (d037-5fps-source.mp4)
  h264 320x240, r_frame_rate=5/1, nb_frames=30, duration 6.000000 s
  aac audio, 260 frames, 251,500 B

JOURNEY (every step through the customer-facing UI)
  new project -> Add clip -> "Video taken on 27-Dec-2026 6:55 pm with duration 00:06"
  -> Done -> timeline asserted "00:00 / 00:06"
  -> Export -> Low -> Export video

RESULT: EXPORT SUCCEEDED. Gallery 177 -> 178. No "semantic verification failed"
line in logcat. Exported file kept here as d037-5fps-export.mp4:

  container duration   = 6.024104 s, 1,307,384 B
  video                = h264 640x480, r_frame_rate=5/1, nb_frames=30,
                         stream duration 6.000000 s
  audio                = aac LC 44.1 kHz mono, 131 kb/s, 261 frames,
                         mean_volume -39.6 dB (present, not silent)
  last three video PTS = 5.400000, 5.600000, 5.800000
  full decode          = clean, zero errors
  logcat               = "encoder frame budget=16 requested=640x480@24/1fps br=2000000"

WHY THIS PROVES THE FIX
  Timeline end  : 6.000 s
  Last sample   : 5.800 s  ->  shortfall 200 ms = exactly one 5 fps frame
  Old allowance : 1/24 s (41.667 ms) + 120 ms = 161.667 ms
                  200 ms > 161.667 ms  ->  this file was REJECTED as "truncated"
  New allowance : max(41.667 ms, observed 200 ms) + 120 ms = 320 ms
                  200 ms < 320 ms  ->  ACCEPTED
  The export preserved 5 fps at a 24 fps export setting (no frame duplication),
  which is exactly the assumption that broke the old tolerance.

TRUNCATION DETECTION STILL PRESERVED
  A genuinely truncated export cannot be produced from the UI without modifying
  the build: the verifier only inspects the file the app just wrote, and a short
  encode cannot be forced. That direction is covered by
    - ExportOutputVerifierToleranceTest (JVM): a 20 s shortfall on the same
      1200 s timeline is rejected, a 5 s shortfall behind the 1 s cap is
      rejected, and "runs long" is rejected;
    - the CI instrumentation suite, which exports real MP4s through the same
      verifier.
  Recorded as covered-by-test, NOT as hardware-verified.
