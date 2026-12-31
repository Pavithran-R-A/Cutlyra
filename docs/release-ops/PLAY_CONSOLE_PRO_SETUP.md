# Cutlyra Pro — Play Console product setup and real-billing test guide

Status: **PREPARED, NOT EXECUTED (owner-only).** Nothing in this document has been
performed: no product exists in Play Console, no build has been uploaded, no sales
are active, and no money has been spent. No upload, rollout or policy deploy is
authorized by this document. It is a step-by-step runbook for the owner to create the
`cutlyra_pro` one-time product, add licence testers, optionally upload the signed
`versionCode 3 / 0.2.0` AAB to **internal testing only**, and verify real
purchase / restore / pending / cancel / decline / refund behaviour on a device that
has Google Play.

Candidate under test: `feat/cutlyra-pro`, `versionCode 3` / `versionName 0.2.0`,
package `app.cutlyra.editor`, signed with the Play upload key. Exact source commit,
sizes, sha256 checksums and final-artifact verification are recorded in §2.1 and
`qa-evidence/final-vc3/`.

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

**Version code.** The submitted production 0.1.1 release uses `versionCode 2`; the
branch candidate is **`versionCode 3` / `versionName 0.2.0`**. Play permanently rejects
a reused version code, so never upload a build with code 2 or lower. The signed 0.1.1
production AAB in `play-artifacts-dl/` is preserved and must not be overwritten. Sideloading
the release APK for licence testers (§3) does not require an upload; `rc3` is never valid
for billing because its applicationId is unknown to Play.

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

## 2. Internal-testing upload (owner action; not yet authorized)

**Do not upload anything yet.** This section is ready to execute only after the owner
explicitly authorizes an internal-testing upload and has configured `cutlyra_pro` and
licence testers. It authorizes no other track: no closed, open or production rollout.

### 2.1 Exact artifact to upload

Build output on this host: `apps/mobile/android/app/build/outputs/bundle/release/app-release.aab`.

| Field | Value |
| --- | --- |
| Source commit | `c4462861e0cafed0e535daf7b8079e2e7e97824a` (clean product tree, `source_dirty: false`, built `2026-12-31T07:07:27.414Z`; see `qa-evidence/final-vc3/build-info.json`) |
| Package / version | `app.cutlyra.editor`, `versionCode 3`, `versionName 0.2.0` |
| AAB size / sha256 | 93,096,685 B / `fc9a0f04e038692e64d81004e356f8e5ca685d61c00f79aa26c550e9410e0d1b` |
| Signing certificate (upload key) | `CN=Cutlyra Play Upload`, cert SHA-256 `9001715e20cf3303f14a4a50f2b3ab11550b6543f2bee3158713b88bf5e6bcda` |
| Release APK size / sha256 (sideload alternative) | 107,749,710 B / `adee86fb45bccf7bdd522a8202fdc27129f32509d2f3aeadb3b06d9ab8e36f7b` |
| RC3 APK size / sha256 (device twin; never upload or use for billing) | 107,749,718 B / `c51d137f91b1b0770a34a78217fe1e643e38723af352d8f7d02ab2c16c726062` |
| Permissions in merged release manifest | `INTERNET`, `RECORD_AUDIO`, `com.android.vending.BILLING`, platform `ACCESS_NETWORK_STATE`, `WAKE_LOCK`, AndroidX dynamic-receiver permission. **No `CAMERA`.** |

Verify before uploading (from the repo root on Windows/PowerShell or Git Bash; never
print signing passwords):

```sh
sha256sum apps/mobile/android/app/build/outputs/bundle/release/app-release.aab
# must equal the AAB sha256 in the table above and qa-evidence/final-vc3/sha256sums.txt
```

The exact dumps (merged manifest, `aapt2 dump permissions`, `bundletool dump manifest`,
`apksigner`/keytool signer, build-info, `SOURCE_PATHS` diff, production AAB preservation)
are in `qa-evidence/final-vc3/`.

### 2.2 Upload steps (internal testing only)

1. Sign in to the Play Console account that owns `app.cutlyra.editor` and confirm
   `cutlyra_pro` exists and is **Active** (§1) and the tester account is listed under
   **License testing** with response `RESPOND_NORMALLY` (§3).
2. Go to **Test and release → Testing → Internal testing**. Create a new release (or
   edit the current internal release).
3. If Play asks about app signing, keep **Play App Signing** enabled; upload
   `app-release.aab` (the signed `versionCode 3 / 0.2.0` bundle whose checksum matches
   §2.1). Do **not** upload `app-rc3.apk` or any debug/QA build.
