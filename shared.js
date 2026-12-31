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
    strikes: 'fbp_strikes',
    fastConfig: 'fbp_fastConfig',
    settings: 'fbp_settings',
    dailyCount: 'fbp_dailyCount',
  };

  const FBP_DEFAULT_FAST_CONFIG = {
    docId: '',
    friendlyName: 'ComposerStoryCreateMutation',
    variablesTemplate: '',
  };

  const FBP_STRIKE_COOLDOWN_HOURS = [24, 72, 168, 720];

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
    postingMode: 'safe',
    fastFallbackToSafe: true,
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

  function fbpFormatDurationShort(ms) {
    const totalMin = Math.max(1, Math.ceil(Number(ms || 0) / 60000));
    if (totalMin < 60) return `${totalMin}m`;
    const hours = Math.floor(totalMin / 60);
    const mins = totalMin % 60;
    if (hours < 24) return mins ? `${hours}h ${mins}m` : `${hours}h`;
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours ? `${days}d ${remHours}h` : `${days}d`;
  }

  function fbpIsActionBlockedReason(text) {
    const s = String(text || '').toLowerCase();
    if (!s) return false;
    const phrases = [
      'action blocked',
      'temporarily blocked',
      'temporarily restricted',
      'posting limited',
      'limited by facebook',
      "can't use this feature",
      'you are temporarily blocked',
      'limit how often you can post',
      'suspended',
      'try again later',
      'diblokir sementara',
      'dibatasi sementara',
      'akun anda dibatasi',
      'tidak dapat menggunakan fitur ini',
      'terlalu cepat',
    ];
    return phrases.some((p) => s.includes(p));
  }

  function fbpGetStrikeState(raw, now = Date.now()) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const count = Math.max(0, Math.floor(Number(src.count) || 0));
    const cooldownUntil = Math.max(0, Number(src.cooldownUntil) || 0);
    const lastAt = Math.max(0, Number(src.lastAt) || 0);
    const lastReason = String(src.lastReason || '');
    const history = Array.isArray(src.history) ? src.history.slice(-20) : [];
    const activeCooldown = cooldownUntil > now;
    const remainingMs = activeCooldown ? cooldownUntil - now : 0;
    const nextCooldownHours = FBP_STRIKE_COOLDOWN_HOURS[Math.min(count, FBP_STRIKE_COOLDOWN_HOURS.length - 1)];
    return {
      count,
      lastAt,
      cooldownUntil,
      lastReason,
      history,
      activeCooldown,
      remainingMs,
      remainingLabel: activeCooldown ? fbpFormatDurationShort(remainingMs) : '',
      nextCooldownHours,
    };
  }

  function fbpApplyStrike(raw, reason = 'Manual strike recorded', now = Date.now()) {
    const st = fbpGetStrikeState(raw, now);
    const nextCount = st.count + 1;
    const hours = FBP_STRIKE_COOLDOWN_HOURS[Math.min(nextCount - 1, FBP_STRIKE_COOLDOWN_HOURS.length - 1)];
    const cooldownUntil = now + hours * 60 * 60 * 1000;
    const cleanReason = String(reason || 'Possible Facebook restriction').trim().slice(0, 180);
    const history = [...st.history, { at: now, hours, reason: cleanReason }].slice(-20);
    return {
      count: nextCount,
      lastAt: now,
      cooldownUntil,
      lastReason: cleanReason,
      history,
    };
  }

  function fbpStripSpintaxSample(text) {
    return String(text || '')
      .replace(/\{([^{}]+)\}/g, (_, group) => group.split('|')[0] || '')
      .toLowerCase()
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function fbpTextSimilarity(a, b) {
    const sa = fbpStripSpintaxSample(a);
    const sb = fbpStripSpintaxSample(b);
    if (!sa || !sb) return 0;
    if (sa === sb) return 1;

    const tokA = new Set(sa.split(' ').filter((w) => w.length >= 2));
    const tokB = new Set(sb.split(' ').filter((w) => w.length >= 2));
    let tokenScore = 0;
    if (tokA.size && tokB.size) {
      let inter = 0;
      for (const t of tokA) if (tokB.has(t)) inter++;
      tokenScore = inter / (tokA.size + tokB.size - inter);
    }

    // Character trigram Jaccard catches near-duplicate wording & short posts.
    let triScore = 0;
    if (sa.length >= 4 && sb.length >= 4) {
      const triA = new Set();
      const triB = new Set();
      for (let i = 0; i <= sa.length - 3; i++) triA.add(sa.slice(i, i + 3));
      for (let i = 0; i <= sb.length - 3; i++) triB.add(sb.slice(i, i + 3));
      let inter = 0;
      for (const t of triA) if (triB.has(t)) inter++;
      triScore = inter / (triA.size + triB.size - inter);
    }

    return Math.max(tokenScore, triScore);
  }

  function fbpFindSimilarContentWarnings(job, history) {
    const warnings = [];
    const versions = Array.isArray(job?.versions)
      ? job.versions.map((v) => String(v || '').trim()).filter(Boolean)
      : [];
    const comments = Array.isArray(job?.comments)
      ? job.comments.map((c) => String(c?.text || '').trim()).filter(Boolean)
      : [];

    // 1. Check draft versions against each other.
    for (let i = 0; i < versions.length; i++) {
      for (let j = i + 1; j < versions.length; j++) {
        const sim = fbpTextSimilarity(versions[i], versions[j]);
        if (sim >= 0.8) {
          warnings.push(`Draft Version ${i + 1} and Version ${j + 1} are ${Math.round(sim * 100)}% similar. Change wording further to reduce duplicate risk.`);
          break;
        }
      }
    }

    // 2. Check draft comments against each other.
    for (let i = 0; i < comments.length; i++) {
      for (let j = i + 1; j < comments.length; j++) {
        const sim = fbpTextSimilarity(comments[i], comments[j]);
        if (sim >= 0.8) {
          warnings.push(`Comment #${i + 1} and Comment #${j + 1} are ${Math.round(sim * 100)}% similar. Vary your follow-up comments.`);
          break;
        }
      }
    }

    // 3. Check primary draft text against recent History (last 7 days, last 50 entries).
    const probeText = job?.runType === 'listing'
      ? [job?.listing?.title, versions[0]].filter(Boolean).join(' ')
      : (versions[0] || '');
    if (probeText && fbpStripSpintaxSample(probeText).length >= 10) {
      const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
      const recent = (Array.isArray(history) ? history : [])
        .filter((h) => h && h.status === 'ok' && h.at >= weekAgo && h.textPreview)
        .slice(-50)
        .reverse();
      let best = null;
      for (const h of recent) {
        const sim = fbpTextSimilarity(probeText, h.textPreview);
        if (sim >= 0.72 && (!best || sim > best.sim)) {
          best = { sim, entry: h };
        }
      }
      if (best) {
        const ago = fbpFormatDurationShort(Date.now() - best.entry.at);
        warnings.push(`Post text is ${Math.round(best.sim * 100)}% similar to a post from ${ago} ago (${fbpGroupLabel(best.entry.group)}). Vary wording or add Spintax before posting.`);
      }
    }

    return warnings;
  }

  function fbpRunPreFlight(job, history, settings, strikes) {
    const warnings = [];
    const strikeState = fbpGetStrikeState(strikes);
    if (strikeState.activeCooldown) {
      warnings.push(`Cooldown active: Strike #${strikeState.count} (${strikeState.remainingLabel} left). Continuing may risk a longer restriction.`);
    }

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

    warnings.push(...fbpFindSimilarContentWarnings(job, history));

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

  function fbpUnmapBoldItalicChar(ch) {
    const code = ch.codePointAt(0);
    // Mathematical Serif Bold (A-Z, a-z, 0-9) -> h1
    if (code >= 0x1D400 && code <= 0x1D419) return { ch: String.fromCodePoint(65 + (code - 0x1D400)), style: 'serif-bold' };
    if (code >= 0x1D41A && code <= 0x1D433) return { ch: String.fromCodePoint(97 + (code - 0x1D41A)), style: 'serif-bold' };
    if (code >= 0x1D7CE && code <= 0x1D7D7) return { ch: String.fromCodePoint(48 + (code - 0x1D7CE)), style: 'serif-bold' };
    // Mathematical Sans-Serif Bold (A-Z, a-z, 0-9) -> bold
    if (code >= 0x1D5D4 && code <= 0x1D5ED) return { ch: String.fromCodePoint(65 + (code - 0x1D5D4)), style: 'bold' };
    if (code >= 0x1D5EE && code <= 0x1D607) return { ch: String.fromCodePoint(97 + (code - 0x1D5EE)), style: 'bold' };
    if (code >= 0x1D7EC && code <= 0x1D7F5) return { ch: String.fromCodePoint(48 + (code - 0x1D7EC)), style: 'bold' };
    // Mathematical Sans-Serif Italic (A-Z, a-z) -> italic
    if (code >= 0x1D608 && code <= 0x1D621) return { ch: String.fromCodePoint(65 + (code - 0x1D608)), style: 'italic' };
    if (code >= 0x1D622 && code <= 0x1D63B) return { ch: String.fromCodePoint(97 + (code - 0x1D622)), style: 'italic' };
    // Mathematical Sans-Serif Bold Italic (A-Z, a-z) -> h2
    if (code >= 0x1D63C && code <= 0x1D655) return { ch: String.fromCodePoint(65 + (code - 0x1D63C)), style: 'bold-italic' };
    if (code >= 0x1D656 && code <= 0x1D66F) return { ch: String.fromCodePoint(97 + (code - 0x1D656)), style: 'bold-italic' };
    return { ch, style: null };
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

    if (mode === 'underline') {
      const chars = Array.from(text);
      let nonSpace = 0;
      let underlined = 0;
      for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        if (ch === '\u0332' || /\s/.test(ch)) continue;
        nonSpace++;
        if (chars[i + 1] === '\u0332') underlined++;
      }
      const stripped = text.replace(/\u0332/g, '');
      // Toggle off when every non-space character is already underlined.
      if (nonSpace > 0 && underlined === nonSpace) return stripped;
      return Array.from(stripped, (ch) => (/\s/.test(ch) ? ch : ch + '\u0332')).join('');
    }

    if (mode === 'bold' || mode === 'italic' || mode === 'h1' || mode === 'h2') {
      const styleMap = {
        bold: 'bold',
        italic: 'italic',
        h1: 'serif-bold',
        h2: 'bold-italic',
      };
      const targetStyle = styleMap[mode];
      const tokens = Array.from(text).filter((ch) => ch !== '\u0332').map(fbpUnmapBoldItalicChar);
      let targetCount = 0;
      let convertibleCount = 0;
      for (const tok of tokens) {
        const isLetter = /[A-Za-z]/.test(tok.ch);
        const isDigit = /[0-9]/.test(tok.ch);
        const convertible = (mode === 'italic' || mode === 'h2') ? isLetter : (isLetter || isDigit);
        if (!convertible) continue;
        convertibleCount++;
        if (tok.style === targetStyle) targetCount++;
      }

      const plainText = Array.from(text, (ch) => (ch === '\u0332' ? ch : fbpUnmapBoldItalicChar(ch).ch)).join('');
      // Toggle off to plain text if selection is already fully formatted in this style.
      if (convertibleCount > 0 && targetCount === convertibleCount) {
        return plainText;
      }

      const base = mode === 'h1' ? plainText.toUpperCase() : plainText;
      return Array.from(base, (ch) => {
        if (ch === '\u0332') return ch;
        if (mode === 'italic') return mapRange(ch, 0x1D608, 0x1D622, null);
        if (mode === 'h1') return mapRange(ch, 0x1D400, 0x1D41A, 0x1D7CE);
        if (mode === 'h2') return mapRange(ch, 0x1D63C, 0x1D656, 0x1D7EC);
        return mapRange(ch, 0x1D5D4, 0x1D5EE, 0x1D7EC);
      }).join('');
    }

    if (mode === 'bullet') {
      const lines = text.split('\n');
      const nonEmpty = lines.filter((l) => l.trim().length > 0);
      const allBulleted = nonEmpty.length > 0 && nonEmpty.every((l) => /^\s*•\s+/.test(l));
      if (allBulleted) {
        return lines.map((l) => l.replace(/^(\s*)•\s+/, '$1')).join('\n');
      }
      return lines.map((l) => {
        if (!l.trim()) return l;
        return /^\s*•\s+/.test(l) ? l : '• ' + l.replace(/^\d+\.\s+/, '');
      }).join('\n');
    }

    if (mode === 'number') {
      const lines = text.split('\n');
      const nonEmpty = lines.filter((l) => l.trim().length > 0);
      const allNumbered = nonEmpty.length > 0 && nonEmpty.every((l) => /^\s*\d+\.\s+/.test(l));
      if (allNumbered) {
        return lines.map((l) => l.replace(/^(\s*)\d+\.\s+/, '$1')).join('\n');
      }
      let n = 1;
      return lines.map((l) => {
        if (!l.trim()) return l;
        return `${n++}. ${l.replace(/^(?:•\s+|\d+\.\s+)/, '')}`;
      }).join('\n');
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
    DEFAULT_FAST_CONFIG: FBP_DEFAULT_FAST_CONFIG,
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
    STRIKE_COOLDOWN_HOURS: FBP_STRIKE_COOLDOWN_HOURS,
    formatDurationShort: fbpFormatDurationShort,
    isActionBlockedReason: fbpIsActionBlockedReason,
    getStrikeState: fbpGetStrikeState,
    applyStrike: fbpApplyStrike,
    textSimilarity: fbpTextSimilarity,
    findSimilarContentWarnings: fbpFindSimilarContentWarnings,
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
