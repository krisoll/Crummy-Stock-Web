**Support me on Ko-fi:** [![Ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/krisoll)

**Follow me on Socials:** [![Instagram](https://img.shields.io/badge/Instagram-E4405F?style=for-the-badge&logo=instagram&logoColor=white)](https://www.instagram.com/krisoll/) [![Twitter](https://img.shields.io/badge/Twitter-000000?style=for-the-badge&logo=x&logoColor=white)](https://x.com/krisoll)

**Try it live:** [krisoll.github.io/Crummy-Stock-Web](https://krisoll.github.io/Crummy-Stock-Web/)

**Join the community:** [![Discord](https://img.shields.io/badge/Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white)](https://discord.gg/schG4aJ24T)

# Crummy Stock — Desktop

A standalone, offline browser app for managing a small shop's inventory, promos, and
sales history. It is the desktop companion to the **Crummy Stock** Android app: the two
can exchange backups over Wi-Fi, and either can sync every device through one shared stock
pool using a private GitHub repository or a shared folder.

The whole app is a single self-contained HTML file. No installation, server, or build
step is required to run it.

![Inventory](docs/screenshots/inventory.png)

## Features

- **Inventory management** — products, prices, stock counts, low/out-of-stock badges,
  barcodes, and optional categories.
- **Categories and tags** — create, rename, and remove; products can also have no
  category.
- **Product photos** — choose an image and crop a square 560×560 thumbnail with drag,
  zoom, and centre controls. Transparent PNGs are flattened onto white.
- **Promotions** — create, edit, delete, schedule, enable/disable, and target a category
  or selected products.
- **Sales history** — browse orders from the phone, expand line items, search by
  product/order/note, filter by payment method or date, and see tax/card-fee totals.
- **Excel export** — export the filtered sales as a real `.xlsx` workbook with Orders,
  Order details, Items, and Older sales sheets. Dates, currency headers, and decimal
  formatting are included.
- **Phone transfer** — send a backup to the phone or download the phone's backup over
  the local Wi-Fi network.
- **Multi-device sync** - keep every device on one shared stock pool through a private
  GitHub repository or a shared folder. Main owns the catalogue, branch catalogue edits
  arrive as requests, and product photos travel by content hash.
- **Backup and restore** — export/import the same `.zip` format used by the mobile app.
- **Saving and loading feedback** — a header **Saving… / Saved** status for edits, plus a
  full-screen loader for startup, backup import/export, Excel export, and clearing data.
- **Local-data safety** — a permanent reminder that data lives in this browser, plus
  one-click backup export and last-backup tracking.
- **Themes and colours** — the mobile app palettes plus custom colours and saved themes.
- **English and Spanish** — automatic browser-language detection with a manual selector
  in Config.
- **Mobile currency and fees** — follows the phone's `currencyId`,
  `showMoneyDecimals`, tax rate, card fee rate, and fixed card fee. Every setting can be
  overridden from Config.
- **Animated Lottie logo** — embedded inline, with reduced-motion support and a fallback.

## Screenshots

| Sales | Config → Taxes & fees |
|---|---|
| ![Sales](docs/screenshots/sales.png) | ![Taxes and fees](docs/screenshots/config-fees.png) |

## Quick start

1. Download or clone this repository.
2. Open **`index.html`** in a modern browser (Chrome, Edge, Firefox, or Safari), or use
   the [live version](https://krisoll.github.io/Crummy-Stock-Web/).
3. Start adding products, or import a backup from the phone via **⚙ Config → Backup**.
4. Export a backup regularly.

> **Data is local to this browser and computer by default.** Use a normal browser window,
> allow site data, and keep backups. If `file://` storage is blocked by the browser, serve
> the folder with any static file server and open it over `http://`. If you enable sync,
> the hub keeps its own copy; deleting browser data does not delete that copy.

## Configuration

The gear menu contains:

- **Theme** — mobile palettes, custom colours, and saved themes.
- **Language** — Automatic (browser), English, or Español.
- **Currency** — Automatic (from the phone backup), or USD, EUR, GBP, JPY, BRL, INR,
  CHF; decimals can follow the backup or be forced on/off.
- **Taxes & fees** — general tax rate, card fee rate, and fixed card fee. These are saved
  in the backup and used by the phone for new sales. Existing sales keep their original
  fees.
- **Sync** — optional multi-device sync through a private GitHub repository or a shared
  folder; role, location and device names, photos, and the hub address.
- **Backup** — transfer, export/import, last-backup status, and clear-all-data.

Language and currency overrides are stored in browser `localStorage`; they do not change
the phone backup. Tax and fee values are written into the backup settings and travel to
the phone. Sync settings and the GitHub token live in this browser's IndexedDB; the token
is excluded from backups, `localStorage`, and the repository.

## Customizing colours

Open **⚙ Config → Theme** to change the app's palette.

- Choose one of the five built-in palettes from the phone app.
- Or set custom **Background**, **Panel**, **Button**, **Text**, and **Highlight**
  colours.
- Save a named theme to reuse it later. Saved themes travel in the backup and are added
  to the phone's saved themes.
- Importing a phone backup adopts that phone's current colours; sending a backup to the
  phone applies this app's palette there.
- Changes apply immediately across the header, cards, buttons, dialogs, and warning bar.

Built-in palettes:

| Default | Sage | Sunset |
|---|---|---|
| ![Default theme](docs/screenshots/theme-default.png) | ![Sage theme](docs/screenshots/theme-sage.png) | ![Sunset theme](docs/screenshots/theme-sunset.png) |
| **Ocean** | **Midnight** | |
| ![Ocean theme](docs/screenshots/theme-ocean.png) | ![Midnight theme](docs/screenshots/theme-midnight.png) | |

## Phone transfer

1. On the phone, open **Settings → Transfer over Wi-Fi** and start the connection.
2. On the desktop, open **⚙ Config → Backup → Open transfer**.
3. Enter the address, port, and six-digit code shown on the phone.

The phone acts as the server, so the desktop never opens a port. Transfer is not
encrypted — use it on a trusted local network.

## Multi-device sync

Open **⚙ Config → Sync** and choose a hub:

- **Private GitHub repository** — recommended. Use a fine-grained token limited to that
  one repository with **Contents: Read & write**. The repository may be empty; the first
  sync creates the root commit, the hub branch and `hub.json`, and that device becomes the
  Main device.
- **Shared folder** — a folder on storage both devices can reach. Chrome/Edge use the
  File System Access API; browsers without it can still use GitHub.

The first device to sync an empty hub automatically becomes the **Main device** and
pushes its full local state as the initial commit. On each other device, choose
**Branch device** and give it its own name; the hub's main location is
authoritative, so a device joining an existing hub is treated as a branch even if its saved
role still says Main. For a clean shop setup, still sync your intended Main device first.

Stock is one shared pool for the whole hub. Every device sells, counts and restocks the same
number; a sale on one device reaches the others on their next sync. Quantity may go negative when
two devices sell the last unit offline, and the product then shows **Oversold** until it is
restocked. A stocktake carries the revision it was based on, so a count that a newer sale has
already invalidated is flagged for a recount instead of overwriting it.

If a device already has stock from another hub, the Sync panel asks whether to **add** those units
to the hub's pool, **replace** them with the hub's quantity, or cancel. A hub written by an older
app is converted once by the Main device; its per-location counts are summed into the shared pool.

When the Inventory screen has unsynced changes, an old last-sync time, or a previous failure, a
**Sync now** button appears next to its status chip and runs the same pull-merge-push as the Sync
panel. A device with sync off or no hub configured gets the status chip only.

If a sync reports **“The hub changed while pushing”**, it is retrying because another device
committed first. Wait for the other sync to finish and press **Sync now** again. A persistent
failure usually means the hub branch is protected or requires pull requests/signed commits:
use an unprotected private repository and branch for the hub.

- The Main device owns products, prices, categories, promos, and photos.
- A branch shares the stock pool; its catalogue edits arrive at Main as **requests**
  to apply.
- The Sync panel lists the hub's devices and the shared-stock status.
- **Nothing is uploaded until you press Sync now.** The Inventory screen carries the button;
  sync never runs on its own.
- **Sync photos** can be turned off.
- The GitHub token is kept in this browser's IndexedDB, never in `localStorage`, never
  in a backup, and never in the repository.
- The hub holds the shop data unencrypted. Use a private repository or folder and treat
  its contents as sensitive.

The hub format, merge rules, and transport details are in
[`docs/SYNC.md`](docs/SYNC.md).

## Data and backups

- Inventory, photos, categories, promos, tags, sales history, and settings are stored in
  the browser's IndexedDB on this computer.
- Nothing is sent anywhere unless you turn on optional multi-device sync. Sync uploads
  only when you press **Sync now**.
- If sync is enabled, the GitHub repository or shared folder keeps its own copy.
  Clearing browser data, using a private window, moving/renaming the app file, or losing
  the machine can make the local data unreachable; it does not delete the hub copy.
  Remove that copy separately.
- The GitHub token is stored separately in IndexedDB and is never included in a backup.
- Use **Config → Backup → Export**, or the warning bar's **Export now** button, regularly.
- The app requests persistent storage from the browser, but that is not a substitute for
  backups.
- Backups use the Crummy Stock mobile `.zip` format and include the sync fields used by
  the current mobile app.

## Privacy and security

- No account, analytics, telemetry, or third-party scripts.
- Data stays in this browser unless you export it, transfer it to the phone, or enable
  multi-device sync.
- The sync token is stored in IndexedDB, excluded from backups, and never written to the
  repository.
- The hub is storage you choose and control. Its data is not encrypted by the app: use a
  private GitHub repository or a folder with restricted access.
- Sync never runs in the background; it only starts from a button or the optional launch
  prompt, and the prompt asks before uploading.

## Project structure

| Path | Purpose |
|---|---|
| `index.html` | Release app and source of truth |
| `docs/SYNC.md` | Sync hub format, merge rules, and security notes |
| `sync-vectors/` | Shared merge fixtures and the Node conformance harness |
| `docs/screenshots/` | README screenshots |
| `.github/workflows/sync-vectors.yml` | CI for the shared sync fixtures |
| `LICENSE` | GNU AGPL v3.0 license text |

## Tech stack

- Vanilla HTML, CSS, and JavaScript in one self-contained file
- IndexedDB for local persistence
- GitHub REST API and the File System Access API for optional multi-device sync
- [JSZip](https://stuk.github.io/jszip/) for `.zip` backups and XLSX packaging
- [lottie-web](https://github.com/airbnb/lottie-web) for the animated logo
- QR code generator by Kazuhiko Arase
- No bundler, package manager, or runtime dependency to launch the app

## Credits

- Animated logo: Crummy Stock Lottie asset
- lottie-web — Airbnb, MIT License
- JSZip — MIT License
- QR Code Generator for JavaScript — Kazuhiko Arase, MIT License

Crummy Stock Desktop is designed as a companion to the Crummy Stock mobile app.

## License

Crummy Stock Desktop is licensed under the **GNU Affero General Public License v3.0
(AGPL-3.0)**. See [LICENSE](LICENSE) for the full text.

Copyright (C) 2026 Krisoll.

Third-party components remain under their respective licenses; see the Credits section
above.
