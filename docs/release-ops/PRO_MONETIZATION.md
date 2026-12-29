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
  (Capacitor plugin, Play Billing 7.1.1). It only reports facts: owned product ids,
  pending product ids, purchase token, or the store's error code.
- **Seam**: `packages/native-bridge/src/billing.ts` is the only file that touches
  `@capacitor/*` for billing (the repo bans Capacitor imports outside native-bridge, and
  lint enforces it — this was a real finding while building it).
- **Rules**: `packages/editor-core/src/pro/entitlements.ts` (pure) + `pro-store.ts`
  (cache + port). Entitlement is decided in TypeScript so it is testable without Android
  and identical across platforms.
- **Acknowledgement**: a purchase is acknowledged inside the plugin as soon as Play
  reports `PURCHASED`, so an interrupted UI cannot cause an auto-refund.
- **Localized pricing**: the sheet is Play's own, so the price shown is the localized one
  for the user's country. The app never hardcodes a price; the panel says "Unlock Pro" and
  the store sheet carries the amount.
- **Restore / reinstall / refund / pending** are handled by
  `reduceStoreOutcome` (see §4) and covered by tests.

Server-side receipt verification is **not** used: it requires infrastructure and a
paid backend, which this project does not have. What this means honestly: a rooted
device that patches the app can fake entitlement. Nothing in the app's value (projects,
media, exports) is secret, so the exposure is limited to the Pro features themselves.
This is documented as a known limitation rather than hidden.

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
| UI gate | `ProPanel` 5 cases: inactive→buy+restore, active→kits+apply, no selection→disabled, pending→inert, offline→no upsell |
| brand kit purity | 6 cases: validation, four-key projection, no background when absent, no mutation, diff guard, idempotence |

## 7. What is not done (honest scope)

1. **No device/store verification.** Play requires a configured in-app product and a
   licence-tester account; neither exists yet, so purchase, restore and refund have only
   been proven against a fake store port. Marked BLOCKED, not PASS.
2. **Templates and batch export are designed, not implemented.** The panel lists only
   brand kits today.
3. **App-level wiring** (mounting `ProPanel`, persisting kits, calling the text-update
   command) is the next commit; the components and domain are ready.
4. **Server receipt validation** is out of scope for a zero-cost release (see §3).
