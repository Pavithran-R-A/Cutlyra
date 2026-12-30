# Privacy policy update for the Pro release (staged, not applied)

Status: **STAGED — deliberately not applied on `feat/cutlyra-pro`.** The paragraph below
is the exact text to add. It is not in the committed policy yet, and this document
explains why that is the correct state rather than an oversight.

## Why it is not applied here

The policy is published at
`https://site-dcfc842ddace4944a7faea3dcc59ff84.freebuff.page/privacy-policy`, and Bun CI
(`.github/workflows/bun-ci.yml`, "Verify hosted privacy policy matches committed source")
does two things:

1. compares `hosting/privacy-policy/public/privacy-policy.html` against
   `apps/web/public/privacy-policy.html` — the two committed copies must be byte-equal;
2. fetches the **live URL** and compares its bytes to the same file.

So editing the committed policy without redeploying the site fails CI, and the failure is
*correct*: it is exactly the half-synced state that would put a privacy claim in front of
users and reviewers that the published page does not make. Redeploying, on the other hand,
changes a public web page, which is a publish action.

The current committed text is accurate for the **submitted 0.1.1 build**, which contains no
billing code. It becomes incomplete the moment a Pro-enabled build is reviewed, so the
update must land **before** that submission, not after.

## The exact change

Packaged as **`docs/release-ops/privacy-policy-purchases.patch`** — a unified diff covering
both byte-identical copies (`apps/web/public/privacy-policy.html` and
`hosting/privacy-policy/public/privacy-policy.html`). `git apply --check` confirms it
applies cleanly to the current tree, and the working tree is deliberately left untouched so
Bun CI keeps passing until the deploy is authorized.

The text it inserts, for approval reading:

File: `apps/web/public/privacy-policy.html`, plus the byte-identical copy at
`hosting/privacy-policy/public/privacy-policy.html`.

Add a new section, immediately after the "Third-party components" section and before
"Changes to this policy":

```html
<h2>Purchases</h2>
<p>Cutlyra Pro is a one-time purchase processed entirely by Google Play. When you buy or
restore, Cutlyra asks Google Play what your Google account owns and stores the answer,
together with the purchase token, on your device so Pro keeps working offline. Google
processes the payment; the Cutlyra developer does not receive your name, email address,
payment details or order identifiers, and Cutlyra operates no server. Deleting the app or
clearing its data removes the stored answer; your purchase itself remains with your Google
account and can be restored with Restore purchase.</p>
```

Then update the trailing date line from

```html
<p class="text-muted-foreground text-sm">Last updated: December 22, 2026</p>
```

(or whatever the current date is in that file) to the date of the release.

## Applying it, in order

```sh
# 1. apply the reviewed patch (both committed copies, one hunk each)
git apply docs/release-ops/privacy-policy-purchases.patch

# 2. confirm the two copies are still byte-identical (CI checks this too)
tr -d '' < apps/web/public/privacy-policy.html | sha256sum
tr -d '' < hosting/privacy-policy/public/privacy-policy.html | sha256sum

# 3. deploy the hosting bundle - this is the publish step that needs authorization

# 4. prove the live page matches, which is exactly what CI checks
curl -fsSL https://site-dcfc842ddace4944a7faea3dcc59ff84.freebuff.page/privacy-policy   | tr -d '' | sha256sum
```

The hash from step 2 and step 4 must match. CI then re-checks the same thing on the next
run. Do not apply the patch before the deploy is scheduled: an applied-but-undeployed
policy fails CI, which is the guard that prevents a half-synced claim.

## Also update, in the same commit

- `docs/release-ops/DATA_SAFETY_DECLARATION.md` — nothing changes in the answers
  themselves ("no data collected" stays true), but the "last updated" reference should
  agree with the policy date.
- The in-app **Privacy** entry (home footer) opens the same hosted URL, so no app change is
  needed; verify it still opens the page after the deploy.
