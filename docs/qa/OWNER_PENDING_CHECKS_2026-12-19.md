# Owner pending checks — consolidated (2026-12-19)

Concise list of everything only the owner can decide or perform. All
automated and objective checks are recorded elsewhere; this file lists
only the remaining human-gated items. Do not mark an item PASS from
emulator/CI evidence — physical observation only.

Rules: no uninstall/clear-data/downgrade of installed apps; device-scoped
`adb install -r` only; never delete owner media; Gate D6 stays NOT RUN if
storage is unsafe (current device: 3.7–3.8 GB free / 93% used, 2026-12-20).

Note 2026-12-22: code canonical is now `122b34fd` (PR #194 D-019
streaming backup import with resource caps on PR #193 `53e30eae` D-020,
PR #192 `df9009d0` D-018, PR #191 `850eb642` D-012, PR #188 `28e31f45`
D-013/D-016/D-017). Main CI on `122b34fd`: Bun 50976012204, Mobile
50976012233 green. QA3 run 50769848276 on `53e30eae` (SHA-256
`7e82c2c4dd86c96390bbd94f7f57d42a5b4ffb38833eaa2967e0c9f1bf2db368`,
signer and web bundle verified) could not install on the POCO:
device-scoped `adb install -r` returned
`INSTALL_FAILED_USER_RESTRICTED: Install canceled by user`. Installation
is PENDING OWNER DEVICE APPROVAL; pending status, not a product failure.
Do not retry or change device security settings until the owner approves
the device-side prompt. The POCO still runs QA3 `3ecb649e`. Fresh QA3 run
50980823043 on `122b34fd` succeeded (SHA-256
`65c2ab0d66f2e8914d3166fddebcf2bcd9832c526565232a04c93139c96da02d`,
package `app.cutlyra.editor.qa3`, signer and web bundle verified, emulator
smoke passed); installation on the POCO also awaits owner device approval.

Note 2026-12-23: QA3 (run 50980823043 on `122b34fd`, SHA-256
`65c2ab0d...6da02d`) is installed on the POCO (2026-12-22, data preserved,
launch smoke passed). On this new build the agent verified the emoji/rocket
sticker export (720p; `Cutlyra-39fd9241-8f87-4f8b-8739-c8399298c95c.mp4`,
2,878,726 bytes, 720x720, 11.197 s, 336 frames, mono audio) and ran an
automated accessibility UI-tree audit (0 unlabeled clickable nodes; visible
delete buttons ~30 dp flagged, not changed). The POCO is now on the lock screen
(Face unlock / pattern prompt, 2026-12-23): the owner must unlock the phone before the
remaining new-build physical retests (items 8, 9, 10 re-run, plus D-019
backup-import rejection and low-storage refusal if safe), TalkBack runtime
(item 14) and performance remeasure. The 2026-12-22 note below about
pending install is history.

## A. Listening (owner only, ~5 min)

1. Bundled sound preview audible in Audio panel (8 tones, peak -4.44 dB).
2. Voiceover 4.46 s take plays back and is audible after insert.
3. Noise reduction A/B (Vocal EQ + NR 12 dB): processed is quieter/cleaner.
4. Export cancel + retry mid-export: sheet returns promptly (~1 s) and
   the retry completes with a saved file.

## B. Physical interaction feel (owner only, ~3 min)

5. Pinch zoom + lift-one-finger pan on the timeline does not jump.
6. Both trim handles drag smoothly, no jump at drag start.
7. Filmstrip shows real video frames (not flat colour blocks).

## C. Physical retests on QA3 build 50476650267 (installed 2026-12-19)

Agent-verified PASS on the owner-unlocked device 2026-12-20 (evidence in
`audit/qa3-3ecb649e-physical-retests/`):

8. Long-audio waveform (PR #182) — **PASS (agent)**: 8-min MP3 imported via
   Files; waveform drawn at 00:05–00:09 and 01:44; timeline scrolls to 08:01;
   PSS ~332 MB stable. Two-finger pinch zoom not driven by ADB (unverified).
9. Emoji sticker export (PR #183) — **PASS (agent)**: Emoji → Rocket;
   exported MP4 shows rocket in frames 0–3.5 s; decode OK (validator only
   flags "no audio stream" for the silent test project).
10. Animated rocket export — **PASS (agent)**: keyframes at 0 s and 1 s;
    exported MP4 rocket centroid moves (279.7,125.0) → (649.8,190.8) →
    (830.0,233.9) at 0 / 1.0 / 1.5 s.

Still owner-only:

11. Ducking (440 Hz music -12.08 dB objective already recorded; owner
    confirms audibility and project integrity).
12. Speed ramp + volume keyframes UI journey (engine CI-covered).

Already covered:

13. Freeze/Reverse already PASS on QA3 `3336daa4` — do not repeat unless
    the new QA3 changes them.

## D. Accessibility (owner or agent with ADB, ~5 min)

14. TalkBack pass on toolbar, timeline and Export Cancel (Cancel renders
    text "Cancel"). Restore original settings after: currently restored
    exactly (`accessibility_enabled=0`, `touch_exploration_enabled=0`,
    services as originally configured).

## E. Gate D6 — storage safety (owner decision)

15. D6 is NOT RUN on the POCO (92% used / ~3.8 GB free, 2026-12-20). Safe alternatives
    if the owner wants coverage without touching personal data:
    - Run D6 on an emulator with adequate free space (e.g. `cutlyra_ci35`
      or `qa54` AVD) using the same export sequence, OR
    - Run on a secondary device with >15% free space and no owner media.
    - Never delete owner files to create space. Record D6 as NOT RUN if
      neither alternative is available; it does not block the release by
      itself but must be documented as such.
    - Agent note 2026-12-20: a controlled low-storage exercise on the
      isolated emulator (≈10.4 MB free) refused still preparation with a
      clear storage error, left no export workspace residue, and passed
      after cleanup. Physical D6 on the POCO remains NOT RUN.

## F. Release actions (owner authorization only)

16. DONE 2026-12-19: QA3 build 50476650267 completed SUCCESS for `3ecb649e`
    and was installed on `CIUWEMJBPBDUWC7D` (device-scoped `adb install -r`).
17. Authorize production AAB dispatch via `play-bundle.yml` (not yet).
18. Authorize Play upload (not yet).

## G. Optional storage cleanup (owner authorization)

19. `/data/local/tmp` on `CIUWEMJBPBDUWC7D` holds ≈512 M of disposable agent
    artifacts (old QA3 APK 124 M, `ninninest-*.apk` ≈380 M, old screenshots,
    log/xml dumps). None are owner media or app data. Approve deletion to
    recover space for Gate D6; otherwise leave as-is and run D6 on an
    emulator (`cutlyra_ci35` / `qa54`) or a secondary device. Never delete
    owner files.

## Record

Items 8–10 are agent-verified PASS (2026-12-20); item 16 is done.
Owner-only items (1–7, 11–12, 14–15, 17–19) cannot be inferred from CI or
agent evidence. Reply with one line per remaining number.
