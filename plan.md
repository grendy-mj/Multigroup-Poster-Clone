# FB Poster - Implementation Plan

Reference basis: **Multigroup Poster** (`bffigfjkllaipccbpnmckgfhmdmlgdda`, v1.2.9.127).
This file reflects the **current active plan** only — superseded `v1.0.0` notes (popup UI, single flat comment, single startup delay, inline options script, `www`-only matching) have been replaced.

---

## Completed & Verified Live
- [x] **MV3 Chrome Side Panel architecture** (`Ctrl+Shift+Y` / toolbar click), sticky header & tabs, CSP-compliant `options.html` + `options.js`, real 16/48/128 PNG icons, `unlimitedStorage`, `scripting`, `power`, and `_ref/` excluded via `.gitignore`.
- [x] **Shared utilities (`shared.js`)**: unified `FBP.STORAGE` keys (with corrupted-storage array guards), `www` / `web` / `m.facebook.com` URL & vanity-slug normalization, nested Spintax, Unicode formatter (`B/I/U/H1/H2/bullet/number`), CSV helpers.
- [x] **Core composer & publishing**: bulk sequential run engine with cross-navigation resume, auto-injection on open tabs, **+ Version** rotation, **Variation Builder** (Spintax + **Word sets**), **Templates**, Emoji picker, **Preview**, named **Setup Lists** + FB tab scanner, **History** + CSV export.
- [x] **Lexical multiline & First Comment stabilization**: paste-first insertion (`Shift+Enter` fallback), feed-card/dialog/`View post` targeting, pending-approval detection, submit-button + `Enter` fallback, live-verified on Facebook.

---

## Implemented - Pending Full Live Chrome Pass

### Safety, Pacing, Visibility & Scheduler (Phase 1)
- [x] **Protection presets & custom pacing**: `Instant` (5-10s), `Balanced` (30-90s), `Safe` (90-210s), `Custom` (10-300s + 0-60s jitter), daily volume slowdown (`+25%` at 15+, `+50%` at 25+), batch pauses, daily limit, group-order shuffle, randomized retry pause (`8-20s`).
- [x] **Pre-Flight Check modal** (tight spacing, identical text/comment, 2h repeat overlap).
- [x] **Live per-group run log** inside the side panel active-run card.
- [x] **Post History upgrades**: grouped by date with ok/fail/comment counts, plain-word failure reasons, and one-click **Remove failing** cleanup across active groups & saved lists.
- [x] **CSV / TXT / TSV group list import** inside Groups & Lists (raw binary `.xlsx` deferred to stay zero-dependency).
- [x] **Planning & Frequency scheduler**: segmented `Once / Daily / Weekly / Monthly`, split date/time pickers, **Natural start time** (0-15m forward jitter from `baseRunAt`), local timezone display, live **Next run** preview pill, and `chrome.power` keep-awake 1 hour before scheduled runs.
- [ ] Finish spot-checking remaining Phase 1 items live (batch pause, CSV import, repeating alarms, `chrome.power` keep-awake).

### Timed & Multi First Comments (Phase 2)
- [x] Up to **3 comments per post**, each with optional text, photo, and delay (`Immediately`, `15m`, `1h`, `3h`, or custom `1-1440m`).
- [x] Post permalink capture (`FBP.normalizePostPermalink`) + `fbp-cmt-*` alarms per group post.
- [x] Toolbar badge count (`chrome.action.setBadgeText`), waiting summary + next due time, **Cancel all** / **Stop** cancellation.
- [x] **Posts-come-first priority** (defers due comments 2 min during active runs) + **schedule overlap warning** in **Planning & Frequency**.
- [ ] Live Chrome pass: photo comment upload, permalink capture, delayed comment alarm dispatch, badge count, Stop/Cancel.

### Media Depth & Image Spintax (Phase 3)
- [x] **Image Spintax** via `OffscreenCanvas` (`<canvas>` fallback): 1-3% crop, optional mirror, brightness/contrast jitter (`0.96-1.04`), minimal pixel noise, fresh metadata re-encode (skips videos & GIFs).
- [x] **Image Sets** (`fbp_imageSets`): reusable named media sets with random per-group rotation (avoids consecutive repeats).
- [x] **Video upload** (`.mp4` / `.mov` / `.webm`, up to 40 MB, `45s` upload wait) and **link-preview wait** (`5s` on URL-only posts).
- [x] **Text background styles (`Aa`)** popover for short text-only posts (`<=130` chars, no media), persisted in Templates.
- [ ] Live Chrome pass: Image Spintax visual/hash check, Image Sets rotation, video upload, link preview wait, and `Aa` swatch matching.

