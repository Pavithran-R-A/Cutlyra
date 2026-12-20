# Next action

Main is at `5451cef2` (docs-only ledger + reconciliation). Code canonical
remains `bce72793`. Main CI green: Bun 50625447481, Mobile 50625447516
(all four jobs). D-013/D-016/D-017 hardening code changes are in progress
on a feature branch and require CI verification.

## Engineering remaining

1. TalkBack/accessibility session (save and restore device settings).
2. Accessibility source review (`contentDescription`, focus order, touch
   targets) if not covered by the session.
3. Performance remeasure on the current candidate where safe; D6 stays
   NOT RUN until the owner decides on device storage.
4. Two independent final release audits (NOT STARTED).
5. D-013/D-016/D-017 hardening: verify CI on the feature branch; rebuild
   QA3 from current main if the changes ship.

## Owner actions

- See `docs/qa/OWNER_PENDING_CHECKS_2026-12-19.md` (items 1-7, 11-12,
  14-15, 17-19). Do not infer any of them.
- D-014: update both privacy-policy copies, redeploy the hosted policy,
  and confirm Play Data Safety wording for local voiceover microphone use.
- Gate D6: approve `/data/local/tmp` cleanup (~512 MB) on the POCO or
  accept the emulator alternative.
- Production AAB dispatch and Play upload require explicit authorization.
