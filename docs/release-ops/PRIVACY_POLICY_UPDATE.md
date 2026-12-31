# Privacy policy update for the Pro release (staged, not applied)

Status: **STAGED - deliberately not applied on `feat/cutlyra-pro`.** The change below
is packaged as a unified diff and is **not** in the committed policy. Nothing has been
deployed. Applying it and redeploying the hosted page are owner-authorized publish
actions.

## Why it is not applied here

The policy is published at
`https://site-dcfc842ddace4944a7faea3dcc59ff84.freebuff.page/privacy-policy`, and Bun CI
(`.github/workflows/bun-ci.yml`, "Verify hosted privacy policy matches committed source")
does two things:

1. compares `hosting/privacy-policy/public/privacy-policy.html` against
   `apps/web/public/privacy-policy.html` - the two committed copies must be byte-equal;
2. fetches the **live URL** and compares its bytes to the same file.

So editing the committed policy without redeploying the site fails CI, and the failure is
*correct*: it is exactly the half-synced state that would put a privacy claim in front of
users and reviewers that the published page does not make. Redeploying, on the other hand,
changes a public web page, which is a publish action.

The current committed text is accurate for the **submitted 0.1.1 build**: that build
declared `CAMERA` and contained no billing code. It is wrong for the **0.2.0 / versionCode 3
Pro candidate** in two ways:

- **Purchases are missing.** The Pro build sells `cutlyra_pro` through Google Play and
  stores the resulting entitlement/purchase token locally.
- **The camera sentence is stale.** `091d20d1` removed the unused `CAMERA` declaration
  from `AndroidManifest.xml`; the merged release manifest and final APK/AAB no longer
  declare or request it. The published policy still says the manifest declares `CAMERA`.

The update must land **before** a Pro-enabled build is reviewed, and it must be applied to
both committed copies and redeployed together so CI's live-hash check stays green.

## The exact change

Packaged as **`docs/release-ops/privacy-policy-purchases.patch`** - a unified diff covering
both byte-identical copies (`apps/web/public/privacy-policy.html` and
`hosting/privacy-policy/public/privacy-policy.html`). `git apply --check` confirms it
applies cleanly to the current tree, and the working tree is deliberately left untouched so
Bun CI keeps passing until the deploy is authorized.

The patch makes five edits to each copy:

1. **Date** - `Last updated: December 22, 2026` becomes `Last updated: December 31, 2026`
   (the preparation date; use the actual deploy date if later).
2. **Summary** - "The v0.1.0 app does not require an account..." becomes "Cutlyra does not
   require an account...".
3. **Camera wording** - replaces the paragraph claiming the manifest declares `CAMERA` with:

   ```html
   <p>The Android app offers no in-app camera capture, so no screen in the app lets you record photo or video with a camera. Cutlyra does not declare or request the Android CAMERA permission, Android never shows a camera permission prompt, and no camera data is collected.</p>
   ```

4. **Third-party components** - "in the Android v0.1.0 release" becomes "in the Android
   release".
5. **Purchases** - adds a new section immediately after "Third-party components" and before
   "Changes to this policy":

   ```html
   <h2>Purchases</h2>
   <p>Cutlyra Pro is a one-time purchase processed entirely by Google Play. When you buy or
   restore, Cutlyra asks Google Play what your Google account owns and stores that answer,
   together with the purchase token, on your device so Pro keeps working offline. Google
   processes the payment; the Cutlyra developer does not receive your name, email address,
   payment details or order identifiers, and Cutlyra operates no server. Deleting the app or
   clearing its data removes the stored answer. Your purchase itself remains with your Google
   account and can be restored with Restore purchase.</p>
   ```

For approval reading, the current policy is "Last updated: December 22, 2026". Its
line-ending-normalized hash (what Bun CI compares, `tr -d '\r' | sha256sum`) is
`486c9ebf7e9879ae1f7c5a2336c239778aa2f15aaf1ff499eb25cc8b09803dee` for both committed
copies and the live URL. The live URL returned HTTP 200 on 2026-12-31; its raw CRLF bytes
hash to `b8d3dd087e49fb13cb480514c6183fe443f10c679c62ff4f1ffc762fb36edb91`, which is the
digest older documents quote.

## Applying it, in order (owner authorization required)

```sh
# 1. apply the reviewed patch (both committed copies, one diff each)
git apply docs/release-ops/privacy-policy-purchases.patch

# 2. confirm the two copies are still byte-identical (CI checks this too)
tr -d '\r' < apps/web/public/privacy-policy.html | sha256sum
tr -d '\r' < hosting/privacy-policy/public/privacy-policy.html | sha256sum

# 3. deploy the hosting bundle - this is the publish step that needs authorization

# 4. prove the live page matches, which is exactly what CI checks
curl -fsSL https://site-dcfc842ddace4944a7faea3dcc59ff84.freebuff.page/privacy-policy \
  | tr -d '\r' | sha256sum
```

The hash from step 2 and step 4 must match. CI then re-checks the same thing on the next
run. Do not apply the patch before the deploy is scheduled: an applied-but-undeployed
policy fails CI, which is the guard that prevents a half-synced claim.

## Also update, in the same owner-approved change

- `docs/release-ops/DATA_SAFETY_DECLARATION.md` - the answers stay "no data collected by
  Cutlyra"; update the policy digest/date reference in §2.9 after the deploy.
- The in-app **Privacy** screen (`apps/mobile/src/app/app-root.tsx`, `PrivacyScreen`) is a
  separate bundled policy summary. It was updated in the 0.2.0 candidate to say Cutlyra
  does not declare or request `CAMERA` and already carries the Purchases paragraph and
  "Last updated: 31 December 2026". It does not read the hosted page, so it needs a rebuild
  (not a site deploy) for changes.
- Re-check `Data Safety` against the final artifact using
  `qa-evidence/final-vc3/` after the 0.2.0 build; do not reuse the 0.1.1 permission list.
