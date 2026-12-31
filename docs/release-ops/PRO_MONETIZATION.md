# Cutlyra Pro — monetization implementation (branch `feat/cutlyra-pro`)

Status: **implemented on a development branch, not released.** The submitted 0.1.1
candidate (AAB `eb87a0b1…`, source `f750b60b`) is untouched; this branch does not build or
alter it.

## 1. Audit: what exists, what stays free

Read from the shipped tree (`packages/editor-core`, `packages/mobile-ui`, `apps/mobile`).

Free forever — nothing in this branch gates any of it:

- project create/open/rename/delete/duplicate, thumbnails, autosave, undo/redo, crash recovery
- import (video/audio/image), missing-media detection, permissions recovery
- timeline editing: trim, split, delete, duplicate, reorder, multi-track, snapping, speeds,
  reverse, freeze frame, transitions, crop/rotate/flip, keyframes
- audio: import, volume/mute, fades, ducking, waveforms, long audio
- text, stickers/emoji, animated stickers, filters, effects, opacity/transform
- all export presets currently offered (480p→4K), batch-free single export
- backup/restore, privacy screen, offline use

New in this branch (Pro): **brand kits** (named colour + font sets applied to text
clips), with templates and batch export designed and scheduled next.

## 2. Design: smallest valuable set first

Pro is a **one-time non-consumable** (`cutlyra_pro`). Brand kits ship first because they
are pure, local, and cannot put a project or an export at risk:

| Feature | Ships now | Why this order |
| --- | --- | --- |
| Brand kits | yes | pure param projection onto existing text elements; no new pipeline |
| Reusable templates | designed | needs project-level serialisation reuse (backup format) |
| Batch export | designed | needs a job queue over the existing single-export engine |

Brand kit model (`packages/editor-core/src/pro/brand-kit.ts`) writes only
`fontFamily`, `color`, `background.enabled`, `background.color` — keys that already exist
on a text element. Applying a kit is therefore an ordinary undoable edit; a kit can never
change content, timing or geometry. `brandKitDiffKeys` exists so the command layer can
reject any diff that leaks outside those four keys.

## 3. Play Billing integration

- **Native**: `apps/mobile/android/app/src/main/java/app/cutlyra/editor/billing/CutlyraBillingPlugin.kt`
  (Capacitor plugin, Play Billing **9.2.1**). It only reports facts: owned product ids,
  pending product ids, purchase token, or the store's error code.
- **Why 9.2.1 and not 7.1.1 or 8.0.0**: Google's migration guidance is that Billing
  Library 7 can no longer be used to publish app updates after 1 November 2026, and new
  apps must target a supported version. 8.0.0 was the first migration (from 7.1.1); it
  cost two mechanical adaptations — `queryProductDetailsAsync` yields a
  `ProductDetailsResult` with a *nullable* `productDetailsList`, and connection recovery
  is `enableAutoServiceReconnection()`. The 8 → 9 step added three more, all verified
  against the Play Billing 9 documentation rather than guessed:
  - `enablePendingPurchases()` with no argument is **removed**. 9 requires
    `PendingPurchasesParams.newBuilder().enableOneTimeProducts().build()`. Without it the
    client cannot be built at all.
  - One-time products can carry several purchase options, each with its own
    `offerToken` on `ProductDetails.oneTimePurchaseOfferDetailsList`. The plugin passes
    the first option's token to `BillingFlowParams` when the list is non-empty and
    omits it when empty, which is what the multi-option docs require and what a plain
    single-option product also accepts.
  - `purchase.productsList` replaces the deprecated `skus` list, and Play is allowed to
    reclassify a blocked Play Store as response code 3 instead of a generic error — the
    second one is why `isStoreUnavailable` exists in the TypeScript layer.
- **Seam**: `packages/native-bridge/src/billing.ts` is the only file that touches
  `@capacitor/*` for billing (the repo bans Capacitor imports outside native-bridge, and
  lint enforces it — this was a real finding while building it).
- **Rules**: `packages/editor-core/src/pro/entitlements.ts` (pure) + `pro-store.ts`
  (cache + port). Entitlement is decided in TypeScript so it is testable without Android
  and identical across platforms.
- **Acknowledgement**: a purchase is acknowledged inside the plugin as soon as Play
  reports `PURCHASED`, so an interrupted UI cannot cause an auto-refund. Acknowledgement
  is retried by design rather than once: the Pro store refreshes on every boot, and
  `refresh()` re-acknowledges anything the account owns but Play still reports as
  unacknowledged. A failed ack therefore retries on the next launch instead of silently
  triggering a refund after three days.
