# FB Poster - Progress Log

**Reference addon:** Multigroup Poster - Facebook Group Auto Poster, Bulk Post & Scheduler
(`bffigfjkllaipccbpnmckgfhmdmlgdda`, v1.2.9.127, mentor-supplied reference).
`_ref/` is ignored via `.gitignore` and kept strictly for clean-room architecture study (do not commit or bundle).

## Current Files (`C:\Users\Grendy\Documents\fb-poster`)

| File | Purpose |
|------|---------|
| `manifest.json` | Manifest V3 (`v1.1.0`): `storage`, `unlimitedStorage`, `alarms`, `tabs`, `sidePanel`, `scripting`, `power`; `host_permissions` and `content_scripts` on `www`, `web`, and `m.facebook.com`; `Ctrl+Shift+Y` command; real 16/48/128 PNG icons |
| `shared.js` | Single source of truth for `FBP.STORAGE`, `FBP.PROTECTION` (`Instant`/`Balanced`/`Safe`/`Custom`), `FBP.BG_STYLES`, `FBP.FB_URL_PATTERNS`, URL/permalink normalization, nested Spintax, Unicode formatter, pacing/jitter/shuffle/batch-pause math, Pre-Flight checks, CSV extraction/export, failing-group detection, comment normalization, schedule overlap detection, CSP-safe `dataUrlToFile` |
| `background.js` | Service worker: opens side panel on icon click, sanitizes legacy non-array storage keys, syncs `fbp-post-*` / `fbp-wake-*` / `fbp-cmt-*` alarms, `chrome.power` keep-awake, toolbar badge count for waiting comments, posts-come-first comment deferral, **Background Window Safe Mode** (`chrome.windows.create` minimized/unfocused + tab-scoped `MAIN`-world keep-alive + auto-close), repeating schedules advancing from `baseRunAt` |
| `content.js` / `content.css` | Facebook runner: MutationObserver waits, paste-first Lexical multiline insertion (`Shift+Enter` fallback), group link scanner, feed-card/dialog/`View post` targeting, pending-approval detection, up to 3 comments (immediate + timed permalink queuing + photo comments), Image Spintax (`OffscreenCanvas` crop/tone/noise/optional mirror/EXIF strip), Image Sets rotation, video upload (`45s` wait), link-preview wait, `Aa` background style matcher, per-group random delays/batch pauses/volume slowdown/randomized retry (`8-20s`), bottom-left live status toast with Stop button |
| `sidepanel.html` / `sidepanel.css` / `sidepanel.js` | Primary Chrome Side Panel UI with sticky header & tabs (`Content` / `Queue`), live per-group run log, Groups & Setup List modal (+ **Scan FB tab** + **Import CSV**), composer (Unicode formatting, `+ Version`, **Variation Builder** + **Word sets**, **Templates**, Emoji picker, **`Aa`**, **Image Sets**, media strip + **Image Spintax** / **Mirror**, **Preview**), multi & timed **First Comments** (1-3), **Protection** card (`Custom` + shuffle + **Run in background window**), **Pre-Flight Check** modal, **Planning & Frequency** modal, date-grouped **History** modal (+ **Remove failing** + CSV export), **Quick Guide** modal |
| `options.html` / `options.js` | MV3 CSP-compliant Settings page (no inline scripts): default preset, custom min/max/jitter, batch pause, daily limit, shuffle, background window, natural start time, retry toggle, Image Spintax/mirror defaults, default groups, History (+ comment flag, **Remove failing**, Export CSV, Clear) |
| `icons/icon-16.png`, `icon-48.png`, `icon-128.png` | Real PNG icons matching exact declared dimensions |
| `.gitignore` | Excludes `_ref/` |
| `plan.md` / `README.md` | Active implementation plan and setup guide |

Removed obsolete files from `v1.0.0`: `popup.html`, `popup.js`, and 1x1 `icon.png`.

## Feature Status Matrix

