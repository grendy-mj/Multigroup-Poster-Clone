# FB Poster - Implementation Plan

Reference basis: **Multigroup Poster** (`bffigfjkllaipccbpnmckgfhmdmlgdda`).
This plan tracks what is already implemented in `v1.1.0` and organizes the remaining features into testable phases.

## Completed (v1.1.0 baseline)
- Chrome Side Panel shell (`Ctrl+Shift+Y` / toolbar click), MV3 CSP-compliant Options page, real 16/48/128 PNG icons, `unlimitedStorage`.
- Single source of truth in `shared.js` (`FBP.STORAGE`, URL normalization for `www`/`web`/`m.facebook.com`, vanity slugs, nested Spintax, Unicode formatter, CSV escaping).
- Bulk sequential posting with resume across navigations, Lexical-safe single insertion, `Protection` delay presets (`Instant` 5-10s, `Balanced` 30-90s, `Safe` 90-210s), daily limit guard, 1 auto-retry.
- Side panel UI: `Content` / `Queue` tabs, **Templates** modal, **Variation Builder** (Spintax + saved **Word sets**), **+ Version** rotation, Emoji picker, **Preview**, named **Setup Lists** + FB tab group scanner, History modal + CSV export.
- Multi-image & photo-only posts (up to 6 images, 8 MB each, **All images / Random 1 per group**).
- One-off and repeating scheduler (`daily` / `weekly` / `monthly`) via `chrome.alarms`.

---

## Phase 0 - Stabilize First Comment (verified live)
- [x] Wait for composer dialog to close before searching for the new post.
- [x] Snapshot existing feed cards (`div[role="feed"] > div`, `[aria-posinset]`, `div[role="article"]`) before clicking Post; target only the **new** post card (or click Facebook's `View post` toast link), never an unrelated post.
- [x] Detect pending admin approval (`pending-approval`) and skip commenting cleanly instead of hitting the wrong post.
- [x] Click the target card's **Comment** button if collapsed, and search both the card and any newly opened comment `div[role="dialog"]`.
- [x] Prefer clicking the comment composer's enabled **Submit / Comment / Send** button, with full `Enter` key fallback, and verify the comment cleared or appeared.
- [x] Preserve multiline formatting in Facebook's Lexical editor (synthetic `paste` first, `Shift+Enter` fallback).
- [x] Pin `.topbar` and `.tabs` in `sidepanel.css` so History, Settings, Help, and Queue stay visible while scrolling.
- [x] Confirmed end-to-end on a live test Facebook group (multiline post + first comment).

---

## Phase 1 - Safety, Pacing & Visibility (implemented, needs live Chrome pass)
- [x] **Custom delay range (10-300s)** with extra random jitter (`0-60s`) in Protection card and Settings.
- [x] **Shuffle group order** toggle per run.
- [x] **Batch pauses** (pause `N` to `N+1.5` min every `M` posts, configurable in Settings) and **automatic volume slowdown** (`+25%` at 15+ daily, `+50%` at 25+ daily).
- [x] **Randomized retry pause** (`8-20s`, replacing fixed 3s retry delay).
- [x] **Pre-Flight Check modal** before `Publish Now`: flags tight spacing (`<30s` on 3+ groups), identical text/comments without Spintax, and groups posted within the last 2 hours.
- [x] **Live per-group run log** inside the side panel (row-by-row status: waiting, posting, retrying, posted, in review, failed + note).
- [x] **Post History upgrades**: grouped by date (`Today`, `Yesterday`, formatted date), posted/failed/comment counts, plain-word failure reasons (`FBP.friendlyReason`), and **Remove failing** one-click cleanup across active groups & saved Setup Lists.
- [x] **CSV / TXT / TSV group list import** inside the Groups & Lists modal (dedupes and extracts Facebook group URLs; Excel users can Save As CSV). *(Raw binary `.xlsx` parsing intentionally deferred to stay zero-dependency.)*
- [x] **Planning & Frequency scheduler upgrades** (from reference modal):
  - [x] Segmented `Once / Daily / Weekly / Monthly` toggle with split date + time pickers.
  - [x] **Natural start time** toggle: adds random `0-15 min` forward jitter on each run (never earlier), advancing from `baseRunAt` on repeats so schedule never drifts.
  - [x] Local timezone display via `Intl.DateTimeFormat().resolvedOptions().timeZone`.
  - [x] Live **Next run** preview pill.
  - [x] **Keep-awake** (`chrome.power.requestKeepAwake('system')`) in the hour before a scheduled post (via `fbp-wake-*` alarm) and while a run is active; released afterwards.
- [ ] Live Chrome verification of Phase 1 (most tested with no fatal errors; finish spot-checking remaining items like batch pause, CSV import, repeating alarms, and `chrome.power` keep-awake).

---

## Phase 2 - Timed & Multi First Comments
- [ ] Up to **3 comments per post**, each with optional text, photo, and timing (`Immediately`, `15m`, `1h`, `3h`, or custom up to `24h` after each group's own post).
- [ ] Persist exact post permalink after publishing so delayed comments open the right post via `chrome.alarms`.
- [ ] **Toolbar badge count** (`chrome.action.setBadgeText`) showing waiting comments.
- [ ] **Comment row summary** showing count waiting + next due time; **Stop** cancels remaining queued comments.
- [ ] **Posts-come-first priority**: defer due comments while an active posting run is in progress, plus **schedule overlap warning**.

---

## Phase 3 - Media Depth & Image Spintax
- [ ] **Image Spintax** via `OffscreenCanvas`: light crop, optional mirror, subtle brightness/contrast jitter, minimal noise, and fresh metadata export per group.
- [ ] **Image Sets**: reusable named sets of photos/videos; each group post picks one set at random.
- [ ] **Video upload** support (`.mp4` / `.mov`) and link-preview verification.
- [ ] **Text background styles (`Aa`)** for short text-only posts.

---

## Phase 4 - Identity, Buy & Sell, and Auto Share
- [ ] **Post & comment as Page or Profile** switcher (where Facebook and the group allow it), plus direct Page feed posting.
- [ ] **Buy & Sell group detection**: badge Buy & Sell groups before posting.
- [ ] **Buy & Sell listing flow** (item / vehicle / home, up to 20 groups per run, title/price/description/photos preview, `"in review"` status).
- [ ] **Facebook Auto Share**:
  - Share existing post URL to saved group lists (`Share original` vs. `Copy into new post`).
  - Scheduled and recurring re-share batches.
  - Auto-share new Page / profile posts to a linked group list.

---

## Phase 5 - Fast Mode & AI / MCP Connector
- [ ] **Fast vs. Safe posting mode** (keep Safe composer mode as default; evaluate Fast mode carefully against Facebook's terms/rate limits).
- [ ] **Optional MCP Connector** for ChatGPT / Claude: local draft-confirm-publish bridge with pairing code (never exposing Facebook credentials).