- **No timeout on the purchase sheet.** An earlier implementation raced the plugin call
  against a 15-second timer. That is wrong on a real store: the sheet can legitimately
  stay open for minutes (add-card flow, bank step-up, delayed approval), and losing the
  race produced a false "purchase failed" while Play was still working. The purchase now
  awaits the plugin's settled call, which resolves in `onPurchasesUpdated`.
- **Process death mid-purchase** is not a special case: there is nothing to resume
  locally, so the next boot's refresh asks Play what the account actually owns. The state
  that matters lives in Play, not in the app.
- **`ITEM_ALREADY_OWNED`** maps to "purchase started", not to an error: the account owns
  the item, so the UI moves straight to the owned state rather than showing a failure.
- **Localized pricing**: the sheet is Play's own, so the price shown is the localized one
  for the user's country. The app never hardcodes a price; the panel says "Unlock Pro" and
  the store sheet carries the amount.
- **Restore / reinstall / refund / pending** are handled by
  `reduceStoreOutcome` (see §4) and covered by tests.

### Purchase lifecycle audit (against Play Billing 9.2.1 docs, 2026-12-30)

Every row below was checked by reading the shipping code path, and every row that can be
proven without Play has an automated test. "Proven by" names what actually ran; "ROB"
means the row needs a real Play transaction (see `PLAY_CONSOLE_PRO_SETUP.md` §4).

| # | Play lifecycle case | Code path | Behaviour | Proven by |
| --- | --- | --- | --- | --- |
| 1 | `PURCHASED` arrives via `onPurchasesUpdated` | `snapshotFrom` → `outcome="purchased"` → `toPurchaseStart` → `refresh()` | Entitlement comes from the store query, not from the callback payload | `billing-outcome` + `pro-store` tests; ROB |
| 2 | Purchase made while app backgrounded, sheet callback lost | `handleOnResume` re-queries and resolves the held call, else emits `purchaseUpdated` | Buy button can never stay locked; grant only if Play says `PURCHASED` | `pro-store` stale-refresh tests; ROB |
| 3 | `PENDING` (slow card / family approval) | `snapshotFrom` puts the id in `pending`, never in `owned` | `pending: true`, no Pro, no revocation of existing Pro, buy button inert | `entitlements` pending tests (`pending never grants`) |
| 4 | Pending → approved after a few minutes | resume query / `purchaseUpdated` / Restore | Pro appears on the next authoritative answer | `reduceStoreOutcome` ok-path tests; ROB |
| 5 | Pending → declined | Play reports neither owned nor pending | Pending lock clears on the next real answer; no entitlement | `entitlements` tests |
| 6 | `USER_CANCELED` on the sheet | `purchase()` resolves `outcome="cancelled"`; `buy()` treats it as neutral | No error banner, no pending lock, entitlement untouched, retry possible | `pro-store` cancel test |
| 7 | `ITEM_ALREADY_OWNED` | resolves `outcome="already_owned"` → `toPurchaseStart` → `started` | Treated as ownership, refreshes and confirms; never a purchase error | `billing-outcome` tests |
| 8 | Declined payment / ineligible account | `subResponseCode` 1 and 2 mapped to friendly copy | No Pro granted, friendly text, no raw Play debug string | `billing-outcome` decline tests |
| 9 | Acknowledgement fails | `acknowledgeIfNeeded` on every query | Retried on every query/resume, so a lost ack cannot cost the purchase at the 3-day production deadline | code review; ROB |
| 10 | Process death mid-purchase | Nothing is persisted locally before Play answers | Boot query asks Play; a pending attempt grants nothing | `pro-store` hydrate tests; ROB |
| 11 | Restore / reinstall | `restore()` is the same authoritative query | Owner regains Pro without re-buying; local kits are not restored (they died with the reinstall) | `pro-store` restore tests; ROB |
| 12 | Refund without revoke | Play still reports the item owned | Deliberately follows Play's owned answer (documented, not a bug) | `entitlements` tests |
| 13 | Refund with revoke | Definitive "not owned" answer | The only revoking path; message shown; editor/export stay free; local kits kept | `entitlements` revoke tests; ROB |
| 14 | Store unavailable (no Play Store) | code 3 → `isStoreUnavailable` | Buy is disabled, friendly copy, no raw `3:` string, Restore still offered | `billing-outcome` + `pro-panel` tests; device-verified on the Play-less 16 KB emulator |
| 15 | Offline start with cached Pro | `cacheToState` applied before first render | Pro active from cache, never revoked by a failed query | `pro-store` hydrate tests |
| 16 | Two refreshes in flight | `refreshGeneration` monotonic guard | An older answer can never overwrite a newer one | `pro-store` ordering test |

