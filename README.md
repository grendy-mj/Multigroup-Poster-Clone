# FB Poster - Chrome Side Panel Extension

Manifest V3 extension modeled on the mentor-supplied reference (`bffigfjkllaipccbpnmckgfhmdmlgdda`). Runs inside your logged-in Facebook session with no password storage and no Meta API.

## Features

- **Chrome Side Panel** (`Ctrl+Shift+Y` or toolbar icon click) with **Content** and **Queue** tabs
- **Groups & Setup Lists**: paste/dedupe group URLs (supports numeric IDs and vanity slugs), scan links from an open Facebook tab, and save named reusable lists
- **Composer**:
  - Unicode formatting (`B`, `I`, `U`, `H1`, `H2`, bullets, numbered lists)
  - Multi-version rotation (**+ Version**)
  - Visual **Variation Builder** for Spintax with saved **Word sets** (`Enter` adds an option, `Ctrl+Enter` inserts, `Esc` closes)
  - **Templates** modal for one-tap post reuse
  - Emoji picker and live **Preview** of 3 random variations
- **First comment** (collapsible, supports Spintax)
- **Protection presets**: `Instant` (5-10s), `Balanced` (30-90s random), `Safe` (90-210s random), daily post limit, and 1 automatic retry on transient failure
- **Scheduling**: one-off, daily, weekly, or monthly runs using `chrome.alarms`
- **History & Settings**: local post history with status filter, CSV export, and MV3 CSP-compliant Options page

## Files

- `manifest.json` - MV3 manifest with `sidePanel`, `storage`, `alarms`, `tabs`, and `Ctrl+Shift+Y` command
- `shared.js` - Shared storage keys, URL normalization, nested Spintax, Unicode formatter, and scheduling helpers
- `background.js` - Service worker for side panel launch, alarm syncing, run dispatch, and repeat scheduling
- `content.js` / `content.css` - Facebook DOM automation, group scanner, and live bottom-left status toast
- `sidepanel.html` / `sidepanel.css` / `sidepanel.js` - Side panel UI and modals
- `options.html` / `options.js` - Settings and full post history
- `icons/` - 16x16, 48x48, and 128x128 PNG icons

## Setup

1. Open `chrome://extensions/` and enable **Developer mode**.
2. Click **Load unpacked** and select `C:\Users\Grendy\Documents\fb-poster`.
3. Click the **FB Poster** extension icon (or press `Ctrl+Shift+Y`) to open the side panel.
4. Reload any already-open `facebook.com` tab once after installing or updating.

## Note on live Facebook selectors

Static checks and REA parsing pass with zero errors, but Facebook periodically changes its composer and comment DOM attributes. Test on one private/test group first and adjust selectors in `content.js` if Facebook's markup differs in your region or language.

## Planned next

- Image / video upload and Image Spintax
- Text background styles (`Aa`)
- Buy & Sell listing mode
- Page vs. Profile posting switcher
- Optional MCP connector
 