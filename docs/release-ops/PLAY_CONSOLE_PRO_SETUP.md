# Cutlyra Pro — Play Console product setup and real-billing test guide

Status: **PREPARED, NOT EXECUTED (owner-only).** Nothing in this document has been
performed: no product exists in Play Console, no build has been uploaded, no sales
are active, and no money has been spent. It is a step-by-step runbook for the owner
to create the `cutlyra_pro` one-time product, add licence testers, and verify real
purchase / restore / pending / cancel / decline / refund behaviour on a device that
has Google Play.

Sources: Google Play Billing Library 9.2.1 documentation saved 2026-12-30 under
`%TEMP%\opencode\billing-docs\` (`integrate.txt`, `lifecycle-one-time.txt`,
`test-setup.txt`, `test-one-time.txt`, `migrate-v9.txt`, `release-notes.txt`) and the
Play Console help pages they link to ("Test in-app billing with application
licensing", support answer 6062777; "Refund or revoke a test purchase", support
answer 2741495). Play Console navigation labels change; use the Console search box
if a path below differs in your Console version.

The app-side behaviour this guide verifies is documented in `PRO_MONETIZATION.md`
(§3 Billing lifecycle, §5 privacy, §7 product configuration).

---

## 0. What must already be true before starting

| Prerequisite | Why |
| --- | --- |
| You are an owner/admin of the Play Console account that owns `app.cutlyra.editor` | Only the owner can create/activate products, add testers and refund/revoke. |
| A payments / merchant profile is set up on the Play Console account | Google Play requires a merchant account before a paid one-time product can be activated and sold. |
| A physical Android phone (or Play-enabled emulator image) with the current **Google Play Store** app, signed into a Google account | The 16 KB emulator image used for UI verification (`google_apis_ps16k`) has **no Play Store**, so it can never make a real Play purchase or restore. |
| A test Google account that is **not** your main Play Console owner account where possible | Licence testers get test payment instruments; keep the buyer account separate from the developer account. |
| The Pro candidate APK/AAB signed with the **same upload key** (`CN=Cutlyra Play Upload`, cert SHA-256 `9001715e…bcda`) | Real billing only works for an app whose package name matches the Play Console app and whose signature Play recognises (licence testers may sideload; see §3). |

**Do not upload the `rc3` test build.** Its package is `app.cutlyra.editor.rc3`
(application ID suffix), which Play does not know. Real-billing tests must use the
`release` build with package **`app.cutlyra.editor`**.

**Version code warning.** The submitted production 0.1.1 release already uses
`versionCode 2`. Play rejects an upload with a version code that has already been
used, so any build uploaded to a Play track from this branch needs a **newer
versionCode** (owner decision; the release candidate built for this branch still
says 0.1.1 / 2 until a release manager bumps it). Sideloading for licence testers
(§3) does not require an upload.

---

## 1. Create the one-time product (owner action)

Play Console → Monetize → Products → **One-time products** (older consoles say
"In-app products") → **Create product**.

| Field | Suggested value | Notes |
| --- | --- | --- |
| Product ID | `cutlyra_pro` | Must match `PRO_PRODUCT_ID` in `packages/editor-core/src/pro/entitlements.ts` and `CutlyraBillingPlugin.kt`. A product ID cannot be changed after creation and cannot be reused for a different product. |
| Name | `Cutlyra Pro` | Shown on the Play receipt/order. |
| Description | `Unlock brand kits: save your title font, text colour and optional background plate once, then apply them to any text clip. One-time purchase. Projects, editing, import and export stay free.` | Keep it to what ships: **brand kits only**. Do not mention templates or batch export; they are not implemented. |
| Product type | One-time product, **non-consumable** (not a subscription) | The app never consumes the purchase; it is owned until refunded/revoked. |
| Price — India | **₹299 suggested** (INR 299) | Owner decides the final price. The app never hardcodes a price: Play's purchase sheet shows the localized amount. Set other countries manually or let Play auto-convert; confirm tax-inclusive/exclusive display in the sheet. |
| Status | **Inactive** until you are ready to test, then **Activate** | Licence testers can only buy an **active** product. Google Play only lets you purchase active products. |

Write down the final price and activation date in the owner sign-off at the bottom.

> The product description shown in the Play purchase sheet is what the user sees in
> the sheet; the in-app Pro copy says only "One-time purchase" and brand kits. Keep
> both consistent.

---

## 2. Upload a billing-capable build (only if you will test through Play)

1. Build the release variant from a commit after `d946ee9b` on `feat/cutlyra-pro`
   with the release signing env vars set (see `NEXT_ACTION.md` build recipe; never
   commit passwords).
2. Bump `versionCode` above the highest code ever uploaded (production 0.1.1 is
   `versionCode 2`). This is an owner/release decision and is **not** done by this
   runbook.
3. Play Console → Test and release → Testing → **Internal testing** → create release
   → upload the AAB → add the tester Google accounts → roll out to internal testers.
   An app on the internal track can take a few hours to become available to testers.
4. Alternatively, licence testers may sideload the release APK (§3): Google's
   billing test documentation states licence testers bypass the "signed and uploaded
   to Google Play" check, so a sideloaded build with the matching **package name**
   (`app.cutlyra.editor`) and test accounts works without uploading that version.
   The app must already exist in Play Console (it does: 0.1.1 was submitted).

---

## 3. Add licence testers (owner action)

1. Play Console → open **License testing** (use Console search:
   "License testing"; older layouts: Setup → License testing; newer layouts place it
   under Test and release → Testing).
2. Add each tester's Google account email. Set the licence response to
   **RESPOND_NORMALLY** (licensed) so Play treats the account as a licence tester.
   Save.
3. If installing via the internal test track, also add the same email under
   **Internal testing → Testers**, save, and have the tester open the opt-in link
   and accept.
4. On the test phone: sign into the **tester** Google account in the Play Store app
   (Play Store → profile → switch account). If several accounts are signed in, Play
   uses the account that downloaded the app; if none did, the first account on the
   device.
5. Optional but recommended for edge cases: install **Play Billing Lab**
   (`com.google.android.apps.play.billingtestcompanion`) from Play, signed into the
   same tester account. It can override Play country, simulate `BillingResult`
   response codes and test out-of-app purchases. Its overrides expire after 2 hours;
   clear Play Store cache if a change does not take effect.

Licence testers see **test payment instruments** in the Play purchase sheet
("Test instrument, always approves", "Test instrument, always declines", "Slow test
card, approves after a few minutes", "Slow test card, declines after a few minutes",
"Test card, approves then charges back"). Test purchases show a test notice across
the purchase dialog and are not real charges, but **users who are not licence testers
are charged for real** on test tracks.

---

## 4. Real-billing test matrix and expected Cutlyra behaviour

Run every row on the test phone with the release APK/AAB (`app.cutlyra.editor`).
After each step, record: date/time, device model + Android version, Play Store
version, APK sha256, tester account (pseudonym is fine), the test instrument used,
and logcat lines for `CutlyraBilling` / `BillingClient` / `BillingService`. Do not
publish order numbers or personal account details in the repository.

| # | Scenario | How to run it | Expected Cutlyra behaviour |
| --- | --- | --- | --- |
| 1 | **Approved purchase** | Home footer → Cutlyra Pro → **Unlock Pro** → choose **Test instrument, always approves** → complete purchase. | Sheet completes; panel badge becomes **Active** ("Pro is active on this account"); Brand kits section appears. `cutlyra.pro.entitlement.v1` in WebView localStorage has `pro: true` and the purchase token. Order appears in Play Console. |
| 2 | **Acknowledgement within 3 minutes** | Immediately after row 1, wait ≥ 4 minutes, then check the order in Play Console and reopen the app. | For licence testers Google Play **auto-refunds a purchase that is not acknowledged within 3 minutes** (not 3 days). The order must NOT be refunded; the app is still Active after reopening. The plugin acknowledges inside `snapshotFrom` when it sees `PURCHASED`, and retries ack on every query/resume. |
| 3 | **Force-stop / restart persistence** | With Pro active: `adb shell am force-stop app.cutlyra.editor`, relaunch, open Cutlyra Pro. | Still **Active** immediately from the saved entitlement; no "Unlock Pro" flash. |
| 4 | **Offline access** | With Pro active: airplane mode ON, force-stop, relaunch, open Cutlyra Pro and apply a kit to a text clip. | Pro stays active from the cached entitlement; status line says it is active from the saved entitlement; no revocation. |
| 5 | **Already owned** | With Pro active the Unlock Pro button is not shown. To exercise code 7, use Play Billing Lab's response-code simulation (or attempt to buy the same product again from a second install/session where Play reports `ITEM_ALREADY_OWNED`). | `already_owned` is treated as owned/start ("started"), the app refreshes and confirms Pro; it never shows a purchase error. |
| 6 | **Cancelled sheet** | If Pro is not active: tap **Unlock Pro**, then close/back out of the Play sheet without paying. | No error banner, badge stays **Not active**, no pending lock; **Unlock Pro** can be tapped again. |
| 7 | **Declined payment** | Not active: tap **Unlock Pro** → **Test instrument, always declines** (record the `subResponseCode` from logcat; Play Billing Lab can also inject specific response codes). | Purchase fails with a friendly message (insufficient-funds copy when `subResponseCode` is 1, otherwise the generic "Google Play couldn't complete the purchase…" copy). Never grants Pro; **Unlock Pro** becomes tappable again; no raw Play debug text appears. |
| 8 | **Pending → approved** | Not active: tap **Unlock Pro** → **Slow test card, approves after a few minutes** → complete checkout. | Immediately after the sheet: badge **Pending**, status "Play is still processing your purchase…", **Unlock Pro** disabled, **no Brand kits section** and no Pro access. Force-stop/relaunch while pending: still not Pro. After a few minutes bring the app to the foreground (or tap **Restore purchase**): resume query / `purchaseUpdated` / visibility refresh picks up the approved purchase and the panel becomes **Active**. |
| 9 | **Pending → declined** | Not active: buy with **Slow test card, declines after a few minutes**. Wait, then resume/relaunch. | While pending: same as row 8 (no Pro). After the decline: no Pro entitlement, pending lock clears after the next authoritative query, and a new purchase can be started. No crash. |
| 10 | **Restore after reinstall** | With a purchased/owned test purchase: uninstall the app (this clears localStorage), reinstall the release build with the same tester account, launch and open Cutlyra Pro. | Boot refresh asks Play; the panel becomes **Active** without tapping anything (and **Restore purchase** also works). Brand kits that were only stored locally are gone with the uninstall — expected; entitlement is restored. |
| 11 | **Refund / revoke** | Play Console → **Order management** → find the test order → refund and **revoke entitlement** (support answer 2741495). Then foreground/relaunch the app. | The next authoritative query returns "not owned": Pro is revoked while the editor/exports stay free; the panel shows "Purchase is no longer active on this account". Locally stored brand kits are not deleted. For a repeat test, re-buy after revocation. A refund **without** revoke leaves Play reporting the item as owned; the app deliberately follows Play's owned answer. |
| 12 | **Process death mid-flow** | Start a purchase and kill the app process (`adb shell am force-stop`) while the sheet/pending state is active; relaunch. | Nothing is granted locally from the interrupted attempt; the boot refresh asks Play and grants only if Play reports `PURCHASED`. A licence-tester purchase killed before acknowledgement is auto-refunded by Play after 3 minutes; the next query then sees no owned item. |
| 13 | **Out-of-app purchase** | Use Play Billing Lab's out-of-app purchase test (or a second device with the same tester account) while the app is backgrounded/stopped. | On return/resume, the plugin's resume query / `purchaseUpdated` event triggers a refresh and Pro becomes Active. |
| 14 | **Non-licence-tester sanity (optional, costs real money unless refunded)** | On a non-tester account on an internal-testing install, make a real purchase, verify it is granted/acknowledged, then refund/revoke it in Play Console. | Real purchase flow grants Pro; refund + revoke removes it on next query. Only do this when you are prepared to pay and then refund; it is the only row that spends money. |

### What unit tests already cover vs what these rows add

- Covered by automated tests (no Play needed): mapping of every native outcome and
  response code to store actions and friendly copy, pending never granting Pro,
  cancel being neutral, already-owned refreshing, offline keeping the cache, refund
  revoking only on a definitive answer, stale refresh ordering, brand-kit CRUD,
  validation, 50-kit cap, storage failure handling, and kit application as a single
  undoable edit.
- Only a real Play transaction can prove: Play recognises the product/signature,
  the purchase sheet opens, Play actually reports `PURCHASED`/`PENDING` codes as
  mapped, acknowledgement reaches Play in time, and Play returns owned/not-owned
  after reinstall/refund.

**Nothing in this matrix has been run.** Until the owner completes it, the honest
status of real purchase / restore / pending / refund is **BLOCKED — NOT VERIFIED**,
not PASS.

---

## 5. Evidence to keep (owner)

Store under `qa-evidence/pro-real-billing-<date>/` (do not commit secrets, order
IDs or personal payment details):

- `README.md` with commit SHA, APK/AAB sha256, signer cert, package name,
  versionCode, device model/Android/Play Store version, tester account alias, date.
- Screenshots of the Pro panel at each matrix row (Active / Pending / error /
  revoked), and Play Console order state (paid / pending / refunded / revoked).
- `logcat` excerpts around `CutlyraBilling`, `BillingClient`, `BillingService` (the
  plugin never logs purchase tokens; keep it that way).
- A signed/dated note of which rows passed, which failed, and any raw Play message
  or sub-response code observed that the friendly-copy mapping did not anticipate.

## 6. Owner sign-off (fill in after running)

- Product `cutlyra_pro` created and active: date __________ price India __________
- Merchant/payments profile confirmed: yes / no
- Test accounts added as licence testers: yes / no — count ______
- Internal track (if used) versionCode ______
- Rows passed: 1 2 3 4 5 6 7 8 9 10 11 12 13 14 (circle)
- Failures / follow-ups: ______________________________________________
- I confirm no sales were activated / no production rollout was made as part of
  testing: yes / no
