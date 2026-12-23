# Next action

Main is at `60e0e270a1eb1659b03154c7d49718517e230c29` (PR #197 docs-only ledger
merge, commit `06ca84d1`, on code canonical `122b34fd` = PR #194 D-019 on
PR #193 `53e30eae` D-020, PR #192 `df9009d0` D-018, PR #191 `850eb642` D-012).
Main CI on `60e0e270`: Bun 51103565162, Mobile 51103564853 (all jobs green).
Code unchanged since `122b34fd` (CI green: Bun 50976012204, Mobile 50976012233).

## Engineering remaining

1. POCO is on the lock screen since 2026-12-23 (Face unlock / pattern prompt;
   'Couldn't recognise you'). `dumpsys trust` reported `deviceLocked=0` while
   the lock screen was visible, so trust flags alone are unreliable. The owner
   must unlock the phone before any further physical test. Do not try
   passcodes.
2. On QA3 `65c2ab0d` (run 50980823043, installed 2026-12-22, data preserved,
   launch smoke passed) the emoji/rocket sticker export is verified: 720p
   export from Project 28 saved `Cutlyra-39fd9241-8f87-4f8b-8739-c8399298c95c.mp4`
   (2,878,726 bytes; 720x720, 11.197 s, 336 frames, mono audio; SHA-256
   `a8a66faa...69194`); evidence pulled to
   `audit/qa3-122b34fd-physical-retests/emoji-rocket-export-720p.mp4`.
   Accessibility UI-tree audit recorded (0 unlabeled clickable nodes; visible
   delete buttons ~30 dp flagged, not changed). Settings unchanged.
3. After the owner unlocks the POCO, run the remaining new-build physical
   retests: long-audio waveform, animated two-keyframe rocket, backup-import
   rejection (D-019), low-storage refusal only if safe.
4. Performance remeasure (D1-D5) on the current candidate after unlock; D6
   stays NOT RUN until the owner decides on device storage.
5. TalkBack runtime session (save and restore settings exactly); currently
   NOT RUN.
6. D-014 Play Data Safety wording: draft ready in `docs/PLAY_STORE_RELEASE.md`
   (Data Safety section) for owner confirmation; nothing submitted.
7. Two independent final release audits: NOT DONE as independent. The local
   researcher subagents have no repository access, so they cannot audit.
   Needs separate reviewers or separate audit contexts with repo access.

## Owner actions

- Unlock the POCO `CIUWEMJBPBDUWC7D` so physical retests can continue.
- See `docs/qa/OWNER_PENDING_CHECKS_2026-12-19.md` (items 1-7, 11-12,
  14-15, 17-19). Do not infer any of them.
- D-014: confirm the Play Data Safety wording for local voiceover microphone
  use (draft in `docs/PLAY_STORE_RELEASE.md`).
- Gate D6: approve `/data/local/tmp` cleanup (~512 MB) on the POCO or
  accept the emulator alternative.
- Production AAB dispatch and Play upload require explicit authorization.
