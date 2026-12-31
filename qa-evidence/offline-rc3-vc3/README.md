# Offline behaviour on rc3 `versionCode 3` (0.2.0)

> **Historical for the earlier `ff0d3f29` build (2026-12-30).** The final vc3 rebuild at
> `c4462861` (rc3 sha256 `c51d137f...c726062`) was rechecked on the 16 KB emulator after
> the camera-copy reconciliation; see `qa-evidence/final-vc3/device-rc3-check.txt` and its
> `device-*` XML/screenshots/logcat. The files below remain as the earlier run's record.

Artifact: `app-rc3.apk`, 107,749,790 B, sha256
`54812d30fad1e678f8f3bbe9e12e24effafffc46aaecf8ed55593fcc5a74bb69`,
built from `ff0d3f29`, `source_dirty: false`, package `app.cutlyra.editor.rc3`,
`versionCode 3` / `versionName 0.2.0` (verified on device with `dumpsys package`).

Device: `emulator-5556` (`cutlyra_ps16k`), API 35, 16 KB pages, no working Play Store
(the `com.android.vending` package exists at an old version but cannot transact).

Method: `cmd connectivity airplane-mode enable` → `am force-stop` → cold launch →
`uiautomator` dumps and screenshots. Airplane mode was disabled afterwards.

## What was observed

| Step | Result | File |
| --- | --- | --- |
| Cold launch offline, home | Renders; free-functionality entry points present; no crash | `home-offline.xml` |
| Cutlyra Pro, offline, no entitlement | "Google Play isn't available on this device…"; `Unlock Pro` `enabled="false"`; Restore present; **0** raw Play codes | `pro-offline.xml`, `pro-offline.png` |
| Create a project offline | `Project 1 12/30/2026` created with airplane mode still on | `home3.xml` |
| Open the project offline | Editor loads: Export, Play, Undo, Redo, Add clip/audio/text — 26 clickable nodes | `editor-offline.xml`, `editor-offline.png` |
| Crash buffer across the whole sequence | **0** fatal lines | — |

## What this does and does not prove

It proves the **no-entitlement offline** half of the matrix row `offline-unentitled`:
being offline and not Pro never locks editing, and the Pro screen fails honestly instead
of offering a purchase that cannot work.

It does **not** cover `offline-entitled` — that needs a real cached entitlement, which
needs a real purchase, which needs `cutlyra_pro` to exist. It also did not exercise an
export; the row's `export-check` artefact is still owed.

I deliberately did not fabricate an entitlement cache into the WebView to fake this: a
forged cache would prove only that the offline branch reads localStorage, which the unit
tests already cover, and it would look like evidence of a real purchase.
