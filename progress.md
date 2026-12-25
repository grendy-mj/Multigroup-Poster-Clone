# FB Poster - Progress Log

**Reference addon:** Multigroup Poster - Facebook Group Auto Poster, Bulk Post & Scheduler
(`bffigfjkllaipccbpnmckgfhmdmlgdda`, mentor-supplied reference).

## Files in `C:\Users\Grendy\Documents\fb-poster`

| File | Purpose |
|------|---------|
| `manifest.json` | Manifest V3 (`v1.1.0`): `storage`, `alarms`, `tabs`, `sidePanel`, `commands` (`Ctrl+Shift+Y`), scoped `host_permissions` on `https://www.facebook.com/*`, sized PNG icons |
| `shared.js` | Single source of truth for `FBP.STORAGE`, protection presets, group URL normalization (supports vanity slugs and filters non-group paths), nested Spintax, Unicode formatter, repeat schedule calculation, CSV export helper |
| `background.js` | Service worker: opens side panel on icon click (`setPanelBehavior({ openPanelOnActionClick: true })`), syncs `chrome.alarms` with re-entry guard, dispatches `START_RUN` / `STOP_RUN` / `RUN_RESUME`, handles daily/weekly/monthly repeating jobs |
| `content.js` / `content.css` | Facebook runner: MutationObserver waits, Lexical-safe text insertion (without overwriting `textContent`), group link scanner, per-group random delay, 1 auto-retry, daily limit guard, compact bottom-left live status toast with Stop button |
| `sidepanel.html` / `sidepanel.css` / `sidepanel.js` | Primary Chrome Side Panel UI modeled on the reference screenshots: `Content` and `Queue` tabs, Groups & Setup List modal, composer with Unicode formatting + `+ Version` + `Spintax` + `Templates` + Emoji picker + `Preview`, collapsible first comment, `Protection` presets, `Publish Now` / `Set Schedule`, History modal with CSV export, Help modal |
| `options.html` / `options.js` | MV3 CSP-compliant settings page (no inline scripts): default delay preset, daily limit, retry toggle, default groups, post history with Export CSV / Clear |
| `icons/icon-16.png`, `icon-48.png`, `icon-128.png` | Real PNG icons matching exact declared dimensions |
| `README.md` | Setup, usage, and verification notes |

Removed obsolete files: `popup.html`, `popup.js`, and 1x1 `icon.png`.

## What was fixed from v1.0.0

- Moved UI from popup/floating panel to **Chrome Side Panel** (`Ctrl+Shift+Y` or clicking the extension icon).
- Extracted `options.js` from `options.html` so MV3 CSP no longer blocks Settings/History.
- Fixed all `fbp_*` storage key mismatches across `background.js`, `content.js`, `sidepanel.js`, and `options.js` (single `FBP.STORAGE` map in `shared.js`).
- Fixed `chrome.alarms` listener key (`fbp_posts`), added loop guard, added repeating schedules (`daily` / `weekly` / `monthly`), and wired `RUN_START` / `RUN_RESUME` / `RUN_STOP` end-to-end.
- Fixed vanity-slug group URL infinite reload loop and trailing-slash resume mismatch via `FBP.normalizeGroupUrl()`.
- Updated `content.js` composer insertion to keep Lexical/React state intact via `execCommand('insertText')` / `InputEvent` instead of overwriting `textContent`.
- Replaced single startup `DELAY_MS` with fresh per-group random delays driven by **Protection** presets (`Instant`: 5-10s, `Balanced`: 30-90s, `Safe`: 90-210s).
- Replaced 1x1 placeholder `icon.png` with real 16x16, 48x48, and 128x128 PNG icons.

## Features implemented

| Feature | Status |
|---------|--------|
| Chrome Side Panel (`Content` / `Queue` tabs) | Implemented (needs live Chrome test) |
| Groups modal + **Scan open FB tab** + reusable named **Setup List** | Implemented (needs live Chrome test) |
| Composer toolbar: Unicode `B / I / U / H1 / H2 / bullet / numbered` | Implemented |
| Multi-version rotation (**+ Version**) | Implemented |
| **Variation Builder** (visual Spintax modal + saved **Word sets** + `Enter` / `Ctrl+Enter` / `Esc`) | Implemented |
| **Templates** modal (save with optional name, one-tap load, delete) | Implemented |
| Emoji picker + **Preview** (3 sample Spintax outputs) | Implemented |
| Collapsible **Add first comment** | Verified live on FB group |
| Multiline formatting in Lexical composer (synthetic `paste` + `Shift+Enter` fallback) | Verified live on FB group |
| Sticky side panel header & tabs | Implemented |
| **Protection** presets (`Instant` / `Balanced` / `Safe` / `Custom` 10-300s + jitter) + shuffle + batch pause + volume slowdown + randomized retry (`8-20s`) | Implemented |
| **Pre-Flight Check** modal (tight spacing, identical text/comment, 2h overlap) | Implemented |
| **Live per-group run log** inside side panel active-run card | Implemented |
| **CSV / TXT / TSV group import** inside Groups & Lists modal | Implemented |
| **Planning & Frequency** modal (segmented repeat, date/time split, **Natural start time** 0-15m forward jitter, timezone, **Next run** preview, `chrome.power` keep-awake) | Implemented (needs live Chrome alarm test) |
| **History** date grouping, comment counts, plain-word failure reasons, **Remove failing** cleanup | Implemented |
| Image upload (up to 6 images, 8 MB each, thumbnail preview, **All images / Random 1 per group**) | Implemented (needs live FB test) |
| **Publish Now** + live progress bar + Stop button | Implemented (needs live FB test) |
| **Set Schedule** (once / daily / weekly / monthly) + Queue tab | Implemented (needs live Chrome test) |
| **History** modal & Settings page with filter, Export CSV, Clear | Implemented |

## Still to build (reference roadmap)

- Video upload inside the composer
- Background style (`Aa`) presets for text-only posts
- Buy & Sell listing mode (up to 20 groups)
- Post as Page vs. Profile switcher
- Optional MCP connector for AI assistants

## Verification status

- **Syntax check (`node -c`):** passed for `shared.js`, `background.js`, `content.js`, `sidepanel.js`, `options.js`.
- **Unit smoke checks:** passed for `manifest.json`, `FBP.normalizeGroupUrl`, `FBP.parseGroupList`, nested `FBP.spintax`, `FBP.formatUnicode`, `FBP.nextRunAt`.
- **Icon check:** `icon-16.png` (16x16), `icon-48.png` (48x48), `icon-128.png` (128x128).
- **DOM ID & CSP check:** `MISSING_IDS: []`, zero inline `<script>` tags in `sidepanel.html` and `options.html`.
- **REA 7.2.0 scan:** `ev_68ba99b013d8dff4679e92eb949920d0f1e36dca066c8fe9fee4bc23d9160272` (5/5 JS files parsed, 12,046 AST nodes, 0 parse failures, no inline-script limitations).
- **Not yet tested in live Chrome / Facebook:** image upload, `chrome.alarms` scheduled/repeating posts, and moderated (pending-approval) groups still need a live test pass. Full roadmap is tracked in [plan.md](file:///C:/Users/Grendy/Documents/fb-poster/plan.md).

## Load unpacked

1. Open `chrome://extensions/` and turn on **Developer mode**.
2. Click **Load unpacked** and select `C:\Users\Grendy\Documents\fb-poster`.
3. Click the **FB Poster** icon (or press `Ctrl+Shift+Y`) to open the side panel.
4. Reload any already-open Facebook tab once after installing/reloading the extension.