4. Release name: `0.2.0 (3) - Cutlyra Pro`. Release notes should promise only what ships:
   optional one-time Pro purchase unlocks brand kits; projects, editing, import, export
   and offline use remain free. Do not mention templates, batch export, subscriptions or
   trials.
5. Save, review the release summary (package `app.cutlyra.editor`, versionCode `3`,
   versionName `0.2.0`, no new permissions beyond the list above), then **Start rollout
   to Internal testing**. Stop there: do not promote to closed, open or production, and
   do not send any review or production rollout.
6. Under **Testers**, add the tester Google account email(s) and share the opt-in link.
   Have the tester accept the invite and install from the Play listing using that same
   account. An internal-track release can take some time to appear; if the listing says
   unavailable, wait and refresh rather than switching tracks.
7. On the device, confirm the installed identity (package `app.cutlyra.editor`,
   `versionCode 3`, `versionName 0.2.0`). Note: a build installed **from Play** is
   re-signed by Play App Signing, so the on-device APK's sha256 is expected to differ
   from the upload-key-signed APK/AAB above. The artifact checksum identifies what you
   uploaded; the installed version/dumpsys identifies what Play delivered. If you
   sideload the release APK instead (§3), it is upload-key-signed and its sha256 matches
   the release APK in §2.1.

### 2.3 Sideload alternative for licence testers

Google's billing test documentation states licence testers bypass the "signed and
uploaded to Google Play" check, so a sideloaded **release** build with the matching
package `app.cutlyra.editor`, versionCode 3, signed with the Play upload key and used
with a licence-tester account works without an internal-testing upload. The app must
already exist in Play Console (0.1.1 was submitted). This is an alternative to §2.2, not
a reason to install vc3 over the POCO's 0.1.0 package (see §4 device table).

An internal-testing upload is the only upload this runbook is prepared for; it still
requires explicit owner authorization.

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

Measured on this machine on 2026-12-30 and rechecked on 2026-12-31, so nobody repeats the investigation:

| Candidate device | Verdict |
| --- | --- |
| POCO `22031116AI` (Android 13, real Play 35.0.15; adb serial `CIUWEMJBPBDUWC7D`) | **BLOCKED.** It carries `app.cutlyra.editor` **0.1.0 / versionCode 1**, installed 2026-10-31 and signed with a *different* key, so the vc3 release APK cannot replace it (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`) and uninstalling would destroy that build's projects. On the 2026-12-31 recheck `adb devices -l` listed it as `offline` (USB debugging authorization not active), so it could not even be queried. `app.cutlyra.editor.rc3` is fine for UI checks but useless for billing: Play does not know that applicationId, so `queryProductDetails` fails regardless of whether the product exists. |
| Emulator `cutlyra_ps16k` (16 KB, API 35) | **BLOCKED for billing.** `PlayStore.enabled = no`; no working Play Store that can transact. It is usable only for offline / unentitled rc3 checks, never for the billing matrix or the release package. |
| Emulator `qa54` (`google_apis_playstore_ps16k`, API 37) | **BLOCKED.** It is the right image, but it does not boot on this host (software OpenGL fails), and it would still need a signed-in tester account, which only you can provide. |

Final 2026-12-31 preflight: `adb devices -l` had no device in `device` state (only the
POCO, `offline`), and `bash scripts/qa/pro-billing-evidence.sh doctor` reported
`expected exactly one attached device in 'device' state, found 0`. No build was installed
on the POCO and its 0.1.0 install was not touched.

So a Play-capable device signed into the licence-tester account, with room for the vc3
release package (`app.cutlyra.editor`, versionCode 3), is a prerequisite the owner must
supply. Do not uninstall the 0.1.0 install on the POCO to make room.

### Running it

```sh
# 1. What am I about to test? Device, installed build, Play presence, signed-in account.
bash scripts/qa/pro-billing-evidence.sh doctor

# 2. After each row, record it. Artefacts are captured, not typed in.
#    Use the RELEASE APK (package app.cutlyra.editor), never rc3:
export APK=apps/mobile/android/app/build/outputs/apk/release/app-release.apk
export ANDROID_SERIAL=<the Play-capable device serial>   # required if more than one device is online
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
- Internal track (if used) versionCode ______ / artifact sha256 ____________________
- Rows passed (list ids or __/16): ____________________________________
- Failures / follow-ups: ______________________________________________
- I confirm no sales were activated / no production rollout was made as part of
  testing: yes / no