Still unproven without a Play transaction: that the product/signature is recognised,
that the sheet actually opens, that Play emits the codes as mapped, that ack reaches
Play inside the deadline, and that Play reports owned/not-owned after reinstall and
refund. Those are **ROB** and are listed as owner actions, not as passes.


### Purchase-token verification and tampering (honest limits)

The client is the only verifier today. Concretely:

- The plugin returns the purchase token, and the TypeScript layer decides entitlement
  from what Play reports. On a rooted device with a patched WebView an attacker can
  forge that answer. **Only the Pro features are exposed** (brand kits today, templates
  and batch export when they exist) — projects, media, editing, export and recovery are
  free and ungated, so a forged entitlement gains styling, not user data.
- The token is stored next to the entitlement flag purely as evidence for a future
  server check; it is not a secret and grants nothing on its own.
- Acknowledge-then-verify ordering matters: the item is acknowledged so the user is not
  auto-refunded, which means Play considers the purchase final even if the client later
  fails to persist it. The boot refresh is what heals that case.

**Recommended zero-cost verification upgrade, when it is worth it.** Google's
`purchases.products.get` (Android Publisher API) with a service account is the
authoritative check. It does not require an always-on server: a scheduled GitHub Action
(or a manual release-time run) can pull the purchase tokens the app writes to a
user-chosen export and verify `purchaseState == 0` plus `acknowledgementState == 1`.
This stays inside the zero-budget constraint and gives a real verdict for refunds and
chargebacks, at the cost of being asynchronous rather than in-app. It is **not
implemented** — it needs a Play Console service account that does not exist yet.

## 4. Offline and unlock-safety rules

The single most important rule: **Pro gating never touches existing functionality.** If
the entitlement cache is corrupt, missing or stale, the user still opens, edits and
exports. Only brand kits/templates/batch export consult `state.pro`.

| Situation | Behaviour |
| --- | --- |
| Cold start, cache says Pro | Pro is applied synchronously, then the store is asked in background (no "buy" flash) |
| Offline (`offline` outcome) | Keep the cached answer; `verifiedAt` is not advanced; UI says offline |
| Store error (thrown or non-OK) | Keep the cached answer; surface the store message |
| Pending purchase | `pending: true`, no entitlement yet, buy button inert, existing Pro never revoked |
| Purchase sheet interrupted | `markFailure` clears `pending`, entitlement unchanged |
| Definitive "not owned" (refund) | The only revoking path; message "Purchase is no longer active on this account" |
| Corrupt / future-schema cache | Read as no entitlement (never grants), app keeps working |
| Cache write fails (private mode) | Works for the session; no crash |
| Stale refresh (older answer arrives last) | Ignored: a refresh that started earlier can never revoke a newer owned answer (regression-tested) |

### Where Pro lives in the app

- Entry point: the **Cutlyra Pro** button in the home footer → `Screen` name `pro` →
  `ProScreen`, which reuses the existing `kc-privacy` page shell (same as Backup &
  restore) and renders `ProPanel`.
- Boot: `AppRoot` hydrates the cached entitlement and then calls `refresh()` once, so a
  reinstall with a live purchase unlocks Pro without the user pressing anything. That
  same refresh is the acknowledgement retry described above.
- Brand kits persist through `apps/mobile/src/pro/kit-storage.ts` (localStorage), which
  wraps `packages/editor-core/src/pro/brand-kits-store.ts` — schema-versioned, tolerant
  of the older bare-array shape, capped at 50 kits, and never throws on corrupt input.
- **Applying a kit is a real edit.** `packages/editor-core/src/pro/apply-kit.ts` reads
  the live selection, keeps only text clips, and dispatches ONE `UpdateElementsCommand`
  for the whole selection. Consequences that are tested rather than assumed: multi-clip
  apply is a single undo step, undo restores every clip, redo re-applies, params the kit
  does not own are preserved, and a video-only selection writes nothing. The panel's
  Apply button is enabled from the same predicate the command uses, so the two cannot
  disagree.

## 5. Network behaviour (privacy + Data Safety delta)

