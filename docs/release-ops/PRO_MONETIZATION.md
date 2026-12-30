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
   by 17 panel tests + 13 store tests, but the kit section only renders for an
   entitlement holder, and no entitlement can be obtained until the Play product exists.
   What *was* device-verified is the pre-entitlement Pro screen. So: engine and UI proof
   yes, on-device end-to-end no — the same blocker as (1), not a separate defect.
4. **Kits are device-local.** They live in WebView localStorage and are not part of the
   project file, so uninstalling the app (or clearing app data) loses them, and they do
   not move between devices. Documented rather than silently surprising.
5. **iOS has no billing path.** The bridge is Android-only; on iOS Pro stays inactive
   and nothing is locked (consistent with §4).
6. **Server receipt validation** is not implemented (see §3 for the zero-cost option).

## 9. Branch checkpoint (2026-12-30)

Everything below describes `feat/cutlyra-pro`, which is kept separate from `main` and
from the submitted 0.1.1 production release. No signing material, package identity or
published artifact was changed.

| Item | Value |
| --- | --- |
| Branch | `feat/cutlyra-pro` |
| Candidate commit | `ff0d3f299899f5d0c791155d1a095d7901e8c081` (`source_dirty: false`) |
| Version | **`versionCode 3` / `versionName 0.2.0`** (2 is the highest code already uploaded: both AABs in `play-artifacts-dl/` dump as vc2) |
| Release APK | 107,749,782 B, sha256 `cdb29c20af20b02eb8af9fc658517d08608fbe278744f72a67f5e74ddc83d4d3`, package `app.cutlyra.editor`, versionCode 3 / 0.2.0 |
| RC3 APK (device twin) | 107,749,790 B, sha256 `54812d30fad1e678f8f3bbe9e12e24effafffc46aaecf8ed55593fcc5a74bb69`, package `app.cutlyra.editor.rc3` |
| AAB (Play) | 93,096,754 B, sha256 `ae651f09c04ba65accbabc9fd5cb8306f068e040bc7b0447ffebd67184c06635` |
| Signer | `CN=Cutlyra Play Upload`, `9001715e20cf3303f14a4a50f2b3ab11550b6543f2bee3158713b88bf5e6bcda` (unchanged) |
| Local gates | `scripts/invariants.sh` green: build, 0 type errors in all five typecheck targets, lint 131 (= baseline), **1551 tests / 0 fail**, offline audit, bridge-import gate, mouse-event gate |
| CI | all 7 checks green on `5adcef7e`; the `0.2.0` candidate is newer and its run is recorded on PR #208 |
| Device | rc3 (`versionCode 3`) installed over the previous install (data preserved) on the 16 KB emulator. Pro screen: friendly copy, `Unlock Pro` `enabled=false`, Restore present, 0 raw Play codes. Offline (airplane mode) cold start → home → project created → editor with Export/Play/Undo/Redo/Add clip, 0 fatal lines (`qa-evidence/offline-rc3-vc3/`) |
| Real billing | **NOT RUN.** `cutlyra_pro` does not exist and no licence tester is configured, so all 16 matrix rows are unrecorded. `scripts/qa/pro-billing-evidence.sh check` reports `0/16` and exits non-zero |

### What is proven, and what is not

- **Proven without Play:** the whole entitlement state machine, purchase-outcome mapping,
  kit CRUD, kit application as one undoable step, the feature-readiness gate, and the
  Play-less device behaviour.
- **Still needed:** a real Play transaction. `cutlyra_pro` does not exist, no
  licence tester is configured, and no sales are active, so purchase/ack/restore/refund
  remain **BLOCKED — NOT VERIFIED**. Runbook: `PLAY_CONSOLE_PRO_SETUP.md`.
- **Also blocked on the owner:** the privacy-policy update and redeploy (see
  `DATA_SAFETY_DECLARATION.md`, "Recheck for billing behaviour").
- **Known limitation recorded:** brand-kit CRUD cannot be exercised on a device until an
  entitlement exists; it is proven at component and store level only.

### Artifact verification (2026-12-30, after the freeze)

Re-derived from the files on disk rather than trusted from the earlier note:

- `sha256sum` reproduces `cdb29c20…` (release APK), `54812d30…` (rc3), `ae651f09…` (AAB).
- `www/build-info.json` still says `source_commit ff0d3f29`, `source_dirty: false`.
- `git diff --name-only ff0d3f29..HEAD` restricted to the bundle's `SOURCE_PATHS` returns
  **0 files**, so the delivered commits changed docs, evidence and the QA script only —
  the product code that produced these artifacts is what HEAD contains.
- `aapt2 badging` / `bundletool` / on-device `dumpsys` all agree on `versionCode 3`,
  `versionName 0.2.0`; signer remains `9001715e…e6bcda`.

Data Safety was re-checked against the shipping artifact, not the intention:
`qa-evidence/data-safety-vc3/` holds the permission dump, a network scan of the **shipping**
mobile bundle (no absolute-URL `fetch`, only a local `./legal/` asset), the WebView and
manifest flags (`allowBackup=false`, no debugging, no relaxed file/mixed-content access),
the exact billing fields read, and the local storage keys. One decision is parked there:
`CAMERA` is declared but never requested.
