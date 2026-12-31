/* FB Poster content script — runs inside facebook.com tabs.
   Handles group link scanning, resilient Lexical composer filling,
   group-by-group run resumption across navigations, and a minimal
   in-page progress toast while a run is active. */
(function () {
  'use strict';

  if (globalThis.__fbpContentLoaded) return;
  globalThis.__fbpContentLoaded = true;

  const SEL = {
    openComposerTriggers: [
      'div[role="button"] span',
      '[aria-label*="Write something" i]',
      '[aria-label*="Create a public post" i]',
      '[aria-label*="Start a discussion" i]',
      '[aria-label*="Tulis sesuatu" i]',
      '[aria-label*="Buat postingan publik" i]',
      '[aria-label*="Mulai diskusi" i]',
    ],
    dialogComposer: [
      'div[role="dialog"] div[role="textbox"][contenteditable="true"]',
      'div[role="dialog"] [contenteditable="true"][data-lexical-editor="true"]',
      'div[role="dialog"] [contenteditable="true"]',
    ],
    fallbackComposer: [
      'div[role="textbox"][contenteditable="true"][data-lexical-editor="true"]',
      'div[role="textbox"][contenteditable="true"]',
    ],
    // Relative to the composer dialog scope (do NOT prefix with div[role="dialog"]).
    postButtonLabels: [
      'div[role="button"][aria-label="Post" i]',
      'div[role="button"][aria-label="Publish" i]',
      'div[role="button"][aria-label="Poster" i]',
      'div[role="button"][aria-label="Submit" i]',
      'div[role="button"][aria-label="Submit post" i]',
      'div[role="button"][aria-label="Posting" i]',
      'div[role="button"][aria-label="Kirim" i]',
      'div[role="button"][aria-label="Kirim postingan" i]',
      'div[role="button"][aria-label="Terbitkan" i]',
      'div[role="button"][aria-label="Publikasikan" i]',
      'button[type="submit"]',
    ],
    groupLink: 'a[href*="/groups/"]',
  };

  let runningLock = false;
  let cancelRequested = false;
  let delayTimer = null;
  let countdownInterval = null;
  let toastEl = null;

  function sleep(ms) {
    return new Promise((resolve) => {
      delayTimer = setTimeout(() => {
        delayTimer = null;
        resolve();
      }, ms);
    });
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const style = window.getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  }

  function queryFirstVisible(selectors, root = document) {
    for (const sel of selectors) {
      const nodes = root.querySelectorAll(sel);
      for (const node of nodes) {
        if (isVisible(node)) return node;
      }
    }
    return null;
  }

  function waitForVisible(selectors, timeoutMs = 12000) {
    const immediate = queryFirstVisible(selectors);
    if (immediate) return Promise.resolve(immediate);

    return new Promise((resolve) => {
      let done = false;
      const finish = (node) => {
        if (done) return;
        done = true;
        observer.disconnect();
        clearTimeout(timer);
        resolve(node);
      };
      const observer = new MutationObserver(() => {
        const hit = queryFirstVisible(selectors);
        if (hit) finish(hit);
      });
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
      const timer = setTimeout(() => finish(null), timeoutMs);
    });
  }

  /* ---------- floating progress toast (only during active run) ---------- */
  function showToast(text, meta, showStop = true) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'fbp-toast';
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');

      const body = document.createElement('div');
      body.className = 'fbp-toast-body';
      const title = document.createElement('div');
      title.className = 'fbp-toast-title';
      const sub = document.createElement('div');
      sub.className = 'fbp-toast-sub';
      body.appendChild(title);
      body.appendChild(sub);

      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.className = 'fbp-toast-stop';
      stopBtn.textContent = 'Stop';
      stopBtn.addEventListener('click', () => {
        cancelRequested = true;
        clearTimers();
        safeSend({ type: 'STOP_RUN' });
        showToast('Run stopped', 'Cancelled from page', false);
        setTimeout(hideToast, 2500);
      });

      toastEl.appendChild(body);
      toastEl.appendChild(stopBtn);
      document.body.appendChild(toastEl);
    }
    toastEl.querySelector('.fbp-toast-title').textContent = text;
    toastEl.querySelector('.fbp-toast-sub').textContent = meta || '';
    toastEl.querySelector('.fbp-toast-stop').style.display = showStop ? 'inline-flex' : 'none';
    toastEl.classList.add('is-open');
  }

  function hideToast() {
    if (toastEl) toastEl.classList.remove('is-open');
  }

  function clearTimers() {
    if (delayTimer) {
      clearTimeout(delayTimer);
      delayTimer = null;
    }
    if (countdownInterval) {
      clearInterval(countdownInterval);
      countdownInterval = null;
    }
  }

  function safeSend(msg) {
    try {
      chrome.runtime.sendMessage(msg).catch(() => {});
    } catch {
      // Extension context may be invalidated during reload.
    }
  }

  /* ---------- group scanning ---------- */
  function scanGroups() {
    const seen = new Set();
    const groups = [];
    const anchors = document.querySelectorAll(SEL.groupLink);
    for (const a of anchors) {
      const norm = FBP.normalizeGroupUrl(a.href);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      const label = (a.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
      groups.push({ url: norm, name: label || FBP.groupLabel(norm) });
    }
    return groups;
  }

  /* ---------- daily count helper ---------- */
  async function getDailyCount() {
    const today = FBP.todayKey();
    const stored = await FBP.get(FBP.STORAGE.dailyCount, { date: today, count: 0 });
    if (!stored || stored.date !== today) return 0;
    return Number(stored.count) || 0;
  }

  async function incrementDailyCount() {
    const today = FBP.todayKey();
    const count = (await getDailyCount()) + 1;
    await FBP.set(FBP.STORAGE.dailyCount, { date: today, count });
    return count;
  }

  /* ---------- composer automation ---------- */
  function findDiscussionTab() {
    const tabs = document.querySelectorAll('a[role="tab"], div[role="tab"], [role="tablist"] a');
    for (const tab of tabs) {
      if (!isVisible(tab)) continue;
      const txt = (tab.innerText || tab.getAttribute('aria-label') || '').trim().toLowerCase();
      if (txt === 'discussion' || txt === 'diskusi') return tab;
    }
    return null;
  }

  function findOpenComposerTrigger() {
    const triggerPhrases = [
      'write something',
      'create a public post',
      'start a discussion',
      "what's on your mind",
      'create post',
      'share something',
      'start a post',
      'tulis sesuatu',
      'buat postingan publik',
      'buat postingan',
      'mulai diskusi',
      'apa yang anda pikirkan',
      'bagikan sesuatu',
    ];
    const buttons = document.querySelectorAll('div[role="button"], button');
    for (const btn of buttons) {
      if (!isVisible(btn)) continue;
      const txt = (btn.innerText || btn.getAttribute('aria-label') || '').trim().toLowerCase();
      if (txt && txt.length <= 120 && triggerPhrases.some((p) => txt.includes(p))) return btn;
    }
    return null;
  }

  async function waitForComposerTrigger(timeoutMs = 10000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const box = queryFirstVisible(SEL.dialogComposer);
      if (box) return { type: 'box', el: box };
      const trigger = findOpenComposerTrigger();
      if (trigger) return { type: 'trigger', el: trigger };
      if (cancelRequested) return null;
      await sleep(400);
    }
    return null;
  }

  async function openComposer() {
    let hit = await waitForComposerTrigger(10000);

    // If a Buy & Sell group landed on the "Buy and sell" tab, switch to "Discussion" first.
    if (!hit && FBP.isGroupPageUrl(location.href)) {
      const discTab = findDiscussionTab();
      if (discTab && discTab.getAttribute('aria-selected') !== 'true') {
        discTab.click();
        await sleep(600);
        hit = await waitForComposerTrigger(6000);
      }
    }

    if (hit?.type === 'box') return hit.el;

    if (hit?.type === 'trigger') {
      hit.el.scrollIntoView({ block: 'center', behavior: 'instant' });
      hit.el.click();
      let box = await waitForVisible(SEL.dialogComposer, 8000);
      if (box) return box;

      // Retry click once in case React hadn't attached the dialog handler yet.
      const retryTrig = findOpenComposerTrigger() || hit.el;
      retryTrig.click();
      box = await waitForVisible(SEL.dialogComposer, 5000);
      if (box) return box;
    }

    return waitForVisible(SEL.fallbackComposer, 4000);
  }

  function composerHasText(el) {
    return (el.innerText || el.textContent || '').replace(/\u200b/g, '').trim().length > 0;
  }

  async function insertIntoLexicalComposer(el, text) {
    const normalized = String(text || '').replace(/\r\n?/g, '\n');
    const hasNewlines = normalized.includes('\n');

    el.focus();
    el.click();
    await sleep(250);

    // Clear leftover draft only if the composer is not empty.
    if (composerHasText(el)) {
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      try {
        document.execCommand('delete', false, null);
      } catch {}
      await sleep(150);
    }

    // Method 1 (preferred for multiline): synthetic paste event.
    // Facebook's Lexical editor natively parses \n into line breaks in one atomic step.
    if (hasNewlines) {
      try {
        const dt = new DataTransfer();
        dt.setData('text/plain', normalized);
        el.dispatchEvent(new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        }));
      } catch {}

      await sleep(300);
      if (composerHasText(el)) return true;
    }

    // Method 2: execCommand per line using Shift+Enter for line breaks
    // (Lexical ignores execCommand('insertLineBreak'), and Shift+Enter won't submit comment boxes).
    try {
      const lines = normalized.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (i > 0) {
          el.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }));
          await sleep(40);
        }
        if (lines[i]) {
          document.execCommand('insertText', false, lines[i]);
        }
      }
    } catch {}

    await sleep(250);
    if (composerHasText(el)) return true;

    // Method 3: single beforeinput event (do NOT also dispatch a duplicate input event).
    try {
      el.dispatchEvent(new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: normalized,
      }));
    } catch {}

    await sleep(250);
    if (composerHasText(el)) return true;

    // Method 4: paste fallback for single-line inputs if execCommand/beforeinput didn't stick.
    if (!hasNewlines) {
      try {
        const dt = new DataTransfer();
        dt.setData('text/plain', normalized);
        el.dispatchEvent(new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        }));
      } catch {}

      await sleep(250);
    }

    return composerHasText(el);
  }

  const POST_BUTTON_TEXTS = new Set([
    'post',
    'publish',
    'poster',
    'submit',
    'submit post',
    'posting',
    'kirim',
    'kirim postingan',
    'terbitkan',
    'publikasikan',
  ]);

  function getComposerScope(composerEl) {
    const ownDialog = composerEl?.closest('div[role="dialog"]');
    if (ownDialog && isVisible(ownDialog)) return ownDialog;
    const dialogs = Array.from(document.querySelectorAll('div[role="dialog"]')).filter(isVisible);
    return dialogs[dialogs.length - 1] || document;
  }

  function isButtonDisabled(btn) {
    return !btn || btn.disabled === true || btn.getAttribute('aria-disabled') === 'true';
  }

  function findEnabledPostButton(composerEl) {
    const scope = getComposerScope(composerEl);
    const direct = queryFirstVisible(SEL.postButtonLabels, scope);
    if (direct && !isButtonDisabled(direct)) return direct;

    const buttons = scope.querySelectorAll('div[role="button"], button');
    for (const btn of buttons) {
      if (!isVisible(btn) || isButtonDisabled(btn)) continue;
      const label = (btn.getAttribute('aria-label') || btn.innerText || '').trim().toLowerCase();
      if (POST_BUTTON_TEXTS.has(label)) return btn;
    }
    return null;
  }

  function describePostButtonFailure(composerEl, prefix = 'Post button') {
    const scope = getComposerScope(composerEl);
    const buttons = Array.from(scope.querySelectorAll('div[role="button"], button')).filter(isVisible);
    for (const btn of buttons) {
      const label = (btn.getAttribute('aria-label') || btn.innerText || '').trim().toLowerCase();
      if (POST_BUTTON_TEXTS.has(label) && isButtonDisabled(btn)) {
        return `${prefix} ("${label}") stayed disabled (check text/media or whether this group allows posting).`;
      }
    }
    const labels = [...new Set(
      buttons
        .map((b) => (b.getAttribute('aria-label') || b.innerText || '').replace(/\s+/g, ' ').trim())
        .filter((t) => t && t.length <= 28)
    )].slice(0, 8);
    if (scope !== document && labels.length) {
      return `${prefix} not found. Buttons visible: ${labels.join(', ')}.`;
    }
    return `${prefix} not found or stayed disabled.`;
  }

  function findDialogFileInput(scope) {
    const inputs = scope.querySelectorAll('input[type="file"]');
    let fallback = null;
    for (const input of inputs) {
      const accept = (input.getAttribute('accept') || '').toLowerCase();
      if (accept.includes('image')) return input;
      if (!fallback) fallback = input;
    }
    return fallback;
  }

  function findPhotoTrigger(scope) {
    const phrases = ['photo/video', 'photo', 'add photos', 'add photo'];
    const btns = scope.querySelectorAll('div[role="button"], button');
    for (const btn of btns) {
      if (!isVisible(btn)) continue;
      const label = (btn.getAttribute('aria-label') || btn.innerText || '').trim().toLowerCase();
      if (phrases.some((p) => label.includes(p))) return btn;
    }
    return null;
  }

  function waitForDialogFileInput(scope, timeoutMs = 4000) {
    const existing = findDialogFileInput(scope);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      let done = false;
      const finish = (el) => {
        if (done) return;
        done = true;
        observer.disconnect();
        clearTimeout(timer);
        resolve(el);
      };
      const observer = new MutationObserver(() => {
        const hit = findDialogFileInput(scope);
        if (hit) finish(hit);
      });
      observer.observe(scope, { childList: true, subtree: true });
      const timer = setTimeout(() => finish(null), timeoutMs);
    });
  }

  function dialogHasImagePreview(scope) {
    return Boolean(
      scope.querySelector(
        'img[src^="blob:"], video, [aria-label*="Remove photo" i], [aria-label*="Remove video" i], [aria-label*="Edit photo" i]'
      )
    );
  }

  async function applyImageSpintax(file, opts) {
    // Only transform static raster images; skip videos and animated GIFs.
    const mime = String(file?.type || '').toLowerCase();
    if (!mime.startsWith('image/') || mime === 'image/gif' || mime === 'image/svg+xml') return file;
    if (typeof createImageBitmap !== 'function') return file;

    let bitmap = null;
    try {
      bitmap = await createImageBitmap(file);
      const srcW = bitmap.width;
      const srcH = bitmap.height;
      if (srcW < 32 || srcH < 32) return file;

      // Light crop (1% to 3% on each edge, keeps subject intact).
      const cropFrac = 0.01 + Math.random() * 0.02;
      const sx = Math.round(srcW * cropFrac * Math.random());
      const sy = Math.round(srcH * cropFrac * Math.random());
      const maxCropX = Math.max(2, Math.round(srcW * cropFrac * 2));
      const maxCropY = Math.max(2, Math.round(srcH * cropFrac * 2));
      const sw = Math.max(32, srcW - maxCropX);
      const sh = Math.max(32, srcH - maxCropY);

      const canvas = typeof OffscreenCanvas === 'function'
        ? new OffscreenCanvas(sw, sh)
        : Object.assign(document.createElement('canvas'), { width: sw, height: sh });
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return file;

      // Subtle brightness/contrast jitter (0.96..1.04).
      const bright = (0.96 + Math.random() * 0.08).toFixed(3);
      const contrast = (0.96 + Math.random() * 0.08).toFixed(3);
      if ('filter' in ctx) {
        ctx.filter = `brightness(${bright}) contrast(${contrast})`;
      }

      if (opts?.mirror && Math.random() < 0.5) {
        ctx.translate(sw, 0);
        ctx.scale(-1, 1);
      }

      ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
      if ('filter' in ctx) ctx.filter = 'none';

      // Minimal imperceptible noise (+-2 on ~1% of pixels).
      const imgData = ctx.getImageData(0, 0, sw, sh);
      const d = imgData.data;
      const step = Math.max(4, Math.floor(d.length / 4000)) * 4;
      for (let i = 0; i < d.length; i += step) {
        const delta = Math.random() < 0.5 ? -2 : 2;
        d[i] = Math.max(0, Math.min(255, d[i] + delta));
        d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + delta));
        d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + delta));
      }
      ctx.putImageData(imgData, 0, 0);

      // Re-encode to fresh JPEG/PNG (strips original EXIF metadata).
      const outMime = mime === 'image/png' ? 'image/png' : 'image/jpeg';
      const quality = outMime === 'image/jpeg' ? 0.88 + Math.random() * 0.08 : undefined;
      const blob = typeof canvas.convertToBlob === 'function'
        ? await canvas.convertToBlob({ type: outMime, quality })
        : await new Promise((res) => canvas.toBlob(res, outMime, quality));
      if (!blob) return file;

      const ext = outMime === 'image/png' ? 'png' : 'jpg';
      const freshName = `photo_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${ext}`;
      return new File([blob], freshName, { type: outMime });
    } catch (err) {
      console.warn('[FB Poster] Image Spintax skipped:', err);
      return file;
    } finally {
      if (bitmap && typeof bitmap.close === 'function') bitmap.close();
    }
  }

  async function waitForLinkPreview(scope, timeoutMs = 5000) {
    if (!scope) return false;
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const hasPreview = Boolean(
        scope.querySelector(
          '[aria-label*="Remove link preview" i], [aria-label*="Hapus pratinjau" i], a[role="link"] img, [data-testid*="link_preview" i]'
        )
      );
      if (hasPreview) {
        console.log('[FB Poster] Link preview detected.');
        return true;
      }
      if (cancelRequested) return false;
      await sleep(350);
    }
    return false;
  }

  async function applyBackgroundStyle(composerEl, bgStyleId) {
    if (!bgStyleId || bgStyleId === 'none') return false;
    const preset = (FBP.BG_STYLES || []).find((s) => s.id === bgStyleId);
    if (!preset || !preset.match?.length) return false;

    const scope = composerEl?.closest('div[role="dialog"]') || document;
    // Open the Aa background options bar if hidden.
    const showBtns = scope.querySelectorAll('div[role="button"], button');
    for (const btn of showBtns) {
      if (!isVisible(btn)) continue;
      const lbl = (btn.getAttribute('aria-label') || '').toLowerCase();
      if (lbl.includes('background') || lbl.includes('latar belakang')) {
        btn.click();
        await sleep(350);
        break;
      }
    }

    // Find a swatch matching the preset's keywords.
    const swatches = scope.querySelectorAll('div[role="button"], button');
    for (const sw of swatches) {
      if (!isVisible(sw)) continue;
      const lbl = (sw.getAttribute('aria-label') || '').toLowerCase();
      if (preset.match.some((kw) => lbl.includes(kw))) {
        console.log('[FB Poster] Applying background style:', preset.label);
        sw.click();
        await sleep(300);
        return true;
      }
    }
    console.log('[FB Poster] Background style swatch not matched:', preset.label);
    return false;
  }

  async function attachImagesToComposer(composerEl, images, mediaOpts) {
    if (!images || !images.length) return { ok: true, count: 0, hasVideo: false };
    let files = images.map((item) => FBP.dataUrlToFile(item)).filter(Boolean);
    if (!files.length) return { ok: false, reason: 'Could not decode media data.' };

    const hasVideo = files.some((f) => String(f.type || '').startsWith('video/'));

    // Apply per-group Image Spintax transform to static images when enabled.
    if (mediaOpts?.imageSpintax) {
      const transformed = [];
      for (const f of files) {
        transformed.push(await applyImageSpintax(f, { mirror: Boolean(mediaOpts.imageSpintaxMirror) }));
      }
      files = transformed;
    }

    const scope = composerEl?.closest('div[role="dialog"]') || document;
    let fileInput = findDialogFileInput(scope);
    if (!fileInput) {
      const trigger = findPhotoTrigger(scope);
      if (trigger) {
        trigger.click();
        fileInput = await waitForDialogFileInput(scope, 4000);
      }
    }
    if (!fileInput) {
      fileInput = findDialogFileInput(document);
    }

    const dt = new DataTransfer();
    for (const file of files) dt.items.add(file);

    if (fileInput) {
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(hasVideo ? 2500 : 1500);
      if (dialogHasImagePreview(scope)) return { ok: true, count: files.length, hasVideo };
      // Give Facebook a little more time to render the preview before trying drop fallback.
      await sleep(hasVideo ? 2000 : 1200);
      if (dialogHasImagePreview(scope)) return { ok: true, count: files.length, hasVideo };
    }

    // Fallback: synthetic drop onto the composer dialog.
    try {
      const dropTarget = composerEl || scope;
      dropTarget.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dropTarget.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dropTarget.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      await sleep(hasVideo ? 2500 : 2000);
      if (dialogHasImagePreview(scope)) return { ok: true, count: files.length, hasVideo };
    } catch {}

    return fileInput
      ? { ok: true, count: files.length, hasVideo } // File input accepted files even if preview selector differs.
      : { ok: false, reason: 'Could not find Facebook media upload input.' };
  }

  async function waitForEnabledPostButton(composerEl, timeoutMs = 20000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const btn = findEnabledPostButton(composerEl);
      if (btn) return btn;
      if (cancelRequested) return null;
      await sleep(400);
    }
    return null;
  }

  function snapshotArticleNodes() {
    return new Set(
      document.querySelectorAll('div[role="feed"] > div, [aria-posinset], div[role="article"]')
    );
  }

  function snapshotDialogs() {
    return new Set(document.querySelectorAll('div[role="dialog"]'));
  }

  function waitForDialogClose(dialogEl, timeoutMs = 15000) {
    if (!dialogEl || !dialogEl.isConnected) return Promise.resolve(true);
    const start = Date.now();
    return new Promise((resolve) => {
      const tick = () => {
        if (!dialogEl.isConnected || !isVisible(dialogEl)) {
          resolve(true);
          return;
        }
        if (Date.now() - start >= timeoutMs) {
          resolve(false);
          return;
        }
        setTimeout(tick, 300);
      };
      tick();
    });
  }

  function detectPendingApproval() {
    const notices = document.querySelectorAll('[role="alert"], [role="status"], div[role="dialog"]');
    const phrases = [
      'pending approval',
      'awaiting approval',
      'admin approval',
      'submitted to admins',
      'waiting for admin',
      'menunggu persetujuan',
      'persetujuan admin',
    ];
    for (const el of notices) {
      if (!isVisible(el)) continue;
      const txt = (el.innerText || '').toLowerCase();
      if (phrases.some((p) => txt.includes(p))) return true;
    }
    return false;
  }

  function getPostCardCandidates() {
    // Facebook groups frequently omit role="article" on feed posts and use
    // div[role="feed"] > div or [aria-posinset] instead.
    const nodes = Array.from(
      document.querySelectorAll('div[role="feed"] > div, [aria-posinset], div[role="article"]')
    ).filter((el) => {
      if (!isVisible(el)) return false;
      const txt = (el.innerText || '').trim();
      return txt.length > 0;
    });
    // Prefer containers that look like actual posts (have a Comment or Like action or timestamp).
    const actionRe = /\b(comment|komentar|like|suka|share|bagikan|just now|baru saja)\b/i;
    const postLike = nodes.filter((el) => actionRe.test(el.innerText || '') || el.querySelector('a[href*="/posts/"], a[href*="/permalink/"]'));
    return postLike.length ? postLike : nodes;
  }

  function findViewPostToastLink() {
    const links = document.querySelectorAll('[role="alert"] a, [role="status"] a, a[href*="/posts/"], a[href*="/permalink/"]');
    for (const a of links) {
      if (!isVisible(a)) continue;
      const label = (a.innerText || a.getAttribute('aria-label') || '').trim().toLowerCase();
      if (label === 'view post' || label === 'lihat postingan' || label === 'lihat post') {
        return a;
      }
    }
    return null;
  }

  function findNewlyPostedArticle(beforeNodes, postedText) {
    const snippet = String(postedText || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 32)
      .toLowerCase();
    const candidates = getPostCardCandidates();
    const justNowRe = /\b(just now|1m|0m|baru saja|1 mnt|beberapa detik)\b/i;

    // 1. Newly inserted card matching our posted text snippet (and newest timestamp if multiple).
    if (snippet.length >= 2) {
      const freshMatches = candidates.filter((el) => {
        if (beforeNodes.has(el)) return false;
        const body = (el.innerText || '').replace(/\s+/g, ' ').toLowerCase();
        return body.includes(snippet);
      });
      const freshTimed = freshMatches.find((el) => justNowRe.test(el.innerText || ''));
      if (freshTimed) return freshTimed;
      if (freshMatches.length) return freshMatches[0];
    }

    // 2. Newly inserted card showing "Just now" / "Baru saja" (also handles photo-only posts).
    const freshNow = candidates.find((el) => !beforeNodes.has(el) && justNowRe.test(el.innerText || ''));
    if (freshNow) return freshNow;

    // 3. First brand-new card in the feed (photo-only post without localized timestamp match).
    const firstNew = candidates.find((el) => !beforeNodes.has(el));
    if (firstNew) return firstNew;

    // 4. In-place updated card matching snippet + "Just now" / "Baru saja".
    if (snippet.length >= 2) {
      const timedMatch = candidates.find((el) => {
        const body = (el.innerText || '').replace(/\s+/g, ' ').toLowerCase();
        return body.includes(snippet) && justNowRe.test(body);
      });
      if (timedMatch) return timedMatch;
    }

    return null;
  }

  function findCommentBoxIn(scope) {
    const selectors = [
      'div[role="textbox"][contenteditable="true"][aria-label*="comment" i]',
      'div[role="textbox"][contenteditable="true"][aria-label*="komentar" i]',
      'div[role="textbox"][contenteditable="true"][aria-label*="Write a comment" i]',
      'div[role="textbox"][contenteditable="true"][aria-label*="Tulis komentar" i]',
      'div[role="textbox"][contenteditable="true"][aria-label*="Reply" i]',
      'div[role="textbox"][contenteditable="true"][aria-label*="Balas" i]',
      'div[role="textbox"][contenteditable="true"]',
    ];
    return queryFirstVisible(selectors, scope);
  }

  function findCommentOpenButton(scope) {
    const buttons = scope.querySelectorAll('div[role="button"], button');
    for (const btn of buttons) {
      if (!isVisible(btn)) continue;
      const label = (btn.getAttribute('aria-label') || btn.innerText || '').trim().toLowerCase();
      if (
        label === 'comment' ||
        label === 'komentar' ||
        label.includes('leave a comment') ||
        label.includes('write a comment') ||
        label.includes('tulis komentar') ||
        label.includes('beri komentar')
      ) {
        return btn;
      }
    }
    return null;
  }

  function findCommentSubmitButton(commentBox) {
    const form =
      commentBox.closest('form') ||
      commentBox.closest('div[role="dialog"]') ||
      commentBox.closest('div[role="article"]') ||
      commentBox.closest('div[role="feed"] > div') ||
      document;
    const direct = form.querySelector('#focused-state-composer-submit [role="button"], #focused-state-composer-submit button');
    if (direct && isVisible(direct) && direct.getAttribute('aria-disabled') !== 'true') return direct;

    const buttons = form.querySelectorAll('div[role="button"], button');
    for (const btn of buttons) {
      if (!isVisible(btn) || btn.getAttribute('aria-disabled') === 'true') continue;
      const label = (btn.getAttribute('aria-label') || btn.title || '').trim().toLowerCase();
      if (
        label === 'comment' ||
        label === 'send' ||
        label === 'post comment' ||
        label === 'kirim' ||
        label === 'komentari' ||
        label === 'press enter to post'
      ) {
        return btn;
      }
    }
    return null;
  }

  function findCommentBoxAnywhere(targetCard, beforeDialogs) {
    // 1. Check the target post card itself.
    const inCard = targetCard ? findCommentBoxIn(targetCard) : null;
    if (inCard) return { box: inCard, scope: targetCard };

    // 2. Check the target card's feed wrapper.
    const wrapper = targetCard?.closest('div[role="feed"] > div') || targetCard?.parentElement;
    if (wrapper) {
      const inWrap = findCommentBoxIn(wrapper);
      if (inWrap) return { box: inWrap, scope: wrapper };
    }

    // 3. Check any newly opened modal dialog (Facebook groups often open post+comments in a dialog).
    const dialogs = document.querySelectorAll('div[role="dialog"]');
    for (const dlg of dialogs) {
      if (!isVisible(dlg)) continue;
      if (beforeDialogs && beforeDialogs.has(dlg)) continue;
      const inDlg = findCommentBoxIn(dlg);
      if (inDlg) return { box: inDlg, scope: dlg };
    }

    return null;
  }

  function extractPostPermalink(scope) {
    const pageLink = FBP.normalizePostPermalink(location.href, location.origin);
    if (pageLink) return pageLink;
    if (!scope || !scope.querySelectorAll) return null;
    const links = scope.querySelectorAll(
      'a[href*="/posts/"], a[href*="/permalink/"], a[href*="multi_permalinks="], a[href*="story_fbid="]'
    );
    for (const a of links) {
      const norm = FBP.normalizePostPermalink(a.href, location.origin);
      if (norm) return norm;
    }
    return null;
  }

  function findCommentPhotoInput(commentBox) {
    const scope =
      commentBox.closest('form') ||
      commentBox.closest('div[role="article"]') ||
      commentBox.closest('div[role="dialog"]') ||
      commentBox.parentElement?.parentElement ||
      document;
    const inputs = scope.querySelectorAll('input[type="file"]');
    for (const input of inputs) {
      const accept = (input.getAttribute('accept') || '').toLowerCase();
      if (!accept || accept.includes('image')) return input;
    }
    return null;
  }

  function findCommentPhotoButton(commentBox) {
    const scope =
      commentBox.closest('form') ||
      commentBox.closest('div[role="article"]') ||
      commentBox.closest('div[role="dialog"]') ||
      commentBox.parentElement?.parentElement;
    if (!scope) return null;
    const btns = scope.querySelectorAll('div[role="button"], button');
    for (const btn of btns) {
      if (!isVisible(btn)) continue;
      const label = (btn.getAttribute('aria-label') || btn.title || '').trim().toLowerCase();
      if (
        label.includes('attach a photo') ||
        label.includes('insert a photo') ||
        label.includes('photo or video') ||
        label.includes('lampirkan foto') ||
        label.includes('foto atau video')
      ) {
        return btn;
      }
    }
    return null;
  }

  async function attachImageToCommentBox(commentBox, image) {
    if (!image || !image.dataUrl) return { ok: true };
    const file = FBP.dataUrlToFile(image);
    if (!file) return { ok: false, reason: 'comment-image-decode-failed' };

    let input = findCommentPhotoInput(commentBox);
    if (!input) {
      const btn = findCommentPhotoButton(commentBox);
      if (btn) {
        btn.click();
        await sleep(500);
        input = findCommentPhotoInput(commentBox);
      }
    }

    const dt = new DataTransfer();
    dt.items.add(file);

    if (input) {
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(1600);
      return { ok: true };
    }

    // Fallback: paste image directly into comment textbox.
    try {
      commentBox.focus();
      commentBox.dispatchEvent(new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      }));
      await sleep(1600);
      return { ok: true };
    } catch {
      return { ok: false, reason: 'comment-photo-input-not-found' };
    }
  }

  async function submitSingleComment(commentBox, verifyScope, commentText, commentImage) {
    commentBox.scrollIntoView({ behavior: 'instant', block: 'center' });
    await sleep(250);

    if (commentText) {
      const inserted = await insertIntoLexicalComposer(commentBox, commentText);
      if (!inserted) return 'comment-insert-failed';
    }

    if (commentImage) {
      const imgRes = await attachImageToCommentBox(commentBox, commentImage);
      if (!imgRes.ok) return imgRes.reason;
    }

    await sleep(450);

    // Wait for enabled submit button (especially important while uploading a comment photo).
    const maxWait = commentImage ? 15000 : 1200;
    const waitStart = Date.now();
    let submitBtn = null;
    while (Date.now() - waitStart < maxWait) {
      submitBtn = findCommentSubmitButton(commentBox);
      if (submitBtn) break;
      if (cancelRequested) return 'cancelled';
      await sleep(350);
    }

    if (submitBtn) {
      console.log('[FB Poster] Clicking comment submit button');
      submitBtn.click();
    } else {
      console.log('[FB Poster] Dispatching Enter key to submit comment');
      const evInit = {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
      };
      commentBox.dispatchEvent(new KeyboardEvent('keydown', evInit));
      commentBox.dispatchEvent(new KeyboardEvent('keypress', evInit));
      commentBox.dispatchEvent(new KeyboardEvent('keyup', evInit));
    }

    // Verify comment cleared from the box or appeared in the post/dialog.
    const verifyStart = Date.now();
    const commentSnippet = String(commentText || '').replace(/\s+/g, ' ').trim().slice(0, 24).toLowerCase();
    while (Date.now() - verifyStart < 6000) {
      if (!commentBox.isConnected || !composerHasText(commentBox)) return 'ok';
      if (
        commentSnippet.length >= 2 &&
        (verifyScope.innerText || '').replace(/\s+/g, ' ').toLowerCase().includes(commentSnippet)
      ) {
        return 'ok';
      }
      await sleep(350);
    }

    return 'comment-submit-unconfirmed';
  }

  async function locateNewPostCard(beforeNodes, beforeDialogs, postedText) {
    let targetCard = null;
    const start = Date.now();
    while (Date.now() - start < 12000) {
      if (cancelRequested) return { status: 'cancelled' };
      if (detectPendingApproval()) {
        console.log('[FB Poster] Detected pending admin approval; skipping comment.');
        return { status: 'pending-approval' };
      }
      targetCard = findNewlyPostedArticle(beforeNodes, postedText);
      if (targetCard) {
        console.log('[FB Poster] Found newly posted card:', targetCard);
        return { status: 'ok', card: targetCard, permalink: extractPostPermalink(targetCard) };
      }
      const viewLink = findViewPostToastLink();
      if (viewLink) {
        console.log('[FB Poster] Clicking View post toast link');
        const href = FBP.normalizePostPermalink(viewLink.href, location.origin);
        viewLink.click();
        await sleep(1500);
        const foundInDialog = findCommentBoxAnywhere(null, beforeDialogs);
        if (foundInDialog) {
          return {
            status: 'ok',
            card: foundInDialog.scope,
            permalink: href || extractPostPermalink(foundInDialog.scope),
          };
        }
      }
      await sleep(500);
    }
    return { status: 'new-post-not-found' };
  }

  async function openCommentBoxInCard(targetCard, beforeDialogs) {
    let hit = findCommentBoxAnywhere(targetCard, beforeDialogs);
    if (!hit) {
      const openBtn = findCommentOpenButton(targetCard);
      if (openBtn) {
        console.log('[FB Poster] Clicking Comment button to open comment box');
        openBtn.click();
        const waitStart = Date.now();
        while (Date.now() - waitStart < 4500) {
          hit = findCommentBoxAnywhere(targetCard, beforeDialogs);
          if (hit) break;
          await sleep(350);
        }
      }
    }
    return hit;
  }

  async function postOnceToCurrentGroup(text, comments, images, runMeta) {
    if (/\/(login|checkpoint)\b/i.test(location.pathname)) {
      return { ok: false, reason: 'Facebook redirected to login or checkpoint. Log in / clear verification first.' };
    }
    const composer = await openComposer();
    if (!composer) {
      return { ok: false, reason: `Composer not found on ${location.pathname} (log in or verify group posting permission).` };
    }

    const dialogEl = composer.closest('div[role="dialog"]');
    const hasComments = Array.isArray(comments) && comments.length > 0;
    const beforeNodes = hasComments ? snapshotArticleNodes() : null;
    const beforeDialogs = hasComments ? snapshotDialogs() : null;
    const hasMedia = Boolean(images && images.length);
    let hasVideo = false;

    // Text background style only works on short text-only posts without media.
    if (!hasMedia && text && text.length <= 130 && runMeta?.bgStyle && runMeta.bgStyle !== 'none') {
      await applyBackgroundStyle(composer, runMeta.bgStyle);
    }

    if (text) {
      const inserted = await insertIntoLexicalComposer(composer, text);
      if (!inserted) return { ok: false, reason: 'Could not insert text into composer.' };
    }

    if (hasMedia) {
      const imgRes = await attachImagesToComposer(composer, images, {
        imageSpintax: runMeta?.imageSpintax,
        imageSpintaxMirror: runMeta?.imageSpintaxMirror,
      });
      if (!imgRes.ok) return { ok: false, reason: imgRes.reason };
      hasVideo = Boolean(imgRes.hasVideo);
    } else if (text && FBP.hasUrl(text) && dialogEl) {
      // Wait briefly for Facebook to attach a link preview card before publishing.
      await waitForLinkPreview(dialogEl, 5000);
    }

    await sleep(900);
    const postTimeout = hasVideo ? 45000 : (hasMedia ? 20000 : 8000);
    const postBtn = await waitForEnabledPostButton(composer, postTimeout);
    if (!postBtn) return { ok: false, reason: describePostButtonFailure(composer) };

    postBtn.click();

    // Wait for composer dialog to close before attempting comments or moving on.
    if (dialogEl) {
      await waitForDialogClose(dialogEl, hasVideo ? 25000 : 15000);
    } else {
      await sleep(hasVideo ? 6000 : (hasMedia ? 4000 : 3000));
    }

    let commentStatus = 'skipped';
    let commentsPostedCount = 0;
    let commentsQueuedCount = 0;

    if (hasComments) {
      await sleep(1000);
      const located = await locateNewPostCard(beforeNodes || new Set(), beforeDialogs || new Set(), text);
      if (located.status !== 'ok') {
        return { ok: true, commentStatus: located.status, commentsPostedCount: 0, commentsQueuedCount: 0 };
      }

      const immediate = [];
      const delayed = [];
      comments.forEach((c, idx) => {
        const entry = { ...c, slot: idx + 1 };
        if ((Number(c.delayMinutes) || 0) > 0) delayed.push(entry);
        else immediate.push(entry);
      });

      // Run immediate comments sequentially.
      for (const c of immediate) {
        const hit = await openCommentBoxInCard(located.card, beforeDialogs);
        if (!hit) {
          commentStatus = 'comment-box-not-found';
          break;
        }
        const resolvedText = c.text ? FBP.spintax(c.text) : '';
        const status = await submitSingleComment(hit.box, hit.scope, resolvedText, c.image);
        commentStatus = status;
        if (status === 'ok') {
          commentsPostedCount++;
          await sleep(1200);
        } else {
          break;
        }
      }

      // Queue delayed comments against this group's exact permalink.
      if (delayed.length) {
        const permalink = located.permalink || extractPostPermalink(located.card);
        if (permalink) {
          const postedAt = Date.now();
          const items = delayed.map((c) => ({
            runId: runMeta?.runId || '',
            postUrl: permalink,
            groupUrl: runMeta?.groupUrl || '',
            postAsName: runMeta?.postAsName || '',
            text: c.text ? FBP.spintax(c.text) : '',
            image: c.image || null,
            dueAt: postedAt + Number(c.delayMinutes) * 60 * 1000,
            delayMinutes: Number(c.delayMinutes),
            slot: c.slot,
          }));
          try {
            await chrome.runtime.sendMessage({ type: 'QUEUE_COMMENTS', items });
            commentsQueuedCount = items.length;
            if (commentStatus === 'skipped') commentStatus = 'queued';
          } catch {}
        } else if (commentStatus === 'skipped') {
          commentStatus = 'permalink-not-found';
        }
      }
    }

    return { ok: true, commentStatus, commentsPostedCount, commentsQueuedCount };
  }

  async function executeActiveComment() {
    if (runningLock) return;
    const item = await FBP.get(FBP.STORAGE.activeComment, null);
    if (!item || item.status !== 'running') return;

    runningLock = true;
    try {
      showToast(`Timed comment #${item.slot || 1}`, FBP.groupLabel(item.groupUrl), false);
      await sleep(1200);
      if (item.postAsName) {
        await switchActorIfNeeded(item.postAsName);
      }

      // Look for the comment box on the opened permalink page.
      let commentBox = findCommentBoxIn(document);
      if (!commentBox) {
        const openBtn = findCommentOpenButton(document);
        if (openBtn) {
          openBtn.click();
          await sleep(800);
          commentBox = findCommentBoxIn(document);
        }
      }

      if (!commentBox) {
        await addHistory({
          group: item.groupUrl || item.postUrl,
          status: 'ok',
          commentPosted: false,
          at: Date.now(),
          reason: `Timed comment #${item.slot || 1} failed: comment box not found`,
        });
        safeSend({ type: 'COMMENT_DONE', id: item.id, ok: false, note: 'Comment box not found' });
        showToast('Timed comment missed', 'Comment box not found', false);
        setTimeout(hideToast, 3500);
        return;
      }

      const verifyScope = commentBox.closest('div[role="dialog"]') || commentBox.closest('div[role="article"]') || document.body;
      const status = await submitSingleComment(commentBox, verifyScope, item.text || '', item.image || null);
      const ok = status === 'ok';
      await addHistory({
        group: item.groupUrl || item.postUrl,
        status: 'ok',
        commentPosted: ok,
        at: Date.now(),
        reason: ok
          ? `Timed comment #${item.slot || 1} posted`
          : `Timed comment #${item.slot || 1}: ${FBP.friendlyReason(status)}`,
      });
      safeSend({ type: 'COMMENT_DONE', id: item.id, ok, note: ok ? 'Comment posted' : FBP.friendlyReason(status) });
      showToast(ok ? 'Timed comment posted' : 'Timed comment failed', FBP.groupLabel(item.groupUrl), false);
      setTimeout(hideToast, 3500);
    } finally {
      runningLock = false;
    }
  }

  function pickMediaForGroup(pending) {
    const sets = Array.isArray(pending.imageSets) ? pending.imageSets.filter((s) => s?.items?.length) : [];
    if (sets.length) {
      let chosenIdx = 0;
      if (sets.length > 1) {
        const candidates = sets.map((_, i) => i).filter((i) => i !== pending.lastSetIndex);
        chosenIdx = candidates[Math.floor(Math.random() * candidates.length)];
      }
      return { setIndex: chosenIdx, items: sets[chosenIdx].items };
    }
    const imgs = Array.isArray(pending.images) ? pending.images : [];
    if (!imgs.length) return { setIndex: -1, items: [] };
    if (pending.imageMode === 'random' && imgs.length > 1) {
      return { setIndex: -1, items: [imgs[Math.floor(Math.random() * imgs.length)]] };
    }
    return { setIndex: -1, items: imgs };
  }

  /* ---------- version & spintax picking ---------- */
  function pickVersion(pending) {
    const versions = Array.isArray(pending.versions) && pending.versions.length
      ? pending.versions
      : [''];
    if (versions.length === 1) return { index: 0, text: FBP.spintax(versions[0]) };

    const candidates = versions.map((_, i) => i).filter((i) => i !== pending.lastVersionIndex);
    const chosen = candidates[Math.floor(Math.random() * candidates.length)];
    return { index: chosen, text: FBP.spintax(versions[chosen]) };
  }

  async function addHistory(entry) {
    const h = await FBP.get(FBP.STORAGE.history, []);
    h.push(entry);
    // Keep last 500 history records to stay well within storage limits.
    if (h.length > 500) h.splice(0, h.length - 500);
    await FBP.set(FBP.STORAGE.history, h);
  }

  async function updatePending(mutator) {
    const current = await FBP.get(FBP.STORAGE.pending, null);
    if (!current) return null;
    mutator(current);
    current.updatedAt = Date.now();
    await FBP.set(FBP.STORAGE.pending, current);
    return current;
  }

  /* ---------- Phase 4: actor switching, Buy & Sell detection/listing, Auto Share ---------- */
  function findBuySellTab() {
    const tabs = document.querySelectorAll('a[role="tab"], div[role="tab"], [role="tablist"] a, a[href*="buy_sell"]');
    for (const tab of tabs) {
      if (!isVisible(tab)) continue;
      const txt = (tab.getAttribute('aria-label') || tab.innerText || '').trim().toLowerCase();
      if (txt === 'buy and sell' || txt === 'buy & sell' || txt === 'jual beli' || txt.includes('buy and sell') || txt.includes('jual beli')) {
        return tab;
      }
      const href = (tab.getAttribute('href') || '').toLowerCase();
      if (href.includes('buy_sell')) return tab;
    }
    return null;
  }

  function detectBuySellGroup() {
    if (!FBP.isGroupPageUrl(location.href)) return 'standard';
    if (findBuySellTab()) {
      safeSend({ type: 'GROUP_TYPE_DETECTED', groupUrl: location.href, groupType: 'buy_sell' });
      return 'buy_sell';
    }
    const text = (document.body?.innerText || '').toLowerCase();
    const signals = [
      'sell something',
      'jual sesuatu',
      'what are you selling',
      'buy and sell',
      'jual beli',
      'create listing',
      'buat tawaran',
    ];
    const hasSellBtn = Boolean(
      document.querySelector('[aria-label*="Sell something" i], [aria-label*="Jual sesuatu" i], a[href*="/buy_and_sell"]')
    );
    const type = hasSellBtn || signals.filter((s) => text.includes(s)).length >= 2 ? 'buy_sell' : 'standard';
    safeSend({ type: 'GROUP_TYPE_DETECTED', groupUrl: location.href, groupType: type });
    return type;
  }

  async function switchActorIfNeeded(actorName) {
    const wanted = String(actorName || '').trim().toLowerCase();
    if (!wanted) return { ok: true, skipped: true };

    const triggers = document.querySelectorAll(
      '[aria-label*="Your profile" i], [aria-label*="Switch profile" i], [aria-label*="Post as" i], [aria-label*="Posting sebagai" i], [aria-label*="Switch actor" i]'
    );
    for (const trig of triggers) {
      if (!isVisible(trig)) continue;
      trig.click();
      await sleep(700);
      const options = document.querySelectorAll('div[role="menuitem"], div[role="menuitemradio"], div[role="option"], div[role="button"]');
      for (const opt of options) {
        if (!isVisible(opt)) continue;
        const txt = (opt.innerText || opt.getAttribute('aria-label') || '').trim().toLowerCase();
        if (txt === wanted || txt.includes(wanted)) {
          opt.click();
          await sleep(1000);
          return { ok: true, switched: true };
        }
      }
      // Close popover if target identity wasn't listed here.
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      await sleep(250);
    }
    return { ok: false, reason: `Identity "${actorName}" not available in this group/surface` };
  }

  function setNativeInputValue(inputEl, value) {
    if (!inputEl) return false;
    inputEl.focus();
    const proto = inputEl.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(inputEl, String(value));
    else inputEl.value = String(value);
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  function findLabeledInput(scope, keywords, excludeSet) {
    const fields = scope.querySelectorAll('input:not([type="file"]):not([type="checkbox"]):not([type="radio"]), textarea');
    for (const el of fields) {
      if (!isVisible(el)) continue;
      if (excludeSet && excludeSet.has(el)) continue;
      const aria = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').toLowerCase();
      const labelText = (el.closest('label')?.innerText || '').toLowerCase();
      let labelledBy = '';
      const lbId = el.getAttribute('aria-labelledby');
      if (lbId) {
        labelledBy = lbId.split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' ').toLowerCase();
      }
      const forLabel = el.id ? (document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.innerText || '').toLowerCase() : '';
      // Strictly check only this input's own label attributes (never ancestor containers shared with sibling inputs).
      const combined = `${aria} ${labelText} ${labelledBy} ${forLabel}`;
      if (keywords.some((kw) => combined.includes(kw))) return el;
    }
    return null;
  }

  async function selectListingCondition(scope, wantedCondition) {
    const target = String(wantedCondition || 'New').toLowerCase();
    const candidates = Array.from(
      scope.querySelectorAll('label, [role="combobox"], div[role="button"], button')
    ).filter(isVisible);
    let trigger = null;
    for (const el of candidates) {
      const txt = (el.getAttribute('aria-label') || el.innerText || '').trim().toLowerCase();
      if (txt === 'condition' || txt === 'kondisi' || txt.startsWith('condition\n') || txt.startsWith('kondisi\n')) {
        trigger = el;
        break;
      }
    }
    if (!trigger) return false;
    trigger.click();
    await sleep(600);

    const optPhrases = target.includes('like new')
      ? ['used - like new', 'like new', 'seperti baru']
      : target.includes('good')
        ? ['used - good', 'good', 'baik']
        : target.includes('fair')
          ? ['used - fair', 'fair', 'cukup']
          : ['new', 'baru'];

    const opts = Array.from(
      document.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], [role="listbox"] div[role="button"], [role="listbox"] span')
    ).filter(isVisible);
    for (const opt of opts) {
      const txt = (opt.innerText || opt.getAttribute('aria-label') || '').trim().toLowerCase();
      if (optPhrases.some((p) => txt === p || txt.startsWith(p))) {
        (opt.closest('[role="option"], [role="menuitem"], [role="menuitemradio"], div[role="button"]') || opt).click();
        await sleep(500);
        return true;
      }
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    return false;
  }

  function clickListingCategoryCard(scope, category) {
    const phrases = category === 'vehicle'
      ? ['vehicle for sale', 'vehicle', 'kendaraan']
      : category === 'home'
        ? ['property for sale or rent', 'property for sale', 'home for sale', 'properti', 'rumah']
        : ['item for sale', 'barang dijual'];

    // 1. Check explicit clickable elements inside the dialog first.
    const clickables = Array.from(scope.querySelectorAll('a, div[role="button"], button, [tabindex="0"]')).filter(isVisible);
    for (const el of clickables) {
      const txt = (el.getAttribute('aria-label') || el.innerText || '').trim().toLowerCase();
      if (phrases.some((p) => txt === p || txt.startsWith(p) || txt.includes(p))) {
        console.log('[FB Poster] Clicking listing category card:', txt.slice(0, 40));
        el.click();
        return true;
      }
    }

    // 2. Fallback: find the leaf span matching the exact heading and click its nearest wrapper.
    const spans = Array.from(scope.querySelectorAll('span, div')).filter(isVisible);
    for (const s of spans) {
      if (s.children.length > 0) continue;
      const txt = (s.textContent || '').trim().toLowerCase();
      if (phrases.some((p) => txt === p)) {
        const target = s.closest('a, div[role="button"], button, [tabindex="0"]') || s;
        console.log('[FB Poster] Clicking listing category leaf target:', txt);
        target.click();
        return true;
      }
    }
    return false;
  }

  function findButtonByText(scope, phrases) {
    const btns = scope.querySelectorAll('div[role="button"], button, a[role="button"], a[href*="/marketplace/create"], a[href*="buy_sell"]');
    for (const btn of btns) {
      if (!isVisible(btn) || btn.getAttribute('aria-disabled') === 'true') continue;
      const txt = (btn.getAttribute('aria-label') || btn.innerText || '').trim().toLowerCase();
      if (phrases.some((p) => txt === p || txt.includes(p))) return btn;
    }
    return null;
  }

  async function fillListingLocation(locEl, wantedLocation) {
    if (!locEl || !wantedLocation) return { ok: true };
    const query = String(wantedLocation).trim();
    if (!query) return { ok: true };

    locEl.scrollIntoView({ block: 'center', behavior: 'instant' });
    locEl.focus();
    locEl.click();
    await sleep(250);
    setNativeInputValue(locEl, query);
    // Trigger keyup/keydown so Facebook's React typeahead starts fetching location suggestions.
    locEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', code: 'End', bubbles: true }));
    locEl.dispatchEvent(new KeyboardEvent('keyup', { key: 'End', code: 'End', bubbles: true }));

    const firstToken = query.toLowerCase().split(/[,\s]+/)[0] || '';
    const conditionLabels = new Set(['new', 'baru', 'used - like new', 'used - good', 'used - fair']);
    let picked = false;
    const waitStart = Date.now();
    while (Date.now() - waitStart < 4000) {
      await sleep(300);
      const options = Array.from(
        document.querySelectorAll('[role="listbox"] [role="option"], ul[role="listbox"] li, [role="option"]')
      ).filter((el) => {
        if (!isVisible(el)) return false;
        const txt = (el.innerText || el.getAttribute('aria-label') || '').trim().toLowerCase();
        return txt.length > 0 && !conditionLabels.has(txt);
      });
      if (options.length) {
        const best = (firstToken && options.find((el) => (el.innerText || '').toLowerCase().includes(firstToken))) || options[0];
        console.log('[FB Poster] Picking location suggestion:', (best.innerText || '').slice(0, 60));
        best.click();
        await sleep(500);
        picked = true;
        break;
      }
    }

    if (!picked) {
      // Fallback: keyboard select in case suggestions rendered without role="option".
      locEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true }));
      await sleep(200);
      locEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      await sleep(500);
    }

    const parentTxt = (locEl.closest('label')?.parentElement?.innerText || '').toLowerCase();
    const invalid = locEl.getAttribute('aria-invalid') === 'true'
      || parentTxt.includes('please enter a valid location')
      || parentTxt.includes('masukkan lokasi yang valid');
    if (invalid && !picked) {
      return {
        ok: false,
        reason: `Location "${query}" did not match a Facebook suggestion. Enter an exact city name or leave Location blank.`,
      };
    }
    return { ok: true };
  }

  function findMeetupCheckboxRow(cb, scope) {
    const label = cb.closest('label');
    if (label && scope.contains(label)) return label;
    let node = cb;
    for (let depth = 0; depth < 4 && node && node !== scope; depth++) {
      const parent = node.parentElement;
      if (!parent || !scope.contains(parent)) break;
      const cbCount = parent.querySelectorAll('input[type="checkbox"], [role="checkbox"]').length;
      if (cbCount !== 1) break;
      node = parent;
    }
    return node;
  }

  function hasMeetupPreferenceControls(scope) {
    const all = scope.querySelectorAll('input[type="checkbox"], [role="checkbox"]');
    const phrases = ['public meetup', 'door pick-up', 'door pickup', 'door drop-off', 'door dropoff', 'pertemuan di tempat umum', 'ambil di pintu', 'antar ke pintu'];
    for (const cb of all) {
      const row = findMeetupCheckboxRow(cb, scope);
      const txt = `${cb.getAttribute('aria-label') || ''} ${row?.innerText || ''}`.toLowerCase();
      if (phrases.some((p) => txt.includes(p))) return true;
    }
    return false;
  }

  async function selectMeetupPreferences(scope, wantedPrefs) {
    const prefs = Array.isArray(wantedPrefs) && wantedPrefs.length ? wantedPrefs : ['public'];
    const phraseMap = {
      public: ['public meetup', 'pertemuan di tempat umum', 'pertemuan publik'],
      pickup: ['door pick-up', 'door pickup', 'ambil di pintu', 'jemput di rumah'],
      dropoff: ['door drop-off', 'door dropoff', 'antar ke pintu', 'antar ke rumah'],
    };

    const all = Array.from(scope.querySelectorAll('input[type="checkbox"], [role="checkbox"]'));
    let tickedCount = 0;
    for (const key of prefs) {
      const phrases = phraseMap[key];
      if (!phrases) continue;
      for (const cb of all) {
        const row = findMeetupCheckboxRow(cb, scope);
        if (!isVisible(cb) && !isVisible(row)) continue;
        const txt = `${cb.getAttribute('aria-label') || ''} ${row?.innerText || ''}`.toLowerCase();
        if (!phrases.some((p) => txt.includes(p))) continue;

        const isChecked = cb.checked === true || cb.getAttribute('aria-checked') === 'true';
        if (!isChecked) {
          (isVisible(cb) ? cb : row).scrollIntoView({ block: 'center', behavior: 'instant' });
          await sleep(150);
          (isVisible(cb) ? cb : row).click();
          await sleep(250);
          const nowChecked = cb.checked === true || cb.getAttribute('aria-checked') === 'true';
          if (!nowChecked && row && row !== cb) {
            row.click();
            await sleep(250);
          }
        }
        tickedCount++;
        break;
      }
    }
    return tickedCount;
  }

  async function postBuySellListing(listing, images, mediaOpts) {
    if (!images || !images.length) {
      return { ok: false, reason: 'Buy & Sell requires at least one photo. Attach a photo or Image Set and try again.' };
    }

    const sellPhrases = [
      'sell something',
      'jual sesuatu',
      'what are you selling',
      'apa yang anda jual',
      'create listing',
      'create new listing',
      'buat tawaran',
      'jual barang',
    ];

    let sellBtn = findButtonByText(document, sellPhrases);

    // Facebook lands on the Discussion tab, where only "Write something..." shows.
    // Click the group's "Buy and sell" tab first so the "Sell something" button mounts.
    if (!sellBtn) {
      const tab = findBuySellTab();
      if (tab) {
        console.log('[FB Poster] Switching to Buy and sell tab:', tab.innerText || tab.href);
        tab.click();
        const waitStart = Date.now();
        while (Date.now() - waitStart < 6000) {
          await sleep(400);
          sellBtn = findButtonByText(document, sellPhrases);
          if (sellBtn) break;
        }
      } else {
        return { ok: false, reason: 'No Buy and sell tab or Sell something button found in this group.' };
      }
    }

    if (!sellBtn) {
      return { ok: false, reason: 'Opened Buy and sell tab, but Sell something / Create listing button was not found.' };
    }

    console.log('[FB Poster] Clicking Sell trigger:', sellBtn.innerText || sellBtn.getAttribute('aria-label'));
    sellBtn.click();

    // Wait for "Create new listing" dialog (either category chooser OR form fields).
    let dialog = null;
    let catClicked = false;
    const dlgStart = Date.now();
    while (Date.now() - dlgStart < 5000) {
      await sleep(350);
      const activeDialogs = Array.from(document.querySelectorAll('div[role="dialog"]')).filter(isVisible);
      dialog = activeDialogs[activeDialogs.length - 1] || null;
      if (dialog) {
        if (findLabeledInput(dialog, ['title', 'judul'])) break;
        if (clickListingCategoryCard(dialog, listing.category || 'item')) {
          catClicked = true;
          break;
        }
      }
    }

    if (catClicked) {
      await sleep(900);
    }

    // Wait up to 8s for Title / Price inputs to mount (re-query active dialog each tick).
    let formScope = document;
    let titleEl = null;
    let priceEl = null;
    const usedFields = new Set();
    const formStart = Date.now();
    while (Date.now() - formStart < 8000) {
      const activeDialogs = Array.from(document.querySelectorAll('div[role="dialog"]')).filter(isVisible);
      formScope = activeDialogs[activeDialogs.length - 1] || document;
      usedFields.clear();
      titleEl = findLabeledInput(formScope, ['title', 'judul'], usedFields);
      if (titleEl) usedFields.add(titleEl);
      priceEl = findLabeledInput(formScope, ['price', 'harga'], usedFields);
      if (titleEl && priceEl) break;
      await sleep(400);
    }

    if (!titleEl || !priceEl) {
      return { ok: false, reason: 'Buy & Sell form fields (Title/Price) not found.' };
    }
    usedFields.add(titleEl);
    usedFields.add(priceEl);

    // Upload photos first (required by Facebook Buy & Sell listings).
    const imgRes = await attachImagesToComposer(formScope, images, mediaOpts);
    if (!imgRes.ok) return { ok: false, reason: imgRes.reason };

    setNativeInputValue(titleEl, FBP.spintax(listing.title));
    await sleep(250);
    setNativeInputValue(priceEl, listing.price);
    await sleep(250);

    // Select required Condition dropdown (keeps "Next" disabled if left blank).
    await selectListingCondition(formScope, listing.condition || 'New');

    // Expand "More details" if Description, Location, or Meetup preferences are collapsed.
    let descEl = findLabeledInput(formScope, ['description', 'deskripsi'], usedFields);
    let locEl = findLabeledInput(formScope, ['location', 'lokasi'], usedFields);
    const needsMeetup = !hasMeetupPreferenceControls(formScope);
    if ((listing.description && !descEl) || (listing.location && !locEl) || needsMeetup) {
      const moreBtn = findButtonByText(formScope, ['more details', 'detail selengkapnya', 'detail lainnya']);
      if (moreBtn) {
        moreBtn.scrollIntoView({ block: 'center', behavior: 'instant' });
        moreBtn.click();
        await sleep(800);
        descEl = findLabeledInput(formScope, ['description', 'deskripsi'], usedFields);
        locEl = findLabeledInput(formScope, ['location', 'lokasi'], usedFields);
      }
    }

    if (descEl && listing.description) {
      descEl.scrollIntoView({ block: 'center', behavior: 'instant' });
      setNativeInputValue(descEl, FBP.spintax(listing.description));
      usedFields.add(descEl);
      await sleep(200);
    }
    if (locEl && listing.location) {
      const locRes = await fillListingLocation(locEl, listing.location);
      if (!locRes.ok) return locRes;
      usedFields.add(locEl);
    }

    // Tick at least one Meetup preference checkbox (default: Public meetup).
    await selectMeetupPreferences(formScope, listing.meetupPrefs);

    // Handle multi-step listing wizard ("Next" -> "Publish"/"Post"), waiting for buttons to enable.
    for (let step = 0; step < 3; step++) {
      let clicked = false;
      const stepStart = Date.now();
      while (Date.now() - stepStart < 10000) {
        const activeDialogs = Array.from(document.querySelectorAll('div[role="dialog"]')).filter(isVisible);
        const curScope = activeDialogs[activeDialogs.length - 1] || formScope;
        const publishBtn = findButtonByText(curScope, ['publish', 'terbitkan', 'post listing', 'post']);
        if (publishBtn && publishBtn.getAttribute('aria-disabled') !== 'true' && !publishBtn.disabled) {
          const pubText = (publishBtn.innerText || '').trim().toLowerCase();
          if (pubText !== 'next' && pubText !== 'selanjutnya') {
            publishBtn.click();
            await sleep(3000);
            const pending = detectPendingApproval();
            return { ok: true, commentStatus: pending ? 'pending-approval' : 'skipped', commentsPostedCount: 0, commentsQueuedCount: 0 };
          }
        }
        const nextBtn = findButtonByText(curScope, ['next', 'selanjutnya', 'berikutnya']);
        if (nextBtn && nextBtn.getAttribute('aria-disabled') !== 'true' && !nextBtn.disabled) {
          nextBtn.click();
          clicked = true;
          await sleep(1000);
          break;
        }
        await sleep(400);
      }
      if (!clicked) break;
    }

    return { ok: false, reason: 'Next/Publish button stayed disabled (check Condition or attach at least 1 photo).' };
  }

  function extractSourcePostText() {
    const candidates = document.querySelectorAll('[data-ad-preview="message"], [data-ad-comet-preview="message"], div[role="article"] div[dir="auto"]');
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      const txt = (el.innerText || '').trim();
      if (txt.length >= 5) return txt;
    }
    return '';
  }

  async function shareOriginalPostToGroup(targetGroupUrl, caption) {
    await sleep(1200);
    const shareBtn = findButtonByText(document, ['share', 'bagikan']);
    if (!shareBtn) return { ok: false, reason: 'Share button not found on source post.' };
    shareBtn.click();
    await sleep(900);

    const toGroupBtn = findButtonByText(document, [
      'share to a group',
      'share in a group',
      'bagikan ke grup',
      'kirim ke grup',
    ]);
    if (!toGroupBtn) return { ok: false, reason: 'Share to a group option not found.' };
    toGroupBtn.click();
    await sleep(1000);

    const openDialogs = Array.from(document.querySelectorAll('div[role="dialog"]')).filter(isVisible);
    const dialog = openDialogs[openDialogs.length - 1] || document;
    const rawLabel = FBP.groupLabel(targetGroupUrl);
    const isNumericId = /^\d+$/.test(rawLabel);

    // Check if we have a human-readable cached group name in fbp_groupMeta for numeric group IDs.
    const metaMap = await FBP.get(FBP.STORAGE.groupMeta, {});
    const normUrl = FBP.normalizeGroupUrl(targetGroupUrl);
    const savedName = (metaMap?.[normUrl]?.name || '').trim();
    const searchQuery = savedName || (isNumericId ? '' : rawLabel.replace(/[-_]/g, ' '));

    const searchInput = findLabeledInput(dialog, ['search', 'cari']);
    if (searchInput && searchQuery) {
      setNativeInputValue(searchInput, searchQuery);
      await sleep(1100);
    }

    // Select matching group row (match by name/slug text or link href containing numeric group ID).
    const rows = Array.from(dialog.querySelectorAll('div[role="button"], div[role="listitem"]')).filter(isVisible);
    let picked = false;
    for (const row of rows) {
      const txt = (row.innerText || '').toLowerCase();
      const rowHref = row.querySelector('a[href*="/groups/"]')?.href || '';
      const matchesName = searchQuery && txt.includes(searchQuery.toLowerCase());
      const matchesId = isNumericId && rowHref.includes(`/groups/${rawLabel}`);
      if (matchesName || matchesId) {
        row.click();
        picked = true;
        break;
      }
    }
    if (!picked) {
      const labelDesc = searchQuery || `ID ${rawLabel}`;
      return {
        ok: false,
        reason: isNumericId && !savedName
          ? `Could not match numeric group ${labelDesc} in Share dialog (Facebook group search needs the group name, or use "Copy into new post").`
          : `Could not match group "${labelDesc}" in Share dialog.`,
      };
    }

    await sleep(1000);
    if (caption) {
      const box = queryFirstVisible(SEL.dialogComposer, document);
      if (box) await insertIntoLexicalComposer(box, FBP.spintax(caption));
    }

    const shareDialogs = Array.from(document.querySelectorAll('div[role="dialog"]')).filter(isVisible);
    const activeShareDialog = shareDialogs[shareDialogs.length - 1] || null;
    const postBtn = await waitForEnabledPostButton(activeShareDialog, 8000);
    if (!postBtn) return { ok: false, reason: describePostButtonFailure(activeShareDialog, 'Share Post button') };
    postBtn.click();
    await sleep(2500);
    return { ok: true, commentStatus: 'skipped', commentsPostedCount: 0, commentsQueuedCount: 0 };
  }

  async function executePageWatch() {
    if (runningLock) return;
    const watch = await FBP.get(FBP.STORAGE.activeWatch, null);
    if (!watch || watch.status !== 'running') return;
    runningLock = true;
    try {
      await sleep(2500);
      const links = document.querySelectorAll('a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="]');
      let latest = '';
      for (const a of links) {
        const norm = FBP.normalizePostPermalink(a.href, location.origin);
        if (norm) { latest = norm; break; }
      }
      safeSend({ type: 'WATCH_RESULT', latestPostUrl: latest });
    } finally {
      runningLock = false;
    }
  }

  async function finishRun(pending, status, message) {
    pending.status = status;
    pending.message = message;
    pending.nextPostAt = null;
    pending.images = []; // Free stored media blobs once run finishes.
    pending.imageSets = [];
    pending.updatedAt = Date.now();
    await FBP.set(FBP.STORAGE.pending, pending);

    const okCount = pending.results.filter((r) => r.ok).length;
    const summary = `${okCount}/${pending.groups.length} posted`;
    safeSend({ type: 'MARK_JOB_DONE', runId: pending.runId, status, summary });
    showToast(status === 'done' ? 'Run complete' : 'Run finished', summary, false);
    setTimeout(hideToast, 4500);
  }

  /* ---------- run loop ---------- */
  async function executeNextGroup() {
    if (runningLock) return;
    runningLock = true;
    cancelRequested = false;

    try {
      while (!cancelRequested) {
        const pending = await FBP.get(FBP.STORAGE.pending, null);
        if (!pending || pending.status !== 'running') {
          hideToast();
          return;
        }

        if (pending.index >= pending.groups.length) {
          const okCount = pending.results.filter((r) => r.ok).length;
          await finishRun(pending, 'done', `Completed: ${okCount}/${pending.groups.length} posted`);
          return;
        }

        // Daily limit guard.
        const daily = await getDailyCount();
        if (pending.dailyLimit > 0 && daily >= pending.dailyLimit) {
          await finishRun(pending, 'stopped', `Daily limit reached (${daily}/${pending.dailyLimit})`);
          return;
        }

        const rawTarget = pending.groups[pending.index];
        const targetGroupUrl = FBP.normalizeGroupUrl(rawTarget);
        const targetUrl = targetGroupUrl || (pending.runType === 'post' ? FBP.normalizeFbUrl(rawTarget) : null);
        const isGroupTarget = Boolean(targetGroupUrl);
        const currentGroupUrl = FBP.normalizeGroupUrl(location.href);
        const stepLabel = `[${pending.index + 1}/${pending.groups.length}]`;
        const targetLabel = isGroupTarget ? FBP.groupLabel(targetUrl) : targetUrl;

        if (!targetUrl) {
          pending.results.push({ group: rawTarget, ok: false, reason: 'Invalid URL', at: Date.now() });
          pending.index++;
          await FBP.set(FBP.STORAGE.pending, pending);
          continue;
        }

        // Auto Share "Copy into new post": fetch source post text once before opening target groups.
        if (pending.runType === 'share' && pending.shareMode === 'copy' && !pending.copiedPostCache) {
          const srcNorm = FBP.normalizePostPermalink(location.href, location.origin) || FBP.normalizeFbUrl(location.href);
          if (!srcNorm || !location.href.includes(new URL(pending.shareSourceUrl).pathname)) {
            location.href = pending.shareSourceUrl;
            return;
          }
          await sleep(1500);
          const copied = extractSourcePostText();
          await updatePending((p) => {
            p.copiedPostCache = copied || ' ';
            p.message = 'Copied source post text; starting group posts...';
          });
          continue;
        }

        // Auto Share "Share original": operate directly from the source post URL.
        if (pending.runType === 'share' && pending.shareMode === 'original') {
          if (!location.href.includes(new URL(pending.shareSourceUrl).pathname)) {
            location.href = pending.shareSourceUrl;
            return;
          }
        } else if (isGroupTarget) {
          if (!FBP.isGroupPageUrl(location.href) || currentGroupUrl !== targetUrl) {
            const destUrl = FBP.groupUrlForOrigin(targetUrl, location.origin) || targetUrl;
            await updatePending((p) => {
              p.message = `${stepLabel} Opening ${targetLabel}...`;
              if (Array.isArray(p.groupStates) && p.groupStates[p.index]) {
                p.groupStates[p.index].status = 'posting';
                p.groupStates[p.index].note = 'Opening group...';
              }
            });
            showToast(`${stepLabel} Navigating...`, targetLabel, true);
            location.href = destUrl;
            return;
          }
          // Badge whether this group is Buy & Sell for future runs.
          detectBuySellGroup();
        } else {
          // Direct Page/Profile feed target.
          const curPath = location.pathname.replace(/\/+$/, '');
          const tgtPath = new URL(targetUrl).pathname.replace(/\/+$/, '');
          if (curPath !== tgtPath) {
            location.href = targetUrl;
            return;
          }
        }

        if (pending.postAsName) {
          await switchActorIfNeeded(pending.postAsName);
        }

        const version = pickVersion(pending);
        const commentList = FBP.normalizeComments(
          Array.isArray(pending.comments) && pending.comments.length ? pending.comments : pending.comment
        );
        const mediaChoice = pickMediaForGroup(pending);
        const selectedImages = mediaChoice.items;
        await updatePending((p) => {
          p.message = `${stepLabel} Posting to ${targetLabel}...`;
          if (Array.isArray(p.groupStates) && p.groupStates[p.index]) {
            p.groupStates[p.index].status = 'posting';
            p.groupStates[p.index].note = pending.runType === 'listing'
              ? 'Creating listing...'
              : pending.runType === 'share'
                ? 'Sharing post...'
                : 'Publishing post...';
          }
        });
        showToast(`${stepLabel} Working...`, targetLabel, true);

        let result;
        if (pending.runType === 'listing' && pending.listing) {
          result = await postBuySellListing(pending.listing, selectedImages, {
            imageSpintax: pending.imageSpintax,
            imageSpintaxMirror: pending.imageSpintaxMirror,
          });
        } else if (pending.runType === 'share' && pending.shareMode === 'original') {
          result = await shareOriginalPostToGroup(targetUrl, version.text);
        } else {
          const composedText = pending.runType === 'share' && pending.shareMode === 'copy'
            ? [version.text, (pending.copiedPostCache || '').trim()].filter(Boolean).join('\n\n')
            : version.text;
          result = await postOnceToCurrentGroup(composedText, commentList, selectedImages, {
            runId: pending.runId,
            groupUrl: targetUrl,
            postAsName: pending.postAsName || '',
            imageSpintax: pending.imageSpintax,
            imageSpintaxMirror: pending.imageSpintaxMirror,
            bgStyle: pending.bgStyle,
          });
        }

        if (cancelRequested) return;

        // One automatic retry with randomized pause (8-20s) on transient failure.
        // Never retry if Facebook returned an action-block / restriction warning.
        const hitBlock = !result.ok && FBP.isActionBlockedReason(result.reason);
        if (!result.ok && !hitBlock && pending.retryOnce && (pending.attempt || 0) < 1) {
          const retryMs = FBP.randomRetryDelayMs();
          await updatePending((p) => {
            p.attempt = (p.attempt || 0) + 1;
            p.message = `${stepLabel} Retrying ${FBP.groupLabel(targetUrl)} in ${Math.ceil(retryMs / 1000)}s...`;
            if (Array.isArray(p.groupStates) && p.groupStates[p.index]) {
              p.groupStates[p.index].status = 'retrying';
              p.groupStates[p.index].note = `${FBP.friendlyReason(result.reason)} (retry in ${Math.ceil(retryMs / 1000)}s)`;
            }
          });
          showToast(`${stepLabel} Retrying in ${Math.ceil(retryMs / 1000)}s...`, result.reason, true);
          await sleep(retryMs);
          continue;
        }

        const commentNote = (() => {
          const parts = [];
          if (result.commentsPostedCount > 0) {
            parts.push(`${result.commentsPostedCount} comment${result.commentsPostedCount === 1 ? '' : 's'} posted`);
          }
          if (result.commentsQueuedCount > 0) {
            parts.push(`${result.commentsQueuedCount} timed comment${result.commentsQueuedCount === 1 ? '' : 's'} queued`);
          }
          const cs = result.commentStatus;
          if (cs && cs !== 'skipped' && cs !== 'ok' && cs !== 'queued') {
            parts.push(cs === 'permalink-not-found'
              ? 'Could not find post permalink for timed comment'
              : FBP.friendlyReason(cs));
          }
          return parts.join('; ');
        })();

        const isPendingApproval = result.ok && result.commentStatus === 'pending-approval';
        const previewSource = pending.runType === 'listing' && pending.listing
          ? [pending.listing.title, version.text].filter(Boolean).join(' ')
          : version.text;
        const entry = {
          group: targetUrl,
          status: result.ok ? 'ok' : 'failed',
          pendingApproval: isPendingApproval,
          commentPosted: result.ok && (result.commentsPostedCount || 0) > 0,
          commentsPostedCount: result.commentsPostedCount || 0,
          commentsQueuedCount: result.commentsQueuedCount || 0,
          at: Date.now(),
          reason: result.ok ? commentNote : FBP.friendlyReason(result.reason),
          versionIndex: version.index,
          textPreview: String(previewSource || '').replace(/\s+/g, ' ').trim().slice(0, 240),
        };
        await addHistory(entry);
        const newDailyCount = result.ok ? await incrementDailyCount() : daily;

        if (hitBlock) {
          safeSend({ type: 'RECORD_STRIKE', reason: result.reason });
        }

        const updated = await updatePending((p) => {
          p.results.push({
            group: targetUrl,
            ok: result.ok,
            pendingApproval: isPendingApproval,
            commentPosted: entry.commentPosted,
            reason: entry.reason,
            at: entry.at,
          });
          if (Array.isArray(p.groupStates) && p.groupStates[p.index]) {
            p.groupStates[p.index].status = result.ok
              ? (isPendingApproval ? 'pending-approval' : 'ok')
              : 'failed';
            p.groupStates[p.index].note = entry.reason || (result.ok ? 'Posted' : 'Failed');
          }
          p.lastVersionIndex = version.index;
          if (mediaChoice.setIndex >= 0) p.lastSetIndex = mediaChoice.setIndex;
          p.attempt = 0;
          p.index++;
          p.message = result.ok
            ? `${stepLabel} Posted to ${FBP.groupLabel(targetUrl)}`
            : `${stepLabel} Failed: ${entry.reason}`;
        });

        if (!updated || updated.status !== 'running') return;

        if (hitBlock) {
          await finishRun(updated, 'stopped', 'Paused: possible Facebook restriction detected (cooldown started)');
          return;
        }

        if (updated.index >= updated.groups.length) {
          const okCount = updated.results.filter((r) => r.ok).length;
          await finishRun(updated, 'done', `Completed: ${okCount}/${updated.groups.length} posted`);
          return;
        }

        // Batch pause every N groups if enabled, otherwise randomized delay + jitter + volume slowdown.
        const pauseEvery = Number(updated.batchPauseEvery) || 0;
        const isBatchPause = pauseEvery > 0 && updated.index > 0 && updated.index % pauseEvery === 0;
        const delayMs = isBatchPause
          ? FBP.batchPauseMs(updated.batchPauseMin)
          : FBP.randomDelayMs(updated.protection, {
              customMinSec: updated.customMinSec,
              customMaxSec: updated.customMaxSec,
              jitterSec: updated.jitterSec,
              dailyCount: newDailyCount,
            });
        const nextPostAt = Date.now() + delayMs;
        const waitPrefix = isBatchPause ? 'Batch pause' : 'Next post in';
        await updatePending((p) => {
          p.nextPostAt = nextPostAt;
          p.message = isBatchPause
            ? `Batch pause: waiting ${Math.ceil(delayMs / 60000)}m (${Math.ceil(delayMs / 1000)}s)...`
            : `Waiting ${Math.ceil(delayMs / 1000)}s before next group...`;
        });

        countdownInterval = setInterval(() => {
          const left = Math.max(0, Math.ceil((nextPostAt - Date.now()) / 1000));
          showToast(
            `${waitPrefix}: ${left}s`,
            `Done ${updated.index}/${updated.groups.length} groups`,
            true
          );
        }, 1000);
        showToast(
          `${waitPrefix}: ${Math.ceil(delayMs / 1000)}s`,
          `Done ${updated.index}/${updated.groups.length} groups`,
          true
        );

        await sleep(delayMs);
        clearTimers();
        await updatePending((p) => { p.nextPostAt = null; });
      }
    } finally {
      clearTimers();
      runningLock = false;
    }
  }

  /* ---------- messaging ---------- */
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;

    if (msg.type === 'PING') {
      sendResponse({ ok: true, url: location.href, isGroup: FBP.isGroupPageUrl(location.href) });
      return;
    }

    if (msg.type === 'SCAN_GROUPS') {
      sendResponse({ ok: true, groups: scanGroups() });
      return;
    }

    if (msg.type === 'RUN_START' || msg.type === 'RUN_RESUME') {
      cancelRequested = false;
      executeNextGroup();
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'RUN_COMMENT') {
      executeActiveComment();
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'RUN_STOP') {
      cancelRequested = true;
      clearTimers();
      showToast('Run stopped', 'Cancelled by user', false);
      setTimeout(hideToast, 2500);
      sendResponse({ ok: true });
    }
  });

  // Notify service worker and resume immediately in the response (no nested tabs.sendMessage race).
  try {
    chrome.runtime.sendMessage({ type: 'CONTENT_READY' }, (res) => {
      if (chrome.runtime.lastError) return;
      if (res?.shouldResume) {
        cancelRequested = false;
        executeNextGroup();
      } else if (res?.shouldRunComment) {
        executeActiveComment();
      } else if (res?.shouldRunWatch) {
        executePageWatch();
      }
    });
  } catch {
    // Extension context invalidated during reload.
  }
})();