New: **Google Play Billing**. The app itself still makes no HTTP calls, has no account,
no analytics, no ads, no telemetry.

- What leaves the device: only what the Play Billing client sends to Google Play — product
  id, purchase token, and the standard Play services handshake. Cutlyra never sees or
  transmits payment details.
- When: on launch (background entitlement refresh), on "Unlock Pro", on "Restore
  purchase". All three are no-ops offline and never block the editor.
- Data stored locally: `cutlyra.pro.entitlement.v1` in WebView localStorage — a boolean,
  a source label, a timestamp and the purchase token. Cleared with app data.
- **Data Safety form: unchanged answer for "does your app collect or share user data" =
  No.** Purchases are processed by Google Play under Google's own policy; the developer
  does not receive personal data. The Play Console "App content → Payments" declaration
  must state that the app sells a one-time digital item via Play Billing.
- Privacy policy: needs one added paragraph (drafted below) before launch.

Draft privacy paragraph:

> **Purchases.** Cutlyra Pro is a one-time purchase processed entirely by Google Play.
> When you buy or restore, the app asks Google Play what your account owns and stores the
> answer (and the purchase token) on your device so Pro keeps working offline. We do not
> receive your name, payment details or any other personal data, and we operate no server.

Play Billing policy compliance notes: the purchase is a one-time non-consumable (not a
subscription), priced and localized by Play; no external payment links; no
"restore" dead-end (a Restore button is always visible while Pro is inactive).

## 6. Tests

All in `packages/editor-core/src/pro/__tests__` and
`packages/mobile-ui/src/components/pro`, run by the repo's normal `bun test`.

| Requirement | Test |
| --- | --- |
| purchase | `grants Pro on a completed purchase`, store test `purchases, then confirms with the store and caches the answer` |
| restore | `restores an entitlement the store reports as owned`, `restores after a reinstall from an empty cache` |
| reinstall | `keeps Pro after a reinstall once the cache is read back` |
| failure | `survives a failed purchase without changing entitlement`, `keeps Pro when the store throws instead of answering` |
| interrupted billing | `keeps an interrupted purchase non-fatal`, `survives an interrupted purchase (port throws mid-sheet)` |
| offline use | `keeps Pro when the store cannot be reached (offline)`, `survives an offline refresh without losing Pro` |
| pending | `does not grant Pro while a purchase is pending`, `treats a pending purchase as neither owned nor a failure` |
| refund | `revokes only on a definitive not-owned answer (refund)` |
| never lock out | `ignores a cached non-entitlement on read`, `does not let a corrupt cache grant Pro`, `keeps Pro when the store cannot be reached` |
| UI gate | `ProPanel` 18 cases: inactive→buy+restore, active→kits+apply, no selection→disabled apply, pending→inert, offline→no upsell, feature-not-ready→buy disabled + warning, store-unavailable→friendly copy with no raw code, empty state, refused save keeps the form and the draft |
| brand kit form | create, edit, cancel, rename, name validation, hex validation, plate on/off, delete needs confirmation, delete of the open kit closes the form, 50-kit cap disables "+ New kit" |
| brand kit purity | 9 cases: validation, four-key projection, no background when absent, no mutation, diff guard, idempotence |
| brand kit store | 13 cases: parse/serialize round-trip, bare-array migration, unknown schema refused, cap at 50, corrupt input never throws, duplicate ids dropped, update preserves id/createdAt/position, rename, remove, write-failure surfaced |
| purchase outcome mapping | `billing-outcome` 11 cases: purchased/pending/cancelled/already-owned/failed, sub-response decline copy, code-3 store marker preserved, plugin-throw fallback, no raw Play debug text |
| feature readiness | 3 cases: passes on a healthy device, fails when the kit projection breaks, fails when the storage probe fails — the gate that disables purchase |
| kit application (real engine) | 10 cases: writes the kit's keys, preserves foreign params, no invented background, multi-clip single undo, redo, listener notification, video-only no-op, mixed selection styles text only, empty selection, panel/command agreement |
| stale response | `does not let an older refresh answer revoke a newer owned answer` (fails without the guard) |
| cache shape | `ignores a cached non-entitlement on read`, `does not let a corrupt cache grant Pro` — the cache reader takes `unknown` and narrows |

## 7. Play product configuration (owner action, not code)

