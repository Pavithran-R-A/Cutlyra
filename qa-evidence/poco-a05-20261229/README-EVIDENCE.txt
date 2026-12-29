A05 TalkBack staging audit — POCO M4 Pro 5G (CIUWEMJBPBDUWC7D), 2026-12-29
==========================================================================

Build under test
----------------
Package      : app.cutlyra.editor.rc3 (installed rc3 candidate)
Pulled APK   : base.apk re-pulled from the device today, 106,315,826 bytes,
               sha256 0c9de27cb57faa3e4fa69ab1cf1af01cbc38548e1dc7d789720cd0d1e3ac9734
               (identical to the rc3 hash recorded in poco-d010 / poco-d037 /
               poco-a21 evidence; product code equals main 59e0d69e / 0e5ff31c)
Device       : POCO M4 Pro 5G, Android 13 (MIUI), 1080x2340, WebView
               159.0.8154.107 (com.google.android.webview)
Project      : Project 4 (0:11, clip 1000219589.mp4, 11.2s, no audio lane clip)
Method       : uiautomator dump = the AccessibilityNodeInfo tree TalkBack
               consumes (NAF="true" = not important for accessibility; an
               unnamed ToggleButton/SeekBar is announced without a name).

Outcome
-------
A05 is NOT READY FOR LISTENING. Staging was stopped before any TalkBack
session was announced to the owner, because the audit found that the D-033
fix merged as 22815d72 / 59e0d69e does NOT hold on WebView 159 for the
timeline clip, the trim handles and every CcSlider thumb. The earlier
"0 unlabeled clickable nodes" result was measured on the API 35 emulator
(WebView 124) and on POCO projects with no clip selected, so this class of
control was never exercised on WebView 159.

TalkBack enable / restore mechanics (verified working)
------------------------------------------------------
Before staging (original secure settings, snapshot taken):
  accessibility_enabled=0
  enabled_accessibility_services= (empty)
  touch_exploration_enabled=0
  touch_exploration_granted_accessibility_services=com.google.android.marvin.talkback/com.google.android.marvin.talkback.TalkBackService
  (already contained TalkBack before this session; left untouched)
Enable:
  settings put secure enabled_accessibility_services com.google.android.marvin.talkback/com.google.android.marvin.talkback.TalkBackService
  settings put secure accessibility_enabled 1
  -> dumpsys accessibility: Bound services:{Service[label=TalkBack, ...]},
     touchExplorationEnabled=true, Enabled services:{{...TalkBackService}}
Restore (done at the end of this session):
  settings put secure enabled_accessibility_services ''
  settings put secure accessibility_enabled 0
  settings put secure touch_exploration_enabled 0
  -> accessibility_enabled=0, enabled_accessibility_services empty,
     touch_exploration_enabled=0, Bound services:{}, Enabled services:{},
     touchExplorationEnabled=false. Chrome force-stopped, adb reverse
     tcp:8765 removed, probe HTTP server stopped. Focus back on
     app.cutlyra.editor.rc3/.MainActivity.
TalkBack itself logged nothing to logcat; the uiautomator tree is the
evidence method.

A05 target audit on the installed rc3 (WebView 159)
---------------------------------------------------
NAMED (as TalkBack would read them):
  - Projects list tiles (checked earlier in the session)
  - Fullscreen preview (ToggleButton)                         [01]
  - Play / Previous frame / Next frame / Undo / Redo (Buttons)
  - Add keyframe (ToggleButton)
  - Split / Delete / Duplicate / Select / Cut gaps / Edit (ToggleButtons)
  - Panel tabs Edit / Audio / Text / Overlay / Filters / Adjust / Chroma key
  - + Add audio lane button
  - Export sheet: Resolution 480p/720p/1080p/4K, Frame rate 24/25/30/60,
    Quality Low/Medium/High/Very High (RadioButtons), Preview EDL output,
    Export video (Buttons)                                     [02]
  - Audio panel: Soft Chime / Bright Ping / Glass Bell / Deep Pulse sound
    buttons and Preview <sound> toggles (ToggleButtons)        [03]
  - Filters panel filter chips None / Vivid / Mono / Vintage / Cool
    (ToggleButtons)                                            [05]

UNNAMED (text="", content-desc="", NAF=true where SeekBar):
  - Clip ToggleButton [539,1498][1080,1622] (selected clip 1000219589.mp4,
    11.2s): text="" content-desc="" (its visible label and summary are
    separate TextView children, the node itself has no name)   [01][03][04][05]
  - Trim start handle SeekBar [508,1504][580,1616]: NAF=true, text="",
    content-desc=""                                            [01][03][04][05]
  - Trim end handle SeekBar [0,0][0,0]: NAF=true, text="" (off-screen in
    this clip width, same unnamed node)
  - Filters panel "Intensity" CcSlider thumb SeekBar [984,2230][1036,2282]:
    NAF=true, text="", content-desc=""                         [05]
  - Adjust panel sliders Brightness, Contrast, Saturation, Temperature, Tint
    (5 SeekBars, e.g. [514,973][566,1025] ... [514,2045][566,2098]):
    all NAF=true, text="", content-desc=""                     [04]

Raw trees: 00-editor-initial.xml, 01-editor-clip-selected.xml,
02-export-sheet.xml, 03-audio-panel.xml, 04-adjust-panel.xml,
05-filters-panel.xml; screenshots 03/04/05-*.png.

Root-cause probe (Chrome 159.0.8154.107 on the same POCO, TalkBack enabled)
---------------------------------------------------------------------------
The installed Chrome uses the same Chromium 159 engine as WebView
159.0.8154.107. probe-index.html / probe-index2.html were served from
127.0.0.1:8765 over adb reverse and dumped with uiautomator:
probe-chrome-dump1.xml, probe-chrome-dump2.xml, probe-chrome1.png.