| Feature | Status |
|---------|--------|
| Chrome Side Panel (`Ctrl+Shift+Y` / icon click) with sticky header & tabs | Implemented & used live |
| Groups modal + **Scan FB tab** + **Import CSV/TXT/TSV** + named **Setup Lists** | Implemented (CSV import needs live pass) |
| Bulk sequential posting across `www` / `web` / `m.facebook.com` + auto-injection | Verified live |
| Multiline Lexical formatting (`paste` first, `Shift+Enter` fallback) | Verified live |
| Unicode toolbar (`B / I / U / H1 / H2 / bullet / numbered`) + **+ Version** rotation | Implemented |
| **Variation Builder** (visual Spintax + saved **Word sets** + `Enter` / `Ctrl+Enter` / `Esc`) | Implemented |
| **Templates** modal (save/load versions, media, `bgStyle`, comments) | Implemented |
| Emoji picker + **Preview** (3 sample Spintax outputs) | Implemented |
| Immediate **First Comment** (new-card snapshot, `View post` link, modal dialog check, pending-approval detection) | Verified live |
| **Timed & multi first comments** (1-3 per post, optional photo, `0m`-`24h` via `chrome.alarms`, permalink storage, toolbar badge, posts-come-first deferral, Cancel/Stop, overlap warning) | Implemented (needs live Chrome pass) |
| **Protection** (`Instant` / `Balanced` / `Safe` / `Custom` 10-300s + jitter, shuffle, batch pause, volume slowdown at 15+/25+ daily, randomized `8-20s` retry, daily limit) | Implemented (most tested live, no fatal errors) |
| **Pre-Flight Check** modal (tight spacing, identical text/comment, 2h overlap) | Implemented |
| **Live per-group run log** inside side panel active-run card | Implemented |
| **Planning & Frequency** modal (segmented repeat, split date/time, **Natural start time** 0-15m forward jitter, local timezone, **Next run** preview, `chrome.power` keep-awake) | Implemented (alarm/keep-awake needs live pass) |
| **History** (date-grouped, ok/fail/comment counts, plain-word reasons, **Remove failing**, Export CSV, Clear) | Implemented & used live |
| Media upload (up to 6 images at 8 MB or video up to 40 MB, photo-only posts, **All / Random 1**) | Implemented (needs live FB pass) |
| **Image Spintax** (`OffscreenCanvas` crop/tone/noise/optional mirror/metadata strip) | Implemented (needs live FB pass) |
| **Image Sets** (reusable named sets, random set rotation per group) | Implemented (needs live FB pass) |
| Link-preview wait (`5s` on URL-only posts) & **`Aa` background styles** (`<=130` chars text-only) | Implemented (needs live FB pass) |
| **Post/comment as Page or Profile** + direct Page feed posting | Implemented (needs live FB pass) |
| **Buy & Sell** group detection/badges + listing wizard (`Item`/`Vehicle`/`Home`, Condition, Location autocomplete, Meetup checkboxes, required photo, 20-group cap, preview, `"in review"`) | Implemented (needs live FB re-test) |
| **EN/ID post button selectors & diagnostics** (`Submit`/`Posting`/`Kirim`/`Terbitkan`/`Publikasikan`, relative dialog scope, disabled vs. missing report) | Implemented (needs live FB re-test) |
| **Ban-strike cooldown tracker** (`24h/72h/168h/720h`, `fbp_strikes`, auto-pause on restriction, scheduled-run guard, manual Record/Reset in Protection & Settings) | Implemented & unit-tested |
| **Duplicate-content similarity warning** (Pre-Flight check vs. last 7d/50 history `textPreview`s, draft versions, and draft comments) | Implemented & unit-tested |
| **Auto Share** (`Share original` / `Copy into new post`, scheduled re-share, 30m Page watcher rules) | Implemented (needs live FB pass) |
| **Local MCP Connector** (`mcp-server/server.js`, HTTP `/mcp` + `--stdio`, pairing code + Bearer token, 30s polling, `Pending AI Draft` review card) | Implemented & E2E tested locally (needs live Chrome + AI client pass) |
| **Background Window Safe Mode** (minimized/unfocused window, tab-scoped keep-alive, auto-close on finish/stop) | Implemented (needs live Chrome pass) |

## Verification Summary

- **Live confirmed on Facebook:** sequential posting, multiline formatting, immediate first comment, History view, Phase 1 general flow (no fatal errors).
- **Static checks passed:** `node -c` on all 5 JS files (`shared.js`, `background.js`, `content.js`, `sidepanel.js`, `options.js`), zero missing DOM IDs, zero inline `<script>` tags, icon dimensions (16/48/128), storage array guards, Phase 1/2/3 & Background Window smoke tests, `_ref/` ignored in `git status`.
- **REA 7.2.0 analyses:**
  - `fb-poster` clean MV3 scan: `ev_68ba99b013d8dff4679e92eb949920d0f1e36dca066c8fe9fee4bc23d9160272` (5/5 JS files, 0 parse failures, 0 inline-script warnings).
  - Reference extension `1.2.9.127_0` static analysis confirmed it uses two posting modes: (1) **Fast mode** via `declarativeNetRequestWithHostAccess` (`Origin` rewrite) + `/ajax/dtsg/` + `/ajax/react_composer/attachments/photo/upload` + `/api/graphql/` mutations, and (2) **Safe mode** via minimized/unfocused `chrome.windows.create` + visibility/focus keep-alive scripts.

## Still Pending

- Live test pass for: Phase 2 timed/photo comments & badge, Phase 3 media/Image Spintax/Sets/video/`Aa`, and Background Window Safe Mode.
- Feature phases remaining (see [plan.md](file:///C:/Users/Grendy/Documents/fb-poster/plan.md)): optional **Fast Mode** (direct GraphQL requests) and optional **hosted HTTPS/OAuth relay** for web MCP clients.

## Load Unpacked

1. Open `chrome://extensions/` and enable **Developer mode**.
2. Click **Load unpacked** and select `C:\Users\Grendy\Documents\fb-poster`.
3. Click the **FB Poster** icon (or press `Ctrl+Shift+Y`) to open the side panel.
4. Reload any already-open Facebook tab once after installing or updating.
