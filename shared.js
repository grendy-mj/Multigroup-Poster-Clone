/* Shared constants and helpers for FB Poster.
   Loaded via importScripts() in background.js, content_scripts in manifest.json,
   and <script src="shared.js"> in extension HTML pages. */
(function (root) {
  'use strict';

  const FBP_STORAGE = {
    groups: 'fbp_groups',
    groupMeta: 'fbp_groupMeta',
    lists: 'fbp_groupLists',
    pages: 'fbp_pages',
    activeListId: 'fbp_activeListId',
    posts: 'fbp_posts',
    history: 'fbp_history',
    pending: 'fbp_pendingRun',
    commentQueue: 'fbp_commentQueue',
    activeComment: 'fbp_activeComment',
    autoShareRules: 'fbp_autoShareRules',
    activeWatch: 'fbp_activeWatch',
    templates: 'fbp_templates',
    wordSets: 'fbp_wordSets',
    imageSets: 'fbp_imageSets',
    aiBridge: 'fbp_aiBridge',
    aiDrafts: 'fbp_aiDrafts',
    settings: 'fbp_settings',
    dailyCount: 'fbp_dailyCount',
  };

  const FBP_PROTECTION = {
    instant: { id: 'instant', label: 'Instant', minSec: 5, maxSec: 10, desc: '5-10s between groups' },
    balanced: { id: 'balanced', label: 'Balanced', minSec: 30, maxSec: 90, desc: '30-90s random delay' },
    safe: { id: 'safe', label: 'Safe', minSec: 90, maxSec: 210, desc: '90-210s random delay' },
    custom: { id: 'custom', label: 'Custom', minSec: 30, maxSec: 120, desc: 'Custom delay range' },
  };

  const FBP_DEFAULT_SETTINGS = {
    protection: 'balanced',
    customMinSec: 30,
    customMaxSec: 120,
    jitterSec: 15,
    shuffleGroups: false,
    batchPauseEvery: 5,
    batchPauseMin: 2,
    dailyLimit: 25,
    retryOnce: true,
    naturalStartTime: true,
    backgroundWindow: true,
    imageSpintax: true,
    imageSpintaxMirror: false,
  };

  const FBP_BG_STYLES = [
    { id: 'none', label: 'None', swatch: '#ffffff', match: [] },
    { id: 'solid-purple', label: 'Purple', swatch: 'linear-gradient(135deg, #7c3aed, #c026d3)', match: ['purple', 'violet', 'magenta', 'ungu'] },
    { id: 'solid-red', label: 'Red', swatch: '#dc2626', match: ['red', 'crimson', 'merah'] },
    { id: 'solid-blue', label: 'Blue', swatch: 'linear-gradient(135deg, #2563eb, #0ea5e9)', match: ['blue', 'biru'] },
    { id: 'gradient-warm', label: 'Warm', swatch: 'linear-gradient(135deg, #f97316, #ec4899)', match: ['orange', 'sunset', 'pink', 'oranye', 'merah muda'] },
    { id: 'solid-dark', label: 'Dark', swatch: '#18181b', match: ['black', 'dark', 'hitam', 'gelap'] },
  ];

  const NON_GROUP_SLUGS = new Set([
    'feed', 'discover', 'joins', 'create', 'notifications', 'search', 'categories', 'browse',
  ]);

  const FBP_FB_URL_PATTERNS = [
    'https://www.facebook.com/*',
    'https://web.facebook.com/*',
    'https://m.facebook.com/*',
  ];

  function fbpNormalizeGroupUrl(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    let url;
    try {
      url = new URL(trimmed.startsWith('http') ? trimmed : 'https://' + trimmed);
    } catch {
      return null;
    }
    if (!/^(www\.|m\.|mbasic\.|web\.)?facebook\.com$/i.test(url.hostname)) return null;
    const match = url.pathname.match(/^\/groups\/([^/?#]+)/i);
    if (!match) return null;
    const slug = match[1];
    if (NON_GROUP_SLUGS.has(slug.toLowerCase())) return null;
    return `https://www.facebook.com/groups/${slug}/`;
  }

  function fbpParseGroupList(text) {
    const lines = String(text || '').split(/\r?\n/);
    const seen = new Set();
    const valid = [];
    const invalid = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const norm = fbpNormalizeGroupUrl(trimmed);
      if (!norm) {
        invalid.push(trimmed);
        continue;
      }
      if (!seen.has(norm)) {
        seen.add(norm);
        valid.push(norm);
      }
    }
    return { valid, invalid };
  }

  function fbpIsGroupPageUrl(href) {
    return fbpNormalizeGroupUrl(href) !== null;
  }

  function fbpSpintax(text) {
    let out = String(text || '');
    // Resolve innermost braces repeatedly so nested spintax works too.
    const re = /\{([^{}]*\|[^{}]*)\}/;
    let guard = 0;
    while (re.test(out) && guard < 40) {
      out = out.replace(re, (_, opts) => {
        const parts = opts.split('|');
        return parts[Math.floor(Math.random() * parts.length)];
      });
      guard++;
    }
    return out;
  }

  function fbpResolveDelayBounds(protectionId, settings) {
    const s = { ...FBP_DEFAULT_SETTINGS, ...(settings || {}) };
    if (protectionId === 'custom') {
      const minSec = Math.max(10, Math.min(300, Number(s.customMinSec) || 30));
      const maxSec = Math.max(minSec, Math.min(300, Number(s.customMaxSec) || 120));
      return { minSec, maxSec };
    }
    const preset = FBP_PROTECTION[protectionId] || FBP_PROTECTION.balanced;
    return { minSec: preset.minSec, maxSec: preset.maxSec };
  }

  function fbpRandomDelayMs(protectionId, opts) {
    const options = opts || {};
    const { minSec, maxSec } = fbpResolveDelayBounds(protectionId, options);
    const span = Math.max(0, maxSec - minSec);
    let sec = minSec + Math.random() * span;

    // Add extra random jitter (0..jitterSec) except on Instant preset unless explicitly requested.
    const jitterMax = Math.max(0, Math.min(60, Number(options.jitterSec) || 0));
    if (jitterMax > 0 && protectionId !== 'instant') {
      sec += Math.random() * jitterMax;
    }

    // Automatic volume slowdown as daily count rises.
    const dailyCount = Number(options.dailyCount) || 0;
    if (protectionId !== 'instant') {
      if (dailyCount >= 25) sec *= 1.5;
      else if (dailyCount >= 15) sec *= 1.25;
    }

    return Math.round(sec * 1000);
  }

  function fbpRandomRetryDelayMs() {
    return Math.round((8 + Math.random() * 12) * 1000); // 8-20s randomized retry pause
  }

  function fbpBatchPauseMs(batchPauseMin) {
    const min = Math.max(1, Math.min(15, Number(batchPauseMin) || 2));
    // Randomized between [min, min + 1.5] minutes.
    return Math.round((min + Math.random() * 1.5) * 60 * 1000);
  }

  function fbpShuffle(arr) {
    const copy = Array.isArray(arr) ? arr.slice() : [];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function fbpApplyNaturalJitter(baseMs, enabled) {
    if (!enabled) return baseMs;
    const jitterMs = Math.floor(Math.random() * (15 * 60 * 1000 + 1)); // 0..15 min forward, never earlier
    return baseMs + jitterMs;
  }

  function fbpHasSpintax(text) {
    return /\{[^{}]*\|[^{}]*\}/.test(String(text || ''));
  }

  function fbpExtractGroupUrlsFromCsv(rawText) {
    const matches = String(rawText || '').match(/https?:\/\/(?:www\.|m\.|mbasic\.|web\.)?facebook\.com\/groups\/[^\s"',;)]+/gi) || [];
    const seen = new Set();
    const out = [];
    for (const m of matches) {
      const norm = fbpNormalizeGroupUrl(m);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        out.push(norm);
      }
    }
    return out;
  }

  function fbpFriendlyReason(reason) {
    const s = String(reason || '').trim();
    if (!s) return '';
    const map = {
      'pending-approval': 'Pending admin approval (comment skipped)',
      'new-post-not-found': 'Posted, could not locate new post for comment',
      'comment-box-not-found': 'Posted, comment box not found',
      'comment-insert-failed': 'Posted, failed to insert comment text',
      'comment-submit-unconfirmed': 'Posted, comment submit was not confirmed',
    };
    return map[s] || s;
  }

  function fbpFindFailingGroups(history, minFailures = 2) {
    const stats = new Map();
    for (const entry of Array.isArray(history) ? history : []) {
      const g = fbpNormalizeGroupUrl(entry.group);
      if (!g) continue;
      if (!stats.has(g)) stats.set(g, { group: g, ok: 0, fail: 0, recent: [] });
      const st = stats.get(g);
      if (entry.status === 'ok') st.ok++;
      else st.fail++;
      st.recent.push(entry.status);
    }
    const failing = [];
    for (const st of stats.values()) {
      const lastTwo = st.recent.slice(-2);
      const lastTwoFailed = lastTwo.length === 2 && lastTwo.every((x) => x !== 'ok');
      if (st.fail >= minFailures && (st.fail > st.ok || lastTwoFailed)) {
        failing.push({ group: st.group, ok: st.ok, fail: st.fail });
      }
    }
    return failing.sort((a, b) => b.fail - a.fail);
  }

  function fbpRunPreFlight(job, history, settings) {
    const warnings = [];
    const groups = Array.isArray(job.groups) ? job.groups : [];
    const versions = Array.isArray(job.versions) ? job.versions.filter(Boolean) : [];
    const bounds = fbpResolveDelayBounds(job.protection, settings);

    if (groups.length >= 3 && bounds.maxSec < 30) {
      warnings.push(`Short spacing (${bounds.minSec}-${bounds.maxSec}s) across ${groups.length} groups may trigger Facebook rate limits. Consider Balanced or Safe.`);
    }
    if (groups.length >= 3 && versions.length === 1 && !fbpHasSpintax(versions[0])) {
      warnings.push('Identical post text for all groups (no Spintax or extra versions). Consider adding variations.');
    }
    if (groups.length >= 3 && job.comment && !fbpHasSpintax(job.comment)) {
      warnings.push('Identical first comment for all groups (no Spintax). Consider varying comment wording.');
    }

    const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
    const recentSet = new Set();
    for (const h of Array.isArray(history) ? history : []) {
      if (h.status === 'ok' && h.at >= twoHoursAgo) {
        const norm = fbpNormalizeGroupUrl(h.group);
        if (norm) recentSet.add(norm);
      }
    }
    const recentOverlap = groups.filter((g) => recentSet.has(fbpNormalizeGroupUrl(g)));
    if (recentOverlap.length) {
      warnings.push(`${recentOverlap.length} group(s) were already posted to in the last 2 hours (${recentOverlap.slice(0, 3).map(fbpGroupLabel).join(', ')}${recentOverlap.length > 3 ? '...' : ''}).`);
    }
    return warnings;
  }

  function fbpFormatNextRunLabel(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);
    const isTomorrow =
      d.getFullYear() === tomorrow.getFullYear() &&
      d.getMonth() === tomorrow.getMonth() &&
      d.getDate() === tomorrow.getDate();
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    if (sameDay) return `Today at ${time}`;
    if (isTomorrow) return `Tomorrow at ${time}`;
    return `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} at ${time}`;
  }

  function fbpTodayKey() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function fbpNextRunAt(runAt, repeat) {
    const d = new Date(runAt || Date.now());
    if (repeat === 'daily') d.setDate(d.getDate() + 1);
    else if (repeat === 'weekly') d.setDate(d.getDate() + 7);
    else if (repeat === 'monthly') d.setMonth(d.getMonth() + 1);
    else return null;
    while (d.getTime() <= Date.now()) {
      if (repeat === 'daily') d.setDate(d.getDate() + 1);
      else if (repeat === 'weekly') d.setDate(d.getDate() + 7);
      else d.setMonth(d.getMonth() + 1);
    }
    return d.getTime();
  }

  function fbpFormatUnicode(text, mode) {
    if (!text) return '';
    const mapRange = (ch, upperStart, lowerStart, digitStart) => {
      const code = ch.codePointAt(0);
      if (upperStart && code >= 65 && code <= 90) return String.fromCodePoint(upperStart + (code - 65));
      if (lowerStart && code >= 97 && code <= 122) return String.fromCodePoint(lowerStart + (code - 97));
      if (digitStart && code >= 48 && code <= 57) return String.fromCodePoint(digitStart + (code - 48));
      return ch;
    };
    if (mode === 'bold') {
      return Array.from(text, (ch) => mapRange(ch, 0x1D5D4, 0x1D5EE, 0x1D7EC)).join('');
    }
    if (mode === 'italic') {
      return Array.from(text, (ch) => mapRange(ch, 0x1D608, 0x1D622, null)).join('');
    }
    if (mode === 'underline') {
      return Array.from(text, (ch) => (/\s/.test(ch) ? ch : ch + '\u0332')).join('');
    }
    if (mode === 'h1') {
      return Array.from(text.toUpperCase(), (ch) => mapRange(ch, 0x1D5D4, 0x1D5EE, 0x1D7EC)).join('');
    }
    if (mode === 'h2') {
      return Array.from(text, (ch) => mapRange(ch, 0x1D5D4, 0x1D5EE, 0x1D7EC)).join('');
    }
    if (mode === 'bullet') {
      return text.split('\n').map((l) => (l.trim() ? (l.startsWith('• ') ? l : '• ' + l) : l)).join('\n');
    }
    if (mode === 'number') {
      let n = 1;
      return text.split('\n').map((l) => (l.trim() ? `${n++}. ${l.replace(/^\d+\.\s*/, '')}` : l)).join('\n');
    }
    return text;
  }

  function fbpCsvEscape(val) {
    const s = String(val ?? '');
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  async function fbpStorageGet(key, fallback) {
    const res = await chrome.storage.local.get([key]);
    const val = res[key];
    if (val === undefined || val === null) return fallback;
    if (Array.isArray(fallback) && !Array.isArray(val)) return fallback;
    return val;
  }

  async function fbpStorageSet(key, value) {
    await chrome.storage.local.set({ [key]: value });
  }

  function fbpGenId(prefix) {
    return `${prefix || 'id'}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function fbpGroupLabel(url) {
    const norm = fbpNormalizeGroupUrl(url);
    if (!norm) return String(url || '');
    return norm.replace('https://www.facebook.com/groups/', '').replace(/\/$/, '');
  }

  function fbpGroupUrlForOrigin(raw, origin) {
    const norm = fbpNormalizeGroupUrl(raw);
    if (!norm) return null;
    if (!origin) return norm;
    try {
      const o = new URL(origin);
      if (!/^(www\.|m\.|mbasic\.|web\.)?facebook\.com$/i.test(o.hostname)) return norm;
      const parsed = new URL(norm);
      return `${o.origin}${parsed.pathname}`;
    } catch {
      return norm;
    }
  }

  function fbpNormalizeComments(input) {
    if (Array.isArray(input)) {
      return input
        .slice(0, 3)
        .map((c) => {
          if (typeof c === 'string') {
            return { id: fbpGenId('cmt'), text: c.trim(), image: null, delayMinutes: 0 };
          }
          if (!c || typeof c !== 'object') return null;
          const text = String(c.text || '').trim();
          const image = c.image && typeof c.image.dataUrl === 'string' && c.image.dataUrl.startsWith('data:')
            ? c.image
            : null;
          if (!text && !image) return null;
          const delayMinutes = Math.max(0, Math.min(1440, Math.round(Number(c.delayMinutes) || 0)));
          return { id: c.id || fbpGenId('cmt'), text, image, delayMinutes };
        })
        .filter(Boolean);
    }
    const legacy = String(input || '').trim();
    if (!legacy) return [];
    return [{ id: fbpGenId('cmt'), text: legacy, image: null, delayMinutes: 0 }];
  }

  function fbpFormatDelayLabel(delayMinutes) {
    const m = Math.max(0, Math.round(Number(delayMinutes) || 0));
    if (m === 0) return 'Immediately';
    if (m < 60) return `${m}m later`;
    const h = Math.floor(m / 60);
    const rem = m % 60;
    return rem ? `${h}h ${rem}m later` : `${h}h later`;
  }

  function fbpNormalizePostPermalink(raw, origin) {
    if (!raw || typeof raw !== 'string') return null;
    try {
      const base = origin && /^https?:\/\//i.test(origin) ? origin : 'https://www.facebook.com';
      const u = new URL(raw, base);
      if (!/^(www\.|m\.|mbasic\.|web\.)?facebook\.com$/i.test(u.hostname)) return null;
      const p = u.pathname;
      const isPermalink =
        /\/groups\/[^/?#]+\/(posts|permalink)\/[^/?#]+/i.test(p) ||
        u.searchParams.has('multi_permalinks') ||
        u.searchParams.has('story_fbid');
      if (!isPermalink) return null;
      // Preserve only essential query params for story_fbid / multi_permalinks.
      const clean = new URL(u.origin + p);
      if (u.searchParams.has('multi_permalinks')) clean.searchParams.set('multi_permalinks', u.searchParams.get('multi_permalinks'));
      if (u.searchParams.has('story_fbid')) clean.searchParams.set('story_fbid', u.searchParams.get('story_fbid'));
      if (u.searchParams.has('id')) clean.searchParams.set('id', u.searchParams.get('id'));
      return clean.toString();
    } catch {
      return null;
    }
  }

  function fbpFindScheduleOverlaps(targetMs, posts, commentQueue, windowMin = 30) {
    if (!targetMs) return [];
    const windowMs = windowMin * 60 * 1000;
    const warnings = [];
    for (const p of Array.isArray(posts) ? posts : []) {
      if (p && p.status === 'scheduled' && Math.abs((Number(p.runAt) || 0) - targetMs) <= windowMs) {
        warnings.push(`Overlaps scheduled post (${fbpFormatNextRunLabel(p.runAt)})`);
      }
    }
    for (const c of Array.isArray(commentQueue) ? commentQueue : []) {
      if (c && c.status === 'waiting' && Math.abs((Number(c.dueAt) || 0) - targetMs) <= windowMs) {
        warnings.push(`Overlaps queued comment #${c.slot || 1} (${fbpFormatNextRunLabel(c.dueAt)})`);
      }
    }
    return warnings;
  }

  function fbpIsVideoItem(item) {
    if (!item) return false;
    const t = String(item.type || '').toLowerCase();
    if (t.startsWith('video/')) return true;
    return /\.(mp4|mov|webm|m4v)$/i.test(String(item.name || ''));
  }

  function fbpHasUrl(text) {
    return /https?:\/\/[^\s]+/i.test(String(text || ''));
  }

  const FBP_LISTING_CATEGORIES = [
    { id: 'item', label: 'Item for sale' },
    { id: 'vehicle', label: 'Vehicle' },
    { id: 'home', label: 'Home for sale or rent' },
  ];
  const FBP_MAX_LISTING_GROUPS = 20;

  function fbpNormalizeFbUrl(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const u = new URL(trimmed.startsWith('http') ? trimmed : 'https://' + trimmed);
      if (!/^(www\.|m\.|mbasic\.|web\.)?facebook\.com$/i.test(u.hostname)) return null;
      return u.toString();
    } catch {
      return null;
    }
  }

  function fbpIsPageUrl(raw) {
    const fb = fbpNormalizeFbUrl(raw);
    if (!fb) return false;
    return fbpNormalizeGroupUrl(fb) === null;
  }

  function fbpDataUrlToFile(item) {
    if (!item || !item.dataUrl) return null;
    const match = String(item.dataUrl).match(/^data:([^;,]+)?;base64,(.*)$/);
    if (!match) return null;
    const mime = item.type || match[1] || 'image/png';
    const bstr = atob(match[2]);
    const bytes = new Uint8Array(bstr.length);
    for (let i = 0; i < bstr.length; i++) bytes[i] = bstr.charCodeAt(i);
    return new File([bytes], item.name || 'image.png', { type: mime });
  }

  root.FBP = {
    STORAGE: FBP_STORAGE,
    PROTECTION: FBP_PROTECTION,
    DEFAULT_SETTINGS: FBP_DEFAULT_SETTINGS,
    BG_STYLES: FBP_BG_STYLES,
    LISTING_CATEGORIES: FBP_LISTING_CATEGORIES,
    MAX_LISTING_GROUPS: FBP_MAX_LISTING_GROUPS,
    FB_URL_PATTERNS: FBP_FB_URL_PATTERNS,
    normalizeFbUrl: fbpNormalizeFbUrl,
    isPageUrl: fbpIsPageUrl,
    normalizeGroupUrl: fbpNormalizeGroupUrl,
    groupUrlForOrigin: fbpGroupUrlForOrigin,
    parseGroupList: fbpParseGroupList,
    isGroupPageUrl: fbpIsGroupPageUrl,
    spintax: fbpSpintax,
    hasSpintax: fbpHasSpintax,
    resolveDelayBounds: fbpResolveDelayBounds,
    randomDelayMs: fbpRandomDelayMs,
    randomRetryDelayMs: fbpRandomRetryDelayMs,
    batchPauseMs: fbpBatchPauseMs,
    shuffle: fbpShuffle,
    applyNaturalJitter: fbpApplyNaturalJitter,
    extractGroupUrlsFromCsv: fbpExtractGroupUrlsFromCsv,
    friendlyReason: fbpFriendlyReason,
    findFailingGroups: fbpFindFailingGroups,
    runPreFlight: fbpRunPreFlight,
    formatNextRunLabel: fbpFormatNextRunLabel,
    normalizeComments: fbpNormalizeComments,
    formatDelayLabel: fbpFormatDelayLabel,
    normalizePostPermalink: fbpNormalizePostPermalink,
    findScheduleOverlaps: fbpFindScheduleOverlaps,
    todayKey: fbpTodayKey,
    nextRunAt: fbpNextRunAt,
    formatUnicode: fbpFormatUnicode,
    csvEscape: fbpCsvEscape,
    isVideoItem: fbpIsVideoItem,
    hasUrl: fbpHasUrl,
    dataUrlToFile: fbpDataUrlToFile,
    get: fbpStorageGet,
    set: fbpStorageSet,
    genId: fbpGenId,
    groupLabel: fbpGroupLabel,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
