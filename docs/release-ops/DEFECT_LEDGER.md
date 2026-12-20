# Defect ledger

Status legend: FIXED = fix merged and verified; OPEN = unresolved;
MONITOR = residual risk with no reproduction.

| ID | Severity | Summary | Root cause | Fix / test | Verification | Status |
| --- | --- | --- | --- | --- | --- | --- |
| D-001 | High | Emoji sticker missing from exported MP4 | Overlay prerender used 3-argument `drawImage(img,x,y)` so clip geometry applied a zero-size source rect | PR #183 `3ecb649e`: 5-argument drawImage + geometry tests | Unit tests; physical rocket export on QA3 3ecb649e shows sticker frames with decoded motion | FIXED |
| D-002 | High | Long-audio waveform blank/crashed on long timelines | Canvas backing dimension exceeded WebView limits (e.g. 4-hour audio at high zoom) | PR #182 `f3e5744e`: cap backing dimension, bucketed sampling | `waveform-summary.test.ts`; physical 8-min MP3 retest PASS on QA3 3ecb649e | FIXED |
| D-003 | High | Missing custody media not detected on Android before export | Playback URL returned a response without proving file existence; resolver used stale metadata | PR #181 `5e71cb8d`: HEAD probe, dead-source refusal, Edit shows Relink media | Unit tests; physical relink journey PASS on QA3 5e71cb8d | FIXED |
| D-004 | High | Native Reverse/Freeze/voiceover/fps got 0 from JS numbers | `PluginCall` returned integers as `Integer`/`Long` and `getDouble`/`getLong` read wrong type | PR #180 `3336daa4`: `PluginCallArgs` numeric coercion + unit tests | `PluginCallArgsTest`; physical Reverse/Freeze PASS on QA3 3336daa4 | FIXED |
| D-005 | Medium | Valid VFR exports rejected by validator | Validator decoded with CFR `-vsync` re-grid | PR #180: `-fps_mode vfr` decode; corrupt/truncated still fail | `scripts/qa/test-validate-export.py` 15 cases | FIXED |
| D-006 | Medium | Root `assembleDebugAndroidTest` failed | Generated `:capacitor-cordova-android-plugins` androidTest classpath had `kotlin-stdlib 1.8.22` plus legacy `kotlin-stdlib-jdk7/jdk8 1.6.21` | This cycle: align jdk7/jdk8 to project `kotlinVersion` in root `apps/mobile/android/build.gradle` | `./gradlew assembleDebugAndroidTest` PASS; plugin duplicate-class task PASS | FIXED (in PR) |
| D-007 | High | Stale WebView bundle could be packaged/installed/tested silently | No build-info stamp; only release APK checked `index.html`; sync copy and installed package unchecked | This cycle: `write-build-info.mjs` + `verify_web_bundle.py` gate in scripts/workflows + 13 self-tests | Old debug APK rejected, rebuilt debug APK accepted, installed emulator package accepted; unit tests PASS | FIXED (in PR) |
| D-008 | Low (monitor) | R8 CI instrumentation intermittent failure (timeout on launcher, one process crash) | Not root-caused; emulator/native codec instability suspected; same SHA passed on attempt 3 | No code change; analysis recorded in `docs/qa/CONSOLIDATED_ACCEPTANCE_CHECKLIST.md` | Mobile CI run 50458333683 all four jobs green | MONITOR |
| D-009 | Info | First rocket retest export appeared static | Second keyframe interaction did not produce expected motion in first attempt; re-authored two keyframes exported measured motion | No product change; evidence `rocket-centroid.txt` | Centroid (279.7,125.0)@0s -> (649.8,190.8)@1.0s -> (830.0,233.9)@1.5s | CLASSIFIED not a product defect (interaction/method) |
| D-010 | Blocker | Gate D6 not executed on POCO | Device 93% full; D6 requires safe free storage | No destructive cleanup performed | D6 remains NOT RUN | OPEN (external) |
| D-011 | Medium | TalkBack acceptance not executed | Requires accessibility session and restored settings | Not run | n/a | OPEN (owner/agent session) |
| D-012 | Medium | Low-storage export behaviour not qualified on device/emulator | No controlled low-storage run earlier | Emulator controlled exercise 2026-12-20: still-materialization refused at 10.4 MB free, no residue, retry PASS after cleanup | Evidence in temp `gate-d6-emulator/`; global video-export reserve and physical 10-min project still open | PARTIAL |
| D-013 | Low | Internal `SpikeDiagnosticsPlugin` registered in `MainActivity` for all build types | Plugin registration was never gated by build type; spike assets pruned from release and deep link not externally launchable | None (hardening; non-blocking) | Manifest/source read 2026-12-20 | OPEN (non-blocking) |
| D-014 | High (compliance) | Privacy policy and Play readiness docs said Cutlyra never requests microphone permission, but the shipped app declares `RECORD_AUDIO` and records local voiceover | Policy dated 2026-10-29 predated the voiceover recorder; readiness docs not updated | Corrected both policy source copies (`apps/web/public/privacy-policy.html`, `hosting/privacy-policy/public/privacy-policy.html`) to state the optional voiceover microphone use is local-only and not transmitted; corrected `docs/GOOGLE_PLAY_PRODUCTION_READINESS.md`, `docs/PLAY_STORE_RELEASE.md`, `docs/PLAY_STORE_LISTING.md` permission/Data Safety wording | Source copies identical; owner must review and redeploy hosted policy and confirm Data Safety questionnaire wording | PARTIAL - OWNER REDEPLOY REQUIRED |

## Owner-only acceptance items (not defects, tracked separately)

See `docs/qa/OWNER_PENDING_CHECKS_2026-12-19.md`: bundled sound preview,
voiceover playback, noise-reduction A/B, export cancel+retry, pinch/pan,
trim handles, ducking audibility, speed-ramp/volume-keyframe journey,
TalkBack, production AAB/Play authorization.