| Field | Value |
| --- | --- |
| Product ID | `cutlyra_pro` |
| Type | One-time product, **non-consumable** (not a subscription) |
| Price | Set in Play Console, localized by Play — the app never hardcodes a price and shows the store's localized string |
| Entitlement | Permanent once acknowledged; restored on reinstall by the boot refresh |
| Refunds | Play-side. A definitive "not owned" revoke is the only path that removes Pro |

Steps that only the owner can do: create the product in Play Console → activate it → add
the licence tester(s) → upload the candidate to a testing track. Until then purchase,
restore and refund stay **BLOCKED** (no product exists to buy).

## 8. What is not done (honest scope)

1. **No real-store verification.** Purchase, restore, pending, refund and reinstall have
   been proven against a fake store port and the real Kotlin plugin compiles, but no
   transaction has ever run against Play: there is no `cutlyra_pro` product and no
   licence tester. Marked BLOCKED, not PASS. The full runbook is
   `PLAY_CONSOLE_PRO_SETUP.md`.
2. **Templates and batch export are designed, not implemented.** The panel sells and
   lists brand kits only; the product description must not promise more.
3. **Brand-kit CRUD could not be exercised on a device.** The UI now exists (create,
   edit, rename, delete with confirmation, validation, 50-kit cap, apply) and is covered
   by 18 panel tests + 13 store tests, but the kit section only renders for an
   entitlement holder, and no entitlement can be obtained until the Play product exists.
   What *was* device-verified is the pre-entitlement Pro screen. So: engine and UI proof
   yes, on-device end-to-end no — the same blocker as (1), not a separate defect.
4. **Kits are device-local.** They live in WebView localStorage and are not part of the
   project file, so uninstalling the app (or clearing app data) loses them, and they do
   not move between devices. Documented rather than silently surprising.
5. **iOS has no billing path.** The bridge is Android-only; on iOS Pro stays inactive
   and nothing is locked (consistent with §4).
6. **Server receipt validation** is not implemented (see §3 for the zero-cost option).

## 9. Branch checkpoint (2026-12-31, final vc3 rebuild)

Everything below describes `feat/cutlyra-pro`, which is kept separate from `main` and
from the submitted 0.1.1 production release. No signing material, package identity or
published artifact was changed.

| Item | Value |
| --- | --- |
| Branch | `feat/cutlyra-pro` |
| Candidate commit | `c4462861e0cafed0e535daf7b8079e2e7e97824a` (`source_dirty: false`, built `2026-12-31T07:07:27.414Z`). Commits after it in this checkpoint are docs/evidence only; `git diff --name-only c4462861..HEAD -- <SOURCE_PATHS>` is empty (see `qa-evidence/final-vc3/source-paths-diff.txt`). |
| Version | **`versionCode 3` / `versionName 0.2.0`** (2 is the highest code already uploaded: both 0.1.1 AABs in `play-artifacts-dl/` dump as vc2) |
| Release APK | 107,749,710 B, sha256 `adee86fb45bccf7bdd522a8202fdc27129f32509d2f3aeadb3b06d9ab8e36f7b`, package `app.cutlyra.editor`, versionCode 3 / 0.2.0 |
| RC3 APK (device twin) | 107,749,718 B, sha256 `c51d137f91b1b0770a34a78217fe1e643e38723af352d8f7d02ab2c16c726062`, package `app.cutlyra.editor.rc3` |
| AAB (Play) | 93,096,685 B, sha256 `fc9a0f04e038692e64d81004e356f8e5ca685d61c00f79aa26c550e9410e0d1b` |
| Signer | `CN=Cutlyra Play Upload`, cert SHA-256 `9001715e20cf3303f14a4a50f2b3ab11550b6543f2bee3158713b88bf5e6bcda` (unchanged) |
| Permissions | Merged release manifest, AAB and both APKs: `INTERNET`, `RECORD_AUDIO`, `com.android.vending.BILLING`, platform `ACCESS_NETWORK_STATE` / `WAKE_LOCK`, AndroidX dynamic-receiver permission; **no `CAMERA`**. Camera and microphone features are `required="false"`. Dumps: `qa-evidence/final-vc3/permissions-summary.txt` |
| Local gates | `scripts/invariants.sh` **green**: build, 0 type errors in all five typecheck targets, headless gate clean, lint 131 (= baseline), **1551 tests / 0 fail**, offline audit clean with 7 documented non-blocking vendor-ML known-gap warnings, bridge-import 0 hits, mouse-event 0 listeners. Focused Pro tests: **100 pass / 0 fail** (292 expect() calls, 8 files). |
| CI | Actual GitHub check conclusions for the pushed candidate are on PR #208; do not infer CI success from local gates. Local gates alone are green. |
| Device | Final rc3 (`versionCode 3 / 0.2.0`) installed over the prior rc3 with data preserved on the 16 KB emulator (`cutlyra_ps16k`, API 35, `PlayStore.enabled = no`). Pro screen: friendly Play-unavailable copy, `Unlock Pro` `enabled=false`, Restore purchase enabled, 0 raw Play codes. Privacy screen: updated no-`CAMERA` copy and Purchases section (31 December 2026). Airplane-mode cold start -> existing project -> editor with Export/Play/Undo/Redo/Add clip/Add audio/Add text; no Cutlyra crash. Evidence: `qa-evidence/final-vc3/device-rc3-check.txt` |
| Real billing | **BLOCKED - NOT RUN.** `cutlyra_pro` does not exist, no licence tester is configured and no Play-capable device is available, so all 16 matrix rows are unrecorded. `scripts/qa/pro-billing-evidence.sh check` reports `0/16` and exits non-zero. `preflight` on the emulator is `BLOCKED` (installed `app.cutlyra.editor` is vc2; its Play Store is a v1.8 stub that cannot transact). |
| Production preservation | `play-artifacts-dl/` matches the pre-build baseline byte-for-byte (`RESULT: MATCH` in `qa-evidence/final-vc3/production-artifacts-preserved.txt`); the submitted 0.1.1 AAB `2a368798...5c72` is untouched. No merge, upload, rollout or policy deploy was performed. |

