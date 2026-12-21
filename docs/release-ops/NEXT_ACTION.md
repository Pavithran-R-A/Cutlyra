# Next action

Main is at `d171db06` (docs-only ledger update, PR #189). Code canonical
is `28e31f45` (PR #188: D-013/D-016/D-017 hardening). CI green on
`28e31f45`: Bun 50647225581, Mobile 50647225564 (all four jobs).

## Engineering remaining

1. TalkBack/accessibility session (save and restore device settings).
2. Performance remeasure on the current candidate where safe; D6 stays
   NOT RUN until the owner decides on device storage.
3. Rebuild QA3 from `28e31f45` (the signed QA3 on record is from
   `3ecb649e`, before the native hardening) and install with device-scoped
   `adb install -r` only if storage/device safety allows.
4. Two independent final release audits (NOT STARTED).
5. Accessibility source review: completed 2026-12-20 (no unlabeled
   icon-only buttons found in reviewed components; TalkBack still NOT RUN).

## Owner actions

- See `docs/qa/OWNER_PENDING_CHECKS_2026-12-19.md` (items 1-7, 11-12,
  14-15, 17-19). Do not infer any of them.
- D-014: update both privacy-policy copies, redeploy the hosted policy,
  and confirm Play Data Safety wording for local voiceover microphone use.
- Gate D6: approve `/data/local/tmp` cleanup (~512 MB) on the POCO or
  accept the emulator alternative.
- Production AAB dispatch and Play upload require explicit authorization.
