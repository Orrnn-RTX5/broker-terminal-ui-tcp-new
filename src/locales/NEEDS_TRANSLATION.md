# NEEDS TRANSLATION — white-label neutral keys (ds-16)

The keys below exist in `en/ui.json` and are ABSENT from the other 18
locale catalogs on purpose. A missing key renders the English value at
runtime via `fallbackLng: 'en'` (src/i18n.ts) — English is never presented
as a translation. Machine source of truth for the grace list:
`translation-todo.json` (read by `catalogs.test.ts`, which still fails on
any OTHER missing key and still enforces placeholder integrity).

Keys needing translation (12):
- `brokerWebsite` (en: "Broker website")
- `Terminal login` (en: "Terminal login")
- `Download desktop installer {{value0}}` (en: "Download desktop installer {{value0}}", placeholder `{{value0}}` must be preserved)
- `Download the latest desktop installer` (en: "Download the latest desktop installer")
- `Fill policy is not supported by the execution venue and is not sent` (en: same; ds-2 T3-fill key)
- `Reconnecting to server…` (en: same; shown while the broker API or socket is unreachable)
- `Zoom` opens the chart's zoom controls.
- `other server` (en: "other server") marks a saved account whose broker or server differs from the current terminal (Navigator hint).

- `Unable to remove the saved account. Try again.` appears if Navigator cannot delete its vault credential.
- `Bookmark removed. Any saved password was left in place because its broker could not be verified.` appears after bookmark-only removal.
- `Log out and forget saved passwords` labels the File menu action that signs out and clears saved passwords.
- `Unable to remove saved passwords.` appears when logout succeeds but vault cleanup fails.

Status per locale (missing = renders English via fallback until translated):
ar, de, es, fr, hi, id, it, ja, ko, nl, pl, pt-BR, ru, th, tr, vi, zh-CN, zh-TW: all 12 missing.
en: source, nothing missing.

When a translation lands, add the key with its translated value to that
locale's `ui.json`. Catalog parity requires every NON-allowlisted key in
every locale; allowlisted keys are checked on presence of placeholders when
present.