### What is proven, and what is not

- **Proven without Play:** the entitlement state machine, purchase-outcome mapping,
  brand-kit model/store/panel and kit application as one undoable step, the
  feature-readiness gate, and the final rc3 Play-less device behaviour (unentitled Pro
  screen, updated privacy copy, offline free editor). These are tests and a
  supplementary rc3 check, not real billing verification.
- **Still needed:** a real Play transaction. `cutlyra_pro` does not exist, no licence
  tester is configured, and no sales are active, so purchase, acknowledgement, pending
  (approved/declined), cancel, already-owned, decline, restore, reinstall, refund
  (revoke/no-revoke), offline-entitled/unentitled matrix rows, process-death,
  out-of-app purchase and paid sanity all remain **BLOCKED - NOT VERIFIED**. Runbook:
  `PLAY_CONSOLE_PRO_SETUP.md`; the internal-testing artifact and steps are prepared in
  its section 2 but nothing was uploaded and that upload is not authorized.
- **Brand-kit CRUD on an entitled device is blocked** by the same lack of entitlement:
  the kit section only renders for a Pro holder. Component, store, engine and panel
  tests pass; no fake entitlement cache was injected to bypass the gate.
- **Privacy-policy update and redeploy are blocked on owner authorization** (see
  `DATA_SAFETY_DECLARATION.md`, "Recheck for billing behaviour"). The tracked policy
  files and the live URL were left untouched; the staged patch was not applied.

### Artifact verification (2026-12-31, final vc3 rebuild)

Re-derived from the files on disk rather than trusted from an earlier note:

- `sha256sum` reproduces `adee86fb...e36f7b` (release APK), `c51d137f...c726062` (rc3)
  and `fc9a0f04...e0d1b` (AAB); byte sizes are in the table above.
- `qa-evidence/final-vc3/build-info.json` says `source_commit c4462861`,
  `source_dirty: false`, built `2026-12-31T07:07:27.414Z`. `verify_web_bundle.py` reports
  OK for source (`--require-clean`) and for the release APK, rc3 APK and AAB with
  `--allow-pruned-qa` (the release task prunes 8 internal QA assets).
- `git diff --name-only c4462861..HEAD` restricted to the bundle's `SOURCE_PATHS` returns
  **0 files**, so the later commits changed docs and evidence only - the product code
  that produced these artifacts is what the branch contains.
- `aapt2 badging` / `aapt2 dump permissions` / `aapt2 dump xmltree` / `bundletool dump
  manifest` / `apksigner` / `keytool` all agree on `versionCode 3`, `versionName 0.2.0`,
  the package identities and signer `9001715e...e6bcda`; `android.permission.CAMERA` is
  absent from the merged manifest, AAB and both APKs.
- The earlier `qa-evidence/data-safety-vc3/` directory is superseded: it captured the
  `ff0d3f29` build that still declared `CAMERA`. Final evidence is in
  `qa-evidence/final-vc3/`.