Probe 1 (probe-index.html):
  S1 role=slider aria-label + visible text "slider"      -> SeekBar text='slider' NAF=0
  S2 role=slider aria-labelledby -> sr-only span inside  -> SeekBar NAF=1 text=''
  S3 role=slider aria-labelledby -> visible span inside  -> SeekBar NAF=1 text=''
  S4 role=slider title                                   -> SeekBar NAF=1 text=''
  S5 role=slider sr-only child only + valuetext          -> SeekBar NAF=1 text=''
  S6 role=slider aria-label + sr-only child + valuetext  -> SeekBar text='S6 child sr too' NAF=0
  S7 role=slider aria-describedby                        -> SeekBar NAF=1 text=''
  S8 role=slider aria-labelledby -> outside sr-only sibling + visible child "x"
                                                         -> SeekBar text='x' NAF=0
  S9 native input[type=range] aria-label                 -> SeekBar NAF=1 text=''
  T1 button aria-pressed aria-label + visible child      -> ToggleButton text='icon'
  T2 button aria-pressed aria-labelledby -> visible span -> ToggleButton text=''
  T3 button aria-pressed + direct sr-only span           -> ToggleButton text='T3 direct sr text'
  T4 div role=button aria-pressed + direct text spans + nested slider
     (aria-labelledby, valuetext)                        -> ToggleButton text='T4 visible name , 11.2s, selected 0.00 seconds'
                                                           nested SeekBar NAF=1 text=''
  T5 div role=button aria-pressed aria-labelledby -> visible spans + nested
     slider aria-label only                              -> ToggleButton text=''
                                                           nested SeekBar NAF=1 text=''

Probe 2 (probe-index2.html):
  V1 role=slider aria-label + visible child "x"          -> SeekBar text='x' NAF=0
  V2 role=slider aria-label + sr-only child + valuetext  -> SeekBar text='V2 child text' NAF=0
  V3 role=slider aria-label + sr-only child, no valuetext-> SeekBar text='V3 child text no valuetext' NAF=0
  V4 role=slider aria-label + sr-only child bare         -> SeekBar text='V4 child text bare' NAF=0
  V5 role=slider aria-label + visible child              -> SeekBar text='V5 visible child' NAF=0
  V6 role=slider aria-label + aria-labelledby + sr-only child
                                                         -> SeekBar NAF=1 text=''
  V7 span role=slider (inline-block thumb) aria-label + sr-only child
                                                         -> SeekBar text='V7 thumb child' NAF=0
  W1 toggle direct text + nested slider (aria-label + sr-only child + valuetext)
                                                         -> ToggleButton text='W1 clip name , 11.2s, selected 0.00 seconds'
                                                            nested SeekBar text='Trim clip start' NAF=0
  W2 same without valuetext                              -> ToggleButton text='W2 clip name , 11.2s, selected 0'
                                                            nested SeekBar text='Trim clip start' NAF=0
  W3 toggle direct text only                             -> ToggleButton text='W3 clip name , 11.2s, selected'
  W4 native button aria-pressed + span child             -> ToggleButton text='W4 button name'
  W5 toggle aria-label + visible + sr-only               -> ToggleButton text='W5 visible, extra'

What the probe establishes for Chromium 159 / WebView 159:
  1. aria-labelledby on a ToggleButton or role=slider makes the node UNNAMED
     (T2, T5, S2, S3, V6) - it is not a usable naming path on this WebView.
  2. aria-label alone does not name a ToggleButton or role=slider (T1 shows
     the visible child text wins; S9 native range stays unnamed).
  3. ToggleButton (aria-pressed): the node text is the concatenated text of
     its descendants (sr-only spans included). No aria-label, no
     aria-labelledby.
  4. role=slider: needs BOTH aria-label AND a real text child (sr-only span
     works); the node text becomes the child text (S6, V2-V4, V7). A
     text child without aria-label stays unnamed (S5).
  5. A nested slider inside a ToggleButton leaks its value text into the
     toggle's name (T4, W1, W2: "0.00 seconds" / "0"), while its own label
     does not leak. The current timeline-clip DOM nests both trim handles
     inside the clip toggle, so just dropping aria-labelledby would give the
     clip a name polluted by both trim values.

Current code that produces the defect (main 59e0d69e / 0e5ff31c):
  - packages/mobile-ui/src/components/timeline/timeline-clip.tsx:
    clip root role=button aria-pressed with aria-labelledby -> two spans;
    trim handles role=slider with aria-labelledby -> sr-only spans.
  - packages/mobile-ui/src/components/slider.tsx:
    CcSlider thumb aria-labelledby -> sibling sr-only span (Radix labels
    only the Root with aria-label).
  - packages/mobile-ui/src/components/d033-accessible-names.test.tsx:
    the source guard currently REQUIRES aria-labelledby on role=slider and
    forbids aria-label, i.e. it encodes the pattern that fails on WebView 159.

Session hygiene notes
---------------------
- No project was edited, exported or deleted on purpose. During evidence
  capture a mis-tap on the covered bottom bar changed Filters Intensity
  100 -> 80 and a later tap opened the Chroma key tab (opening that panel
  auto-adds the chroma-key effect). Both were reverted on the device: Undo
  removed the chroma-key effect (preview back to full colour), and the
  Intensity slider was returned to 100 (panel shows 100, thumb at the right
  end, "None" selected). Project 4 is back in its original state; the
  Filters panel was closed and the editor left with the clip selected.
- TalkBack was disabled and the accessibility settings restored to the
  original snapshot before this file was written.
