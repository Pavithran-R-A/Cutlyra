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