### Background Execution (Safe Mode - Clean-Room)
- [x] **Background Window Safe Mode**: opens a minimized/unfocused Chrome window (`chrome.windows.create`), injects tab-scoped `MAIN`-world keep-alive across navigations (zero effect on user tabs), auto-closes on finish/stop, and handles manual window close cleanly. Toggleable in **Protection** and **Settings** (defaults ON for both runs and timed comments).
- [ ] Live Chrome pass: verify background posting & timed comments finish cleanly while browsing another tab.

---

## Next Up

### Phase 4 - Identity, Buy & Sell, and Auto Share (implemented, needs live Chrome pass)
- [x] **Post & comment as Page or Profile** switcher (`postAsName` saved in `fbp_pages`, passed to runs and timed comments, switches identity when Facebook offers a switcher) + direct **Page feed posting** targets.
- [x] **Buy & Sell group detection**: auto-detects Buy & Sell groups during runs (`fbp_groupMeta`) and shows toggleable **Buy & Sell** badges inside the Groups & Lists modal.
- [x] **Buy & Sell listing flow**: `item` / `vehicle` / `home` categories, Title/Price/Condition/Location (autocomplete dropdown)/Meetup preferences (`Public meetup`, `Door pick-up`, `Door drop-off`)/Description (Spintax) + required photo upload + Image Spintax + live preview + **20-group cap** + `"in review"` status.
- [x] **EN/ID post button selector & diagnostic fix**: relative `postButtonLabels`, moderated/Indonesian submit labels (`Submit`, `Posting`, `Kirim`, `Terbitkan`, `Publikasikan`), topmost dialog scoping, and disabled-vs-missing button diagnostics.
- [x] **Facebook Auto Share**:
  - [x] Share an existing post URL to saved group lists (`Share original` vs. `Copy into new post`).
  - [x] Scheduled and recurring re-share batches (via `Planning & Frequency`).
  - [x] Auto-share new Page posts watcher (`fbp_autoShareRules`, `fbp-share-watch` alarm every 30 min).
- [ ] Live Chrome verification of Phase 4 (Page switcher, Buy & Sell end-to-end listing wizard, Auto Share original/copy, and Page auto-share watcher selectors on live Facebook).

### Phase 5 - Enhanced Safety, Optional Fast Mode & AI / MCP Connector
- [x] **Enhanced safety pacing**:
  - [x] **Ban-strike cooldown tracker** (`fbp_strikes`, escalating `24h / 72h / 168h / 720h`, auto-pause on EN/ID restriction warnings without retry, blocks scheduled runs during cooldown, manual override in Pre-Flight, **Record strike** / **Reset** UI in Protection & Settings).
  - [x] **Duplicate-content similarity warning** in Pre-Flight (token/trigram Jaccard against last 7d/50 history `textPreview`s at `>=72%`, plus cross-version & cross-comment similarity at `>=80%`).
- [ ] **Optional Fast Mode** (direct web requests alongside Safe Background Window mode — evaluate ban-risk/maintenance/ToS trade-offs before enabling, especially on newer accounts):
  - `declarativeNetRequestWithHostAccess` header rule (`Origin: https://www.facebook.com` on extension POSTs to `facebook.com` API/upload endpoints).
  - Session token fetch (`/ajax/dtsg/?__a=1`) + direct media upload + `/api/graphql/` mutation with configurable template fallback to Safe mode.
- [x] **Local MCP Connector** (clean-room, zero-dependency `mcp-server/server.js` + `AI Assistant (Local MCP)` modal + `Pending AI Draft` review card): HTTP bridge (`127.0.0.1:4789`, pairing code + Bearer token), 30s `chrome.alarms` polling, MCP JSON-RPC over `/mcp` and `--stdio`, draft-only confirmation gate (never auto-publishes, never exposes FB cookies/passwords).
- [ ] Live Chrome + MCP client test pass (pair extension with `node mcp-server/server.js`, send `create_draft`, review & load draft into composer). *(Optional later: HTTPS/OAuth relay for ChatGPT/Claude web.)*
