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

## 4. Real-billing matrix (16 rows) and how to run it

The matrix is **data**, not prose: `docs/release-ops/pro-billing-matrix.json`. Each row
carries its own `steps`, `expect` and the evidence files it needs, and
`scripts/qa/pro-billing-evidence.sh` refuses to record a pass that is missing them. There
is no second table here on purpose - a hand-maintained copy would drift from the machine
list, and the machine list is the thing that gets checked.

Row ids, in the order to run them:

| id | what it proves | instrument |
| --- | --- | --- |
| `approved` | Cutlyra can actually sell Pro | Test instrument, always approves |
| `acknowledgement` | the ack reached Play before the deadline | (follow-on, wait 4 min) |
| `pending-approved` | pending grants nothing, then completes | Slow test card, approves after a few minutes |
| `pending-declined` | a declined pending purchase clears cleanly | Slow test card, declines after a few minutes |
| `cancelled` | closing the sheet is neutral | any, then back out |
| `already-owned` | code 7 is ownership, not an error | Play Billing Lab code-7 simulation |
| `declined` | a failed payment grants nothing and explains itself | Test instrument, always declines |
| `restore` | an owner is never locked out | Restore purchase |
| `reinstall` | entitlement survives uninstall/reinstall | uninstall + reinstall |
| `refund-revoke` | the only legitimate revocation path | Play Console order management |
| `refund-no-revoke` | documents that Play's owned answer is followed | Play Console refund only |
| `offline-entitled` | offline never revokes, editing still works | airplane mode with Pro active |
| `offline-unentitled` | Pro gating never touches free functionality | airplane mode, not Pro |
| `process-death` | nothing is granted locally from an interrupted attempt | `am force-stop` mid-flow |
| `out-of-app-purchase` | a purchase made elsewhere appears without a re-buy | Play Billing Lab out-of-app |
| `paid-sanity` | the flow on an ordinary account | real card; refund + revoke afterwards |

### Before you start: preflight

```sh
# Refuses to let the matrix start on a device that cannot transact.
bash scripts/qa/pro-billing-evidence.sh preflight
```

It checks the installed build is versionCode >= 3, that a Play Store is present, and that a
Google account is signed in - the three failures that make every row fail for the wrong
reason. It prints `READY`/`BLOCKED` and exits non-zero on blocked. It cannot tell you
whether `cutlyra_pro` exists: that is what row `approved` proves.

Measured on this machine on 2026-12-30, so nobody repeats the investigation:

| Candidate device | Verdict |
| --- | --- |
| POCO `22031116AI` (Android 13, real Play 35.0.15) | **BLOCKED.** It carries `app.cutlyra.editor` **0.1.0 / versionCode 1**, installed 2026-10-31 and signed with a *different* key, so the vc3 release APK cannot replace it (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`) and uninstalling would destroy that build's projects. `app.cutlyra.editor.rc3` is fine for UI checks but useless for billing: Play does not know that applicationId, so `queryProductDetails` fails regardless of whether the product exists. |
| Emulator `cutlyra_ps16k` (16 KB, API 35) | **BLOCKED.** No working Play Store: `com.android.vending` exists at an old version but cannot transact. |
| Emulator `qa54` (`google_apis_playstore_ps16k`, API 37) | **BLOCKED.** It is the right image, but it does not boot on this host (software OpenGL fails), and it would still need a signed-in tester account, which only you can provide. |

So a Play-capable device signed into the licence-tester account, with room for the vc3
release package (`app.cutlyra.editor`, versionCode 3), is a prerequisite the owner must
supply. Do not uninstall the 0.1.0 install on the POCO to make room.

### Running it

```sh
# 1. What am I about to test? Device, installed build, Play presence, signed-in account.
bash scripts/qa/pro-billing-evidence.sh doctor

# 2. After each row, record it. Artefacts are captured, not typed in.
export APK=apps/mobile/android/app/build/outputs/apk/rc3/app-rc3.apk
bash scripts/qa/pro-billing-evidence.sh record approved --result pass --apk "$APK"
# then add the note that makes the row auditable:
bash scripts/qa/pro-billing-evidence.sh annotate approved "alias qa1, always-approves"

# 3. Human-produced artefacts (Play Console order state, export check) get attached.
bash scripts/qa/pro-billing-evidence.sh attach approved order-state order.png

# 4. Completion check. Exits non-zero until every row has a result and every
#    claimed pass has its evidence.
bash scripts/qa/pro-billing-evidence.sh check
```

Results land in `qa-evidence/pro-billing-<date>/`: per-row `device.txt`, `installed.txt`
(package versionCode/versionName, Play Store version, APK sha256), `logcat-billing.txt`,
`screenshot.png`, `note.txt`, plus `rows.jsonl`. Do not commit order numbers, tester
emails or payment details - an alias is enough.

### Play facts that govern these rows

- **Acknowledgement deadline for testers is 3 minutes, not 3 days.** Google Play
  auto-refunds and revokes a licence-tester purchase that is not acknowledged within
  3 minutes. `acknowledgement` is therefore the sharpest row in the matrix and the one
  most likely to expose a real bug.
- **Licence testers can sideload.** Play's test documentation says billing works for a
  licence tester on an app whose package name matches an app already in Play Console, so
  the internal-testing track is optional. The build must still be signed with the Play
  upload key and carry `versionCode` **3 or higher** (2 is already used; Play permanently
  rejects a reused code).
- **The app never hardcodes a price.** The sheet shows Play's localised amount; ₹299 is
  only the suggested India price set on the product.
- **Instruments** available to testers: always approves, always declines, slow approve,
  slow decline, approve-then-chargeback. Users who are *not* testers are charged for real
  on test tracks.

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
