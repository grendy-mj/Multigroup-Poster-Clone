/* Clean-room optional Fast Mode engine for FB Poster (MV3 service worker).
   Uses dynamic declarativeNetRequest rules with excludedInitiatorDomains so
   normal facebook.com browsing tabs are never modified. Supports jazoest/lsd/
   session metadata, upload.facebook.com photo uploads, OffscreenCanvas Image
   Spintax, ban-strike detection, and clean Safe Mode fallback. */
(function (root) {
  'use strict';

  const DNR_RULE_IDS = [9001, 9002, 9003, 9004, 9005, 9006, 9007, 9008];
  let reqCounter = 1;

  function buildOriginRules(originValue) {
    const safeOrigin = String(originValue || 'https://www.facebook.com').replace(/\/+$/, '');
    const makeRule = (id, urlFilter, requestMethods) => ({
      id,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: safeOrigin },
          { header: 'referer', operation: 'set', value: `${safeOrigin}/` },
        ],
      },
      condition: {
        urlFilter,
        resourceTypes: ['xmlhttprequest'],
        requestMethods,
        excludedInitiatorDomains: ['facebook.com'],
      },
    });
    return [
      makeRule(9001, '||www.facebook.com/api/', ['post']),
      makeRule(9002, '||web.facebook.com/api/', ['post']),
      makeRule(9003, '||m.facebook.com/api/', ['post']),
      makeRule(9004, '||upload.facebook.com/', ['post']),
      makeRule(9005, '||rupload.facebook.com/', ['post']),
      makeRule(9006, '||up.facebook.com/', ['post']),
      makeRule(9007, '||facebook.com/ajax/ufi/upload', ['post']),
      makeRule(9008, '||facebook.com/ajax/dtsg/', ['get', 'post']),
    ];
  }

  async function syncOriginRule(enabled, originValue) {
    if (typeof chrome === 'undefined' || !chrome.declarativeNetRequest?.updateDynamicRules) {
      return { ok: false, reason: 'declarativeNetRequest API unavailable.' };
    }
    try {
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: DNR_RULE_IDS,
        addRules: enabled ? buildOriginRules(originValue) : [],
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: err?.message || 'Failed to update origin rules.' };
    }
  }

  function computeJazoest(fbDtsg) {
    const s = String(fbDtsg || '');
    if (!s) return '';
    let sum = 0;
    for (let i = 0; i < s.length; i++) sum += s.charCodeAt(i);
    return `2${sum}`;
  }

  function buildBaseParams(tok) {
    const params = new URLSearchParams({
      av: tok.actorId || '0',
      __user: tok.actorId || '0',
      __a: '1',
      __req: (reqCounter++).toString(36),
      dpr: '1',
      __ccg: 'EXCELLENT',
      __comet_req: '15',
      fb_dtsg: tok.fbDtsg,
      jazoest: computeJazoest(tok.fbDtsg),
      fb_api_caller_class: 'RelayModern',
      server_timestamps: 'true',
    });
    if (tok.lsd) params.set('lsd', tok.lsd);
    if (tok.hs) params.set('__hs', tok.hs);
    if (tok.rev) params.set('__rev', tok.rev);
    if (tok.spinR) params.set('__spin_r', tok.spinR);
    if (tok.spinB) params.set('__spin_b', tok.spinB);
    if (tok.spinT) params.set('__spin_t', tok.spinT);
    return params;
  }

  function parseFbJson(rawText) {
    const cleaned = String(rawText || '').replace(/^for\s*\(\s*;\s*;\s*\)\s*;?/, '').trim();
    if (!cleaned) return null;
    try {
      return JSON.parse(cleaned);
    } catch {
      const firstLine = cleaned.split(/\r?\n/)[0] || '';
      try {
        return JSON.parse(firstLine);
      } catch {
        return null;
      }
    }
  }

  function findTokenInObject(obj, key, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 8) return '';
    if (typeof obj[key] === 'string' && obj[key]) return obj[key];
    for (const v of Object.values(obj)) {
      if (v && typeof v === 'object') {
        const hit = findTokenInObject(v, key, depth + 1);
        if (hit) return hit;
      }
    }
    return '';
  }

  function extractActorIdFromHtml(html) {
    const patterns = [
      /"actorID":"(\d+)"/,
      /"USER_ID":"(\d+)"/,
      /"ACCOUNT_ID":"(\d+)"/,
      /c_user=(\d+)/,
    ];
    for (const re of patterns) {
      const m = String(html || '').match(re);
      if (m && m[1] && m[1] !== '0') return m[1];
    }
    return '';
  }

  function extractDtsgFromHtml(html) {
    const patterns = [
      /"DTSGInitialData",\[\],\{"token":"([^"]+)"/,
      /"DTSGInitData",\[\],\{"token":"([^"]+)"/,
      /name="fb_dtsg"\s+value="([^"]+)"/,
    ];
    for (const re of patterns) {
      const m = String(html || '').match(re);
      if (m && m[1]) return m[1];
    }
    return '';
  }

  function extractSessionMetaFromHtml(html) {
    const s = String(html || '');
    const pick = (re) => (s.match(re) || [])[1] || '';
    return {
      lsd: pick(/"LSD",\[\],\{"token":"([^"]+)"/) || pick(/name="lsd"\s+value="([^"]+)"/),
      hs: pick(/"haste_session":"([^"]+)"/),
      rev: pick(/"client_revision":(\d+)/) || pick(/"__rev":(\d+)/),
      spinR: pick(/"__spin_r":(\d+)/),
      spinB: pick(/"__spin_b":"([^"]+)"/),
      spinT: pick(/"__spin_t":(\d+)/),
    };
  }

  async function fetchSessionTokens(origin = 'https://www.facebook.com') {
    const safeOrigin = String(origin || 'https://www.facebook.com').replace(/\/+$/, '');
    let fbDtsg = '';
    let actorId = '';
    let meta = { lsd: '', hs: '', rev: '', spinR: '', spinB: '', spinT: '' };

    try {
      const res = await fetch(`${safeOrigin}/ajax/dtsg/?__a=1`, {
        method: 'GET',
        credentials: 'include',
        headers: { Accept: '*/*' },
      });
      if (res.ok) {
        const data = parseFbJson(await res.text());
        fbDtsg = findTokenInObject(data, 'token') || '';
        actorId = findTokenInObject(data, 'actorID') || '';
      }
    } catch {}

    // Fetch home HTML for lsd / __rev / __hs / __spin_* and fallback fb_dtsg / actorID.
    try {
      const htmlRes = await fetch(`${safeOrigin}/`, {
        method: 'GET',
        credentials: 'include',
      });
      if (htmlRes.ok) {
        const html = await htmlRes.text();
        if (!fbDtsg) fbDtsg = extractDtsgFromHtml(html);
        if (!actorId) actorId = extractActorIdFromHtml(html);
        meta = extractSessionMetaFromHtml(html);
      }
    } catch (err) {
      if (!fbDtsg) {
        return { ok: false, reason: err?.message || 'Network error fetching Facebook session.' };
      }
    }

    if (!fbDtsg) {
      return { ok: false, reason: 'Could not read fb_dtsg token (make sure you are logged into Facebook in Chrome).' };
    }
    return { ok: true, fbDtsg, actorId: actorId || '', origin: safeOrigin, ...meta };
  }

  async function resolveGroupId(groupUrl, origin = 'https://www.facebook.com') {
    const numericMatch = String(groupUrl || '').match(/\/groups\/(\d{5,})/);
    if (numericMatch) return numericMatch[1];

    try {
      const res = await fetch(groupUrl, { method: 'GET', credentials: 'include' });
      if (!res.ok) return '';
      const html = await res.text();
      const patterns = [
        /"groupID":"(\d{5,})"/,
        /fb:\/\/group\/\?id=(\d{5,})/,
        /"entity_id":"(\d{5,})"/,
      ];
      for (const re of patterns) {
        const m = html.match(re);
        if (m && m[1]) return m[1];
      }
    } catch {}
    return '';
  }

  async function applyImageSpintaxWorker(file, opts) {
    const mime = String(file?.type || '').toLowerCase();
    if (!mime.startsWith('image/') || mime === 'image/gif' || mime === 'image/svg+xml') return file;
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return file;

    try {
      const bitmap = await createImageBitmap(file);
      const cropPct = 0.01 + Math.random() * 0.02;
      const sx = Math.round(bitmap.width * cropPct);
      const sy = Math.round(bitmap.height * cropPct);
      const sw = Math.max(1, bitmap.width - sx * 2);
      const sh = Math.max(1, bitmap.height - sy * 2);
      const canvas = new OffscreenCanvas(sw, sh);
      const ctx = canvas.getContext('2d');
      if (!ctx) return file;

      const brightness = (0.96 + Math.random() * 0.08).toFixed(3);
      const contrast = (0.96 + Math.random() * 0.08).toFixed(3);
      ctx.filter = `brightness(${brightness}) contrast(${contrast})`;
      if (opts?.mirror && Math.random() < 0.5) {
        ctx.translate(sw, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
      bitmap.close?.();

      const outType = mime === 'image/png' ? 'image/jpeg' : mime;
      const blob = await canvas.convertToBlob({ type: outType, quality: 0.92 });
      const ext = outType === 'image/webp' ? '.webp' : '.jpg';
      const baseName = String(file.name || 'image').replace(/\.[^.]+$/, '');
      return new File([blob], `${baseName}_${Date.now().toString(36)}${ext}`, { type: outType });
    } catch {
      return file;
    }
  }

  async function uploadPhotoFast(tok, groupId, item, mediaOpts) {
    if (!item || !item.dataUrl) return { ok: false, reason: 'Invalid image payload.' };
    if (String(item.type || '').startsWith('video/')) {
      return { ok: false, reason: 'Video uploads require Safe Mode.', fallback: true };
    }
    let file = root.FBP?.dataUrlToFile(item);
    if (!file) return { ok: false, reason: 'Could not decode image data.' };

    if (mediaOpts?.imageSpintax) {
      file = await applyImageSpintaxWorker(file, { mirror: Boolean(mediaOpts.imageSpintaxMirror) });
    }

    const fd = new FormData();
    fd.append('fb_dtsg', tok.fbDtsg);
    fd.append('jazoest', computeJazoest(tok.fbDtsg));
    if (tok.lsd) fd.append('lsd', tok.lsd);
    fd.append('source', '8');
    if (tok.actorId) fd.append('profile_id', tok.actorId);
    if (groupId) fd.append('target_id', groupId);
    fd.append('farr', file, file.name || 'photo.jpg');

    const params = buildBaseParams(tok);
    const url = `https://upload.facebook.com/ajax/react_composer/attachments/photo/upload?${params.toString()}`;
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: {
          Accept: '*/*',
          'X-FB-Friendly-Name': 'react_composer_photo_upload',
        },
        body: fd,
      });
    } catch (err) {
      return { ok: false, reason: err?.message || 'Photo upload request failed.', fallback: true };
    }
    if (!res.ok) {
      return { ok: false, reason: `Photo upload HTTP ${res.status}.`, fallback: true };
    }
    const json = parseFbJson(await res.text());
    const photoId = String(
      json?.payload?.photoID || json?.payload?.id || findTokenInObject(json, 'photoID') || ''
    );
    if (!photoId) {
      const errMsg = json?.errorDescription || json?.errorSummary || 'Photo upload did not return a photoID.';
      const blocked = Boolean(root.FBP?.isActionBlockedReason(errMsg));
      return { ok: false, reason: errMsg, blocked, fallback: !blocked };
    }
    return { ok: true, photoId };
  }

  function genUuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `fbp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function buildComposerVariables({ groupId, actorId, text, photoIds, template }) {
    const uuid = genUuid();
    const cleanText = String(text || '');
    const photos = Array.isArray(photoIds) ? photoIds.filter(Boolean) : [];

    if (template && String(template).trim()) {
      const replaced = String(template)
        .replace(/\{\{GROUP_ID\}\}/g, String(groupId))
        .replace(/\{\{ACTOR_ID\}\}/g, String(actorId || ''))
        .replace(/\{\{UUID\}\}/g, uuid)
        .replace(/\{\{MESSAGE\}\}/g, JSON.stringify(cleanText).slice(1, -1))
        .replace(/"\{\{PHOTO_IDS\}\}"/g, JSON.stringify(photos))
        .replace(/\{\{PHOTO_IDS\}\}/g, JSON.stringify(photos));
      return JSON.parse(replaced);
    }

    return {
      input: {
        composer_entry_point: 'inline_composer',
        composer_source_surface: 'group',
        idempotence_token: `${uuid}_FEED`,
        source: 'WWW',
        audience: { to_id: String(groupId) },
        message: { ranges: [], text: cleanText },
        attachments: photos.map((id) => ({ photo: { id: String(id) } })),
        actor_id: String(actorId || ''),
        client_mutation_id: String(Math.floor(Math.random() * 1000) + 1),
      },
      feedLocation: 'GROUP',
      scale: 1,
    };
  }

  async function publishGroupPostFast({ groupUrl, text, images, config, origin, postAsName, imageSpintax, imageSpintaxMirror }) {
    if (postAsName && String(postAsName).trim()) {
      return {
        ok: false,
        reason: 'Post as Page requires Safe Mode.',
        fallback: true,
      };
    }

    const cfg = { ...(root.FBP?.DEFAULT_FAST_CONFIG || {}), ...(config || {}) };
    const docId = String(cfg.docId || '').trim();
    if (!docId) {
      return {
        ok: false,
        reason: 'Fast Mode doc_id is empty (configure it in Settings → Fast Mode).',
        fallback: true,
      };
    }

    const safeOrigin = String(origin || 'https://www.facebook.com').replace(/\/+$/, '');
    await syncOriginRule(true, safeOrigin);

    const tok = await fetchSessionTokens(safeOrigin);
    if (!tok.ok) return { ok: false, reason: tok.reason, fallback: true };

    const groupId = await resolveGroupId(groupUrl, safeOrigin);
    if (!groupId) {
      return { ok: false, reason: 'Could not resolve numeric group ID.', fallback: true };
    }

    const photoIds = [];
    for (const item of Array.isArray(images) ? images : []) {
      const up = await uploadPhotoFast(tok, groupId, item, { imageSpintax, imageSpintaxMirror });
      if (!up.ok) return up;
      photoIds.push(up.photoId);
    }

    let variables;
    try {
      variables = buildComposerVariables({
        groupId,
        actorId: tok.actorId,
        text,
        photoIds,
        template: cfg.variablesTemplate,
      });
    } catch (err) {
      return { ok: false, reason: `Invalid variables template JSON: ${err?.message || err}`, fallback: true };
    }

    const friendlyName = String(cfg.friendlyName || 'ComposerStoryCreateMutation');
    const body = buildBaseParams(tok);
    body.set('fb_api_req_friendly_name', friendlyName);
    body.set('variables', JSON.stringify(variables));
    body.set('doc_id', docId);

    let res;
    try {
      res = await fetch(`${safeOrigin}/api/graphql/`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-FB-Friendly-Name': friendlyName,
        },
        body: body.toString(),
      });
    } catch (err) {
      return { ok: false, reason: err?.message || 'GraphQL request failed.', fallback: true };
    }

    const raw = await res.text();
    const json = parseFbJson(raw);
    if (!res.ok || !json) {
      return { ok: false, reason: `GraphQL HTTP ${res.status} (unparseable response).`, fallback: true };
    }

    const apiErrors = Array.isArray(json.errors) ? json.errors : [];
    const errorMsg = apiErrors[0]?.message || json.errorDescription || json.errorSummary || '';
    if (errorMsg) {
      const blocked = Boolean(root.FBP?.isActionBlockedReason(errorMsg));
      return { ok: false, reason: errorMsg, blocked, fallback: !blocked };
    }

    const story = json?.data?.story_create?.story || null;
    const postId = String(story?.post_id || story?.id || '');
    const permalink = root.FBP?.normalizePostPermalink(story?.url || '')
      || (postId && groupId ? `${safeOrigin}/groups/${groupId}/posts/${postId}/` : '');
    if (!story && !postId) {
      return {
        ok: false,
        reason: 'GraphQL response missing story_create (doc_id or variables template may be outdated).',
        fallback: true,
      };
    }

    return { ok: true, postId, permalink };
  }

  async function testSession(origin = 'https://www.facebook.com') {
    await syncOriginRule(true, origin);
    const tok = await fetchSessionTokens(origin);
    if (!tok.ok) return tok;
    return {
      ok: true,
      actorId: tok.actorId || '(unknown)',
      tokenPreview: `${tok.fbDtsg.slice(0, 6)}... (${tok.fbDtsg.length} chars)`,
      hasLsd: Boolean(tok.lsd),
      jazoest: computeJazoest(tok.fbDtsg),
      origin: tok.origin,
    };
  }

  root.FBPFast = {
    DNR_RULE_IDS,
    buildOriginRules,
    syncOriginRule,
    computeJazoest,
    buildBaseParams,
    parseFbJson,
    extractActorIdFromHtml,
    extractDtsgFromHtml,
    extractSessionMetaFromHtml,
    fetchSessionTokens,
    resolveGroupId,
    buildComposerVariables,
    publishGroupPostFast,
    testSession,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
