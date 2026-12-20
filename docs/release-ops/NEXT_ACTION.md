# Next action

1. Verify the build-hygiene PR (`fix/build-hygiene-bundle-identity`):
   open PR, confirm Mobile CI and Bun CI are green on the PR head, merge,
   then record main CI runs in `RELEASE_STATE.json`. The PR contains:
   - duplicate Kotlin classes fix in `apps/mobile/android/build.gradle`;
   - web bundle build-info + verifier wired into scripts/workflows;
   - QA documentation reconciliation.
2. Run a controlled low-storage exercise on the isolated emulator
   (`cutlyra_ci35`, 4.2 GB free) to close Gate D6's emulator alternative
   where possible, without touching owner data. Document D6 physical
   status separately.
3. Re-run the focused JVM unit suite and one instrumentation class on the
   emulator after the PR (fresh bundle) to confirm the verifier path and the
   `build.gradle` alignment.
4. Remaining audit work before final verdict:
   - security/privacy re-audit on current main (permissions, exported
     components, FileProvider, WebView bridge, URI grants);
   - dependency/licensing regeneration check;
   - performance measurement on the current candidate where possible;
   - accessibility source review + TalkBack session.
5. Owner actions: see `docs/qa/OWNER_PENDING_CHECKS_2026-12-19.md`
   (items 1-7, 11-12, 14-15, 17-19). Do not infer any of them. Owner must
   also update both privacy-policy copies, redeploy the hosted policy, and
   confirm the Play Data Safety questionnaire wording (D-014, local voiceover
   microphone use).
