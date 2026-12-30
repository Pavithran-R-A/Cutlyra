# Pro screen on device — rc3 from `b8a13568`

Artifact: `app-rc3.apk`, 107,749,786 B, sha256
`6cf23cf4f0b5b3d02f667e0e89208b4fd8e82968e53c4cadcbb4641f14e16025`,
`source_dirty: false`, built from `42a7f3de69b3fa7cba49a31f9e6473c047f83c19`,
signer `CN=Cutlyra Play Upload` /
`9001715e20cf3303f14a4a50f2b3ab11550b6543f2bee3158713b88bf5e6bcda`.

Captured twice: first on the `b8a13568` build (files without a suffix), then re-captured
on the `42a7f3d` rebuild after the brand-kit UI fixes (`*-42a7f3d.*`). The screen is
identical in both because the changes sit behind the entitlement gate; re-capturing is
what makes the evidence belong to the shipped candidate instead of an ancestor.

Device: `emulator-5554` (`cutlyra_ps16k`), 16 KB pages, API 35, no Play Store.

Installed with `adb install -r` over the previous rc3 install, so app data was
preserved. Launch → home → **Cutlyra Pro**.

## What the tree shows (`ui-pro-42a7f3d.xml`)

```
Cutlyra Pro / NOT ACTIVE / Unlock Pro / Restore purchase
"Google Play isn't available on this device, so Pro can't be bought here.
 Editing, export and your projects stay free and unaffected."
"One-time purchase. Your projects, imports and exports stay free and keep
 working offline either way."
```

- `Unlock Pro`: `clickable="true" enabled="false"` — the purchase is not offered on a
  device that cannot sell, which is the D-065 fix (raw `3:Billing service unavailable
  on device.` used to reach the UI with a tappable dead button).
- Raw Play diagnostics in the accessibility tree: **0** (`3:Billing`,
  `billing_unavailable` both absent).
- `Restore purchase` present, so an existing owner is never locked out.

## What this does NOT prove

The brand-kit section only renders for an entitlement holder, and this device cannot
grant one (no Play Store, no `cutlyra_pro` product). So the kit form, persistence
across force-stop and apply were **not** exercised here — they are proven by the 17
panel tests and 13 store tests, not on a device. That is the same blocker as real
billing, not a separate defect.
