# Blockers

## Current blockers (2026-12-25, after physical qualification)

The device link blocker and D-032 are both cleared: the owner enabled "Install via USB" and
the `rc3` equivalent QA variant installed and ran every physical gate recorded below.

Still open, all owner-only or explicitly out of scope:

| # | Blocker | Why it is not closable from here |
| --- | --- | --- |
| 1 | Low-storage admission refusal (D-010) NOT RUN on hardware | 2.4-2.7 GB stayed free; the exports fit, and deliberately filling the owner's phone is forbidden. Covered by JVM + instrumentation tests. Needs a spare device, a full device, or owner permission to treat the automated coverage as sufficient |
| 2 | TalkBack runtime session NOT RUN | Requires turning TalkBack on in the owner's accessibility settings on a personal device. The static accessibility-tree audit is done and D-033 is fixed |
| 3 | No numeric performance budget exists to measure against | Searched the QA and release docs: the repo defines no cold-start, scrub-latency or frame-rate threshold, and its D1-D5 identifiers are defects, not gates. Export wall-clock is measured on hardware; any further numeric budget has to be set before it can be verified |
| 4 | QA3 signing | `qa3-apk.yml` dispatch plus `qa3-signing` environment approval; the QA3 keystore password is not on this machine and must never be committed |
| 5 | Play upload | Needs explicit owner authorization; nothing has been uploaded |
| 6 | D-014 Data Safety wording | Owner decision on the drafted answers in `docs/PLAY_STORE_RELEASE.md` |
| 7 | Subjective acceptance | Bundled-sound preview, voiceover playback, noise-reduction A/B, ducking audibility, pinch+pan and trim feel, export cancel+retry - owner judgement only |

Nothing in this list blocks further source work except the D-033 rebuild, which is the next
executable action.

## Device link blocker (2026-12-25) — blocks every device gate

**The POCO is off USB.** `adb devices` reports `CIUWEMJBPBDUWC7D  offline`. The Windows
PnP node "POCO M4 Pro 5G" is present and reports OK, but no ADB interface enumerates, so
there is no transport. On 2026-12-25, `adb kill-server`, `adb start-server`,
`adb reconnect device` and `adb reconnect offline` were each tried repeatedly and none
restored a transport. This is normally the phone's USB mode falling back to charge-only, a
locked screen, or a revoked debugging authorization.

**Owner action:** unlock the phone, set USB mode to *File transfer*, and re-accept the
debugging prompt. Until then Gate D6, the TalkBack session, the low-storage physical
retest, the QA3 install and the D1-D5 remeasure are BLOCKED / NOT RUN and must never be
recorded as PASS. A 10-minute 1280x720@30 fixture is prepared for D6 at
`C:/Users/Pavithran R A/tmp/cutlyra-d6/d6-motion.mp4` (12,475,084 B, 600.0 s, 18000
frames, h264+aac).

## P1 from the independent audits - fixed, awaiting qualification

**D-025 - native archive import had no free-space preflight.** `ensureCapacityForArchive`
ran only on the `platform === "web"` branch (`apps/mobile/src/app/backup.ts:314`); the
native path called `bridge.importArchive` directly and `BackupArchive.import` streamed
into internal `/data` with caps of 4 GiB per entry and 16 GiB total. Fixed in PR #204
`d5e55d02`: storage admission before extraction, streaming re-checks against actual
decompressed bytes, per-attempt staging and an atomic commit with rollback. 21 JVM cases
pass locally.

**Status: IN REVIEW, not qualified.** The instrumented suites for D-025..D-029 have not
run on any device or emulator yet, and PR #204 is not merged. Nothing below changes
because of that fix: the physical gates are still blocked on the device.

## External / owner-authorization blockers

1. **Gate D6 physical storage safety** - POCO `CIUWEMJBPBDUWC7D` reports
   `/data` 48 G, 46,048,016 KB used, 3,669,752 KB free, 93% used. D6 stays
   NOT RUN. Safe options: owner approves deletion of ~512 M disposable agent
   artifacts in `/data/local/tmp` (not owner media), or D6 is run on an
   emulator/disposable device and recorded as such. Never delete owner files.
   Partial emulator alternative completed 2026-12-20 on isolated
   `cutlyra_ci35`: controlled low-storage run refused still preparation with
   a clear storage error, left no workspace residue, and passed after
   cleanup. The global video-export low-storage preflight (D-012, PR #191)
   is now covered by JVM + instrumentation tests. The 10-minute D6 project
   export on a physical device remains NOT RUN.
2. **Production AAB dispatch and Play upload** - 2026-12-25: the production build is
   reproducible off-repo. Replicating `play-bundle.yml` locally from `973b7223` with the real
   Play upload key produced a signed AAB (`96d6ae31...1d39e49`) and release APK
   (`990c8950...7246b48c`), fully verified. That build PRE-DATES the PR #202 fixes, so the
   candidate artifact must be rebuilt from `de97d50d`; the host had only 6.8 GB free and had
   already collapsed to 36 MB during this same build, so it was not risked. `play-bundle.yml`
   dispatch and any Play Console upload still need explicit owner authorization. Nothing was
   uploaded.
3. **Play upload** - not authorized; no upload performed.
4. **Signing identities** - must not change; existing QA3/Play upload
   configurations preserved.
5. **Hosted privacy policy + Data Safety wording** - the policy source and
   both copies were updated and the production hosted policy was redeployed
   2026-12-22 (live SHA-256 `b8d3dd08...edb91` matches source; preview
   serves the same revision). The shipped app declares `RECORD_AUDIO` for
   local voiceover (verified: only requested when recording starts; audio
   stored in app-private `noBackupFilesDir/generated`; never transmitted).
   The remaining owner action is to confirm the Play Data Safety
   questionnaire wording for `RECORD_AUDIO` (D-014).

## Owner-only acceptance blockers

6. Subjective listening checks: bundled sounds preview, voiceover playback,
   noise-reduction A/B, ducking audibility.
7. Interaction feel: pinch zoom + lift-one-finger pan, trim handles,
   filmstrip visual feel.
8. Export cancel + retry UI journey on device.
9. Speed-ramp + volume-keyframe UI journey.
10. TalkBack pass (accessibility acceptance) with system settings restored.

## Residual engineering monitoring

11. R8 instrumentation flakiness (D-008) is not root-caused; no recurrence
    on PR #191/#192 API35 or R8 runs. If it recurs, capture full logcat /
    exit-info before diagnosis.
12. QA3 installation on the POCO COMPLETED 2026-12-22. The earlier QA3 run
    50769848276 (source `53e30eae`) could not install at the time
    (`INSTALL_FAILED_USER_RESTRICTED: Install canceled by user`); it was not
    retried until the owner approved. QA3 run 50980823043 on `122b34fd`
    (SHA-256 `65c2ab0d66f2e8914d3166fddebcf2bcd9832c526565232a04c93139c96da02d`,
    package `app.cutlyra.editor.qa3`, signer and web bundle verified) was
    installed via device-scoped `adb install -r` on 2026-12-22 (Success);
    version 0.1.1 (versionCode 2); app data preserved (firstInstallTime
    2026-11-18 20:03:45 unchanged); lastUpdateTime 2026-12-22 20:26:22;
    launch smoke passed (MainActivity resumed, no crash/ANR in logcat).
    Physical retests on the new build are now possible. D-019 and D-020 are
    fixed in code; TalkBack acceptance remains pending.
