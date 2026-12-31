# BarBack Pro — web app

The phone-browser version of BarBack Pro. It uses the same Supabase project and the
same code-checked database functions as the iPhone and Android apps, so a business
can mix all three (a phone can use the web app, the iPhone app and the Android app
with the same master code).

## What's in `site/`

This folder is the whole website. It is flat on purpose so it can be dragged into
Cloudflare Pages' direct upload box.

| File | What it is |
| --- | --- |
| `index.html`, `styles.css` | The page and the styling (light and dark mode). |
| `app.js` | Starts the app and registers the offline cache. |
| `ui.js` | Every screen. |
| `store.js`, `sync.js`, `api.js` | This phone's copy of the data, the sync engine and the calls to Supabase. |
| `db.js` | Saves data in the browser (IndexedDB). |
| `codes.js`, `model.js`, `config.js` | Master-code rules, count rules and the Supabase address. |
| `report.js` | Builds the Excel report by hand (same layout as the apps). |
| `importer.js` | Reads beer lists (.xlsx, .csv, .txt). |
| `xlsx.full.min.js` | SheetJS, used only to read .xlsx files on import. Version 0.20.3, from cdn.sheetjs.com. |
| `sw.js`, `manifest.webmanifest`, `icon-*.png`, `apple-touch-icon.png` | Offline cache and "Add to Home Screen" support. |
| `_headers` | Security headers (Content-Security-Policy and similar) used by Cloudflare Pages. |

## Deploying (Cloudflare Pages, direct upload)

1. Cloudflare dashboard → Workers & Pages → Create → Pages → Direct Upload.
2. Project name `barbackpro` (the address becomes barbackpro.pages.dev).
3. Drag the **contents of `site/`** into the upload box (drag the files, or the folder, so the files sit at the top level). Click **Deploy site**.
4. To update later, repeat step 3 on the same project. Bump `CACHE` in `sw.js` whenever any app file changes, so phones fetch the new version.

## Privacy, terms and refunds

The published pages are the only copies: `landing/privacy.html`, `landing/terms.html` and
`landing/refund.html`. If the app starts collecting something new, or uses a new provider,
update the privacy page in the same change. App store listings should link to
https://barbackpro.com/privacy.html.

## Testing notes

Tested in the built-in browser against the live Supabase project: set up, join from a clean browser, counting, two-phone sync, offline counting that uploads on reconnect, code rotation with "Invalid business code" and re-entry, beer-list import of the real 26-beer list, the Excel export (read back with SheetJS), business rename, and delete business.
