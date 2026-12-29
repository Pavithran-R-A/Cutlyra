D-033 / A04 accessibility re-check - API 35 16 KB emulator, 2026-12-29
======================================================================

Build under test
----------------
Package   : app.cutlyra.editor (production variant, signed with the
            Play upload key, NOT a debug or rc3 build)
Artifact  : app/build/outputs/apk/release/app-release.apk
            106,253,859 B, sha256 d9499d8cdee2714838ae772b7ce1c15f8aa8ce06fb159590834f5a4b6bcc2c38
Source    : ac726439 (main 5c2a7e17 + PR #207) - carries the D-033 WebView-159
            naming fix and the D-039..D-044 storage fixes.
Emulator  : cutlyra_ps16k, PAGE_SIZE 16384, Android 15 / API 35,
            WebView from the AVD image (not WebView 159 - see the caveat).
Method    : uiautomator dump, the same AccessibilityNodeInfo tree TalkBack
            consumes. A node counts as unnamed when it is clickable and has
            neither text nor content-desc.

Why this is not the A04 gate evidence
-------------------------------------
The defect D-033 is specific to Chromium/WebView 159 naming rules, which were
measured in qa-evidence/poco-a05-20261229. This emulator runs an older WebView
where the previous aria-labelledby pattern already passed, so a clean result
here does NOT prove the fix on the phone. It proves something narrower and
still necessary: that restructuring the timeline clip did not break interaction
or regress naming.

Results (measured live, 2026-12-29 12:55-13:10 IST)
--------------------------------------------------
1. Projects list - 26 clickable nodes, 0 unnamed. Raw tree:
   01-projects-list.xml (11 projects, one per tile with its duration and
   date, each with a named "Delete <project>" control).

2. Editor, A12 project opened (the 8 s two-half split from the A12 journey,
   so the split survived an in-place upgrade to the release variant):
   the timeline showed
     ToggleButton "ps16k-fixture.mp4 (left) 1.5s"
     ToggleButton "ps16k-fixture.mp4 (right) 7.5s"

3. Tapping the right clip selected it - the DOM restructure works:
     ToggleButton "ps16k-fixture.mp4 (right) 7.5s, selected"
     The clip name carries NO trim-slider value pollution ("0.00 seconds"),
     confirming the trim handles are siblings of the toggle, not descendants.
     Clip action row appeared: Split / Delete / Duplicate / Select /
     Cut gaps / Edit, all named.

4. Trim handles are named (they were unnamed on WebView 159 before the fix):
     SeekBar "1.50 seconds, Trim clip start"
     SeekBar "8.96 seconds, Trim clip end"   [bounds 0,0 - off-viewport]

5. Accessibility audit of that editor state:
     CLICKABLE=38 UNNAMED=0

   NOTE the raw dump for this state was NOT preserved: the scratch dump file
   was overwritten by a later capture before it was copied here. The counts
   and node names above are quoted from the live run. Only 01-projects-list.xml
   is retained as a raw tree. The authoritative raw trees for the
   clip-selected / Adjust / Filters states must come from the POCO run, which
   is the gate that matters.

6. D-044 (background save flush) - end-to-end on device:
   With a clip selected, "Duplicate" committed an edit ("... (copy)"), the app
   was backgrounded with HOME and force-stopped ~1 s later, then relaunched.
   The duplicated clip was still on the timeline, and a second duplicate +
   background + force-stop left two copies that both survived:
     ToggleButton "ps16k-fixture.mp4 (right) (copy) (copy) 7.5s"
     ToggleButton "ps16k-fixture.mp4 (right) (copy) 7.5s"
   Caveat: the 800 ms autosave debounce may also have fired during the ~1 s
   window, so this does not by itself isolate the visibilitychange flush; it
   does show the user-visible acceptance criterion (the edit made just before
   backgrounding is not lost) holds.

Not verified
------------
- Synthetic `adb shell input swipe` did not drive either trim-handle dragging
  or clip move-dragging. The clip-body drag handlers were NOT touched by the
  D-033 change (they stayed on the outer .cc-timeline__clip), yet they fail
  the same way, so this is a synthetic-gesture limitation rather than a
  regression. Trim-handle dragging remains an unverified owner check, as it
  already was in docs/qa/OWNER_PENDING_CHECKS_2026-12-19.md.
- Nothing here is WebView 159. The phone gate is unchanged and still blocked
  on the install (INSTALL_FAILED_USER_RESTRICTED).

Device state left behind
------------------------
Project 11 on this emulator gained two duplicated clips from the D-044 test.
It is a QA project created during the A12 journey; no other project was
touched, and no project was deleted.
