/* FB Poster side panel controller.
   Manages Content/Queue tabs, post versions, Unicode formatting,
   Templates, Variation Builder (Spintax + Word sets), Groups/Setup Lists,
   Protection presets, Scheduling, History, and live run status. */
(function () {
  'use strict';

  const EMOJIS = [
    '👋', '🔥', '✅', '⭐', '📢', '🎉',
    '💼', '🏠', '🚗', '📱', '💰', '📍',
    '👉', '👇', '💬', '📩', '🕒', '✨',
    '😊', '🙌', '👍', '❤️', '🙏', '🎯',
  ];

  const MAX_IMAGES = 6;
  const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
  const MAX_VIDEO_BYTES = 40 * 1024 * 1024;

  // Runtime UI state (all persistent state lives in chrome.storage.local).
  let versions = [''];
  let activeVersionIdx = 0;
  let draftImages = [];
  let imageMode = 'all'; // 'all' | 'random'
  let imageSets = [];
  let selectedSetIds = [];
  let bgStyle = 'none';
  let runType = 'post'; // 'post' | 'listing' | 'share'
  let shareMode = 'original'; // 'original' | 'copy'
  let groupMeta = {};
  let savedPages = [];
  let draftComments = [{ id: FBP.genId('cmt'), text: '', image: null, delayMinutes: 0 }];
  let pendingCommentImgIdx = -1;
  let activeGroups = [];
  let groupLists = [];
  let activeListId = '';
  let protection = 'balanced';
  let settingsCache = { ...FBP.DEFAULT_SETTINGS };
  let schedRepeat = 'none';
  let pendingPreFlightJob = null;
  let lastSelection = { start: 0, end: 0 };
  let spinOptions = ['', ''];
  let openModalId = null;
  let noticeTimer = null;

  const $ = (id) => document.getElementById(id);

  const els = {
    dailyMeta: $('daily-meta'),
    notice: $('notice'),
    tabContent: $('tab-content'),
    tabQueue: $('tab-queue'),
    panelContent: $('panel-content'),
    panelQueue: $('panel-queue'),
    queueCount: $('queue-count'),
    activeRun: $('active-run'),
    activeRunTitle: $('active-run-title'),
    activeRunSub: $('active-run-sub'),
    activeRunBar: $('active-run-bar'),
    activeRunLog: $('active-run-log'),
    groupsSummary: $('groups-summary'),
    postAsName: $('post-as-name'),
    savedPagesList: $('saved-pages-list'),
    listingCard: $('listing-card'),
    listingCategory: $('listing-category'),
    listingPrice: $('listing-price'),
    listingTitle: $('listing-title'),
    listingCondition: $('listing-condition'),
    listingLocation: $('listing-location'),
    meetupPublic: $('meetup-public'),
    meetupPickup: $('meetup-pickup'),
    meetupDropoff: $('meetup-dropoff'),
    listingPreview: $('listing-preview'),
    listingLimitWarn: $('listing-limit-warn'),
    shareCard: $('share-card'),
    shareSourceUrl: $('share-source-url'),
    watchPageUrl: $('watch-page-url'),
    watchListSelect: $('watch-list-select'),
    watchRulesList: $('watch-rules-list'),
    groupBadgesList: $('group-badges-list'),
    composerHint: $('composer-hint'),
    versionBar: $('version-bar'),
    postText: $('post-text'),
    commentBody: $('comment-body'),
    commentPlus: $('comment-plus'),
    btnToggleComment: $('btn-toggle-comment'),
    commentToggleLabel: $('comment-toggle-label'),
    commentWaitingMeta: $('comment-waiting-meta'),
    commentsWaitingBar: $('comments-waiting-bar'),
    commentsWaitingText: $('comments-waiting-text'),
    commentsList: $('comments-list'),
    btnAddComment: $('btn-add-comment'),
    commentImageInput: $('comment-image-input'),
    protectionBody: $('protection-body'),
    btnToggleProtection: $('btn-toggle-protection'),
    fastModeNote: $('fast-mode-note'),
    strikeBox: $('strike-box'),
    strikeSummary: $('strike-summary'),
    btnRecordStrike: $('btn-record-strike'),
    btnResetStrikes: $('btn-reset-strikes'),
    protDot: $('prot-dot'),
    protLabel: $('prot-label'),
    protDesc: $('prot-desc'),
    customDelayBox: $('custom-delay-box'),
    customMinSec: $('custom-min-sec'),
    customMaxSec: $('custom-max-sec'),
    customJitterSec: $('custom-jitter-sec'),
    shuffleGroups: $('shuffle-groups'),
    backgroundWindow: $('background-window'),
    pacingMeta: $('pacing-meta'),
    emojiPopover: $('emoji-popover'),
    btnEmoji: $('btn-emoji'),
    imageInput: $('image-input'),
    imageStrip: $('image-strip'),
    imageThumbs: $('image-thumbs'),
    imageCount: $('image-count'),
    btnImageMode: $('btn-image-mode'),
    btnClearImages: $('btn-clear-images'),
    chkImageSpintax: $('chk-image-spintax'),
    chkImageMirror: $('chk-image-mirror'),
    btnFooterSets: $('btn-footer-sets'),
    btnBgStyle: $('btn-bg-style'),
    bgPopover: $('bg-popover'),
    imgsetName: $('imgset-name'),
    imageSetsList: $('image-sets-list'),
    imageSetsEmpty: $('image-sets-empty'),
    queueList: $('queue-list'),
    queueEmpty: $('queue-empty'),
    queueCommentsSection: $('queue-comments-section'),
    queueCommentsList: $('queue-comments-list'),
    tplName: $('tpl-name'),
    templatesList: $('templates-list'),
    templatesEmpty: $('templates-empty'),
    wordsetSelect: $('wordset-select'),
    spinOptions: $('spin-options'),
    btnInsertVariation: $('btn-insert-variation'),
    groupListSelect: $('group-list-select'),
    listNameInput: $('list-name-input'),
    groupsTextarea: $('groups-textarea'),
    groupsValidation: $('groups-validation'),
    btnDeleteList: $('btn-delete-list'),
    csvImportInput: $('csv-import-input'),
    schedDate: $('sched-date'),
    schedTime: $('sched-time'),
    schedNatural: $('sched-natural'),
    schedTz: $('sched-tz'),
    schedNextRun: $('sched-next-run'),
    schedOverlapWarning: $('sched-overlap-warning'),
    preflightWarnings: $('preflight-warnings'),
    historyFilter: $('history-filter'),
    btnRemoveFailing: $('btn-remove-failing'),
    historyList: $('history-list'),
    aiDraftBanner: $('ai-draft-banner'),
    aiDraftCount: $('ai-draft-count'),
    aiDraftPreview: $('ai-draft-preview'),
    aiDraftMeta: $('ai-draft-meta'),
    aiStatusBadge: $('ai-status-badge'),
    aiStatusMeta: $('ai-status-meta'),
    aiBridgeUrl: $('ai-bridge-url'),
    aiPairCode: $('ai-pair-code'),
    btnAiConnect: $('btn-ai-connect'),
    btnAiSync: $('btn-ai-sync'),
    btnAiDisconnect: $('btn-ai-disconnect'),
    historyEmpty: $('history-empty'),
    previewList: $('preview-list'),
  };

  /* ---------- notices ---------- */
  function showNotice(message, kind = 'info') {
    els.notice.textContent = message;
    els.notice.className = 'notice' + (kind === 'err' ? ' is-err' : kind === 'ok' ? ' is-ok' : '');
    els.notice.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { els.notice.hidden = true; }, 4000);
  }

  /* ---------- tabs ---------- */
  function switchTab(tab) {
    const isContent = tab === 'content';
    els.tabContent.classList.toggle('is-active', isContent);
    els.tabContent.setAttribute('aria-selected', String(isContent));
    els.tabQueue.classList.toggle('is-active', !isContent);
    els.tabQueue.setAttribute('aria-selected', String(!isContent));
    els.panelContent.hidden = !isContent;
    els.panelQueue.hidden = isContent;
    if (!isContent) renderQueue();
  }

  /* ---------- modals ---------- */
  function openModal(id) {
    if (openModalId) closeModal(openModalId);
    const el = $(id);
    if (!el) return;
    el.hidden = false;
    openModalId = id;
    const focusable = el.querySelector('input, textarea, select, button');
    if (focusable) focusable.focus();
  }

  function closeModal(id) {
    const el = $(id);
    if (!el) return;
    el.hidden = true;
    if (openModalId === id) openModalId = null;
  }

  /* ---------- versions ---------- */
  function syncActiveVersionFromInput() {
    versions[activeVersionIdx] = els.postText.value;
  }

  function renderVersions() {
    if (versions.length <= 1) {
      els.versionBar.hidden = true;
      els.versionBar.innerHTML = '';
      return;
    }
    els.versionBar.hidden = false;
    els.versionBar.innerHTML = '';
    versions.forEach((_, idx) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'ver-chip' + (idx === activeVersionIdx ? ' is-active' : '');
      chip.textContent = `Version ${idx + 1}`;
      chip.addEventListener('click', () => {
        syncActiveVersionFromInput();
        activeVersionIdx = idx;
        els.postText.value = versions[activeVersionIdx] || '';
        renderVersions();
        els.postText.focus();
      });

      const del = document.createElement('span');
      del.className = 'ver-del';
      del.setAttribute('role', 'button');
      del.setAttribute('aria-label', `Remove version ${idx + 1}`);
      del.tabIndex = 0;
      del.textContent = '×';
      const removeIt = (e) => {
        e.stopPropagation();
        syncActiveVersionFromInput();
        versions.splice(idx, 1);
        if (activeVersionIdx >= versions.length) activeVersionIdx = versions.length - 1;
        els.postText.value = versions[activeVersionIdx] || '';
        renderVersions();
      };
      del.addEventListener('click', removeIt);
      del.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); removeIt(e); }
      });
      chip.appendChild(del);
      els.versionBar.appendChild(chip);
    });
  }

  function insertAtCursor(snippet) {
    const start = els.postText.selectionStart ?? lastSelection.start;
    const end = els.postText.selectionEnd ?? lastSelection.end;
    const val = els.postText.value;
    els.postText.value = val.slice(0, start) + snippet + val.slice(end);
    const nextPos = start + snippet.length;
    els.postText.focus();
    els.postText.setSelectionRange(nextPos, nextPos);
    lastSelection = { start: nextPos, end: nextPos };
    syncActiveVersionFromInput();
  }

  /* ---------- formatting ---------- */
  function getPostSelection() {
    const len = els.postText.value.length;
    const rawStart = Number.isInteger(els.postText.selectionStart) ? els.postText.selectionStart : lastSelection.start;
    const rawEnd = Number.isInteger(els.postText.selectionEnd) ? els.postText.selectionEnd : lastSelection.end;
    let start = Math.max(0, Math.min(len, rawStart));
    let end = Math.max(start, Math.min(len, rawEnd));
    // Fallback to last saved selection if the button click collapsed focus on the textarea.
    if (start === end && lastSelection.end > lastSelection.start && lastSelection.end <= len) {
      start = lastSelection.start;
      end = lastSelection.end;
    }
    return { start, end };
  }

  function applyFormatting(mode) {
    const val = els.postText.value;
    let { start, end } = getPostSelection();

    // Lists always operate on full line(s), even if only the cursor is placed on a line.
    if (mode === 'bullet' || mode === 'number') {
      if (!val.trim()) {
        insertAtCursor(mode === 'bullet' ? '• ' : '1. ');
        return;
      }
      const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
      const effectiveEnd = end > start && val[end - 1] === '\n' ? end - 1 : end;
      const nextNl = val.indexOf('\n', effectiveEnd);
      const lineEnd = nextNl === -1 ? val.length : nextNl;
      const block = val.slice(lineStart, lineEnd);
      const formatted = FBP.formatUnicode(block, mode);
      els.postText.value = val.slice(0, lineStart) + formatted + val.slice(lineEnd);
      els.postText.focus();
      els.postText.setSelectionRange(lineStart, lineStart + formatted.length);
      lastSelection = { start: lineStart, end: lineStart + formatted.length };
      syncActiveVersionFromInput();
      return;
    }

    if (start === end) {
      showNotice('Select some text in the post box first, then click B / I / U / H1 / H2.', 'err');
      els.postText.focus();
      return;
    }

    const selected = val.slice(start, end);
    const formatted = FBP.formatUnicode(selected, mode);
    els.postText.value = val.slice(0, start) + formatted + val.slice(end);
    els.postText.focus();
    els.postText.setSelectionRange(start, start + formatted.length);
    lastSelection = { start, end: start + formatted.length };
    syncActiveVersionFromInput();
  }

  function handleListEnter(e) {
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const start = els.postText.selectionStart;
    const end = els.postText.selectionEnd;
    if (start !== end) return;
    const val = els.postText.value;
    const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const lineBeforeCursor = val.slice(lineStart, start);
    const nextNl = val.indexOf('\n', start);
    const lineEnd = nextNl === -1 ? val.length : nextNl;
    const fullLine = val.slice(lineStart, lineEnd);

    const bulletMatch = fullLine.match(/^(\s*)(•\s+)(.*)$/);
    if (bulletMatch && lineBeforeCursor.startsWith(bulletMatch[1] + bulletMatch[2])) {
      e.preventDefault();
      if (!bulletMatch[3].trim() && start === lineEnd) {
        els.postText.value = val.slice(0, lineStart) + val.slice(lineEnd);
        els.postText.setSelectionRange(lineStart, lineStart);
      } else {
        const insert = `\n${bulletMatch[1]}• `;
        els.postText.value = val.slice(0, start) + insert + val.slice(end);
        const pos = start + insert.length;
        els.postText.setSelectionRange(pos, pos);
      }
      lastSelection = { start: els.postText.selectionStart, end: els.postText.selectionEnd };
      syncActiveVersionFromInput();
      return;
    }

    const numMatch = fullLine.match(/^(\s*)(\d+)\.(\s+)(.*)$/);
    if (numMatch && lineBeforeCursor.startsWith(`${numMatch[1]}${numMatch[2]}.${numMatch[3]}`)) {
      e.preventDefault();
      if (!numMatch[4].trim() && start === lineEnd) {
        els.postText.value = val.slice(0, lineStart) + val.slice(lineEnd);
        els.postText.setSelectionRange(lineStart, lineStart);
      } else {
        const indent = numMatch[1];
        const nextNum = Number(numMatch[2]) + 1;
        const insert = `\n${indent}${nextNum}. `;
        const before = val.slice(0, start);
        const tailLines = val.slice(end).split('\n');
        let running = nextNum;
        for (let i = 1; i < tailLines.length; i++) {
          const m = tailLines[i].match(/^(\s*)(\d+)\.(\s+.*)$/);
          if (m && m[1] === indent) {
            running++;
            tailLines[i] = `${m[1]}${running}.${m[3]}`;
          } else {
            break;
          }
        }
        els.postText.value = before + insert + tailLines.join('\n');
        const pos = start + insert.length;
        els.postText.setSelectionRange(pos, pos);
      }
      lastSelection = { start: els.postText.selectionStart, end: els.postText.selectionEnd };
      syncActiveVersionFromInput();
    }
  }

  /* ---------- emoji picker ---------- */
  function buildEmojiPicker() {
    els.emojiPopover.innerHTML = '';
    for (const emoji of EMOJIS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'emoji-item';
      b.textContent = emoji;
      b.setAttribute('aria-label', `Insert ${emoji}`);
      b.addEventListener('click', () => {
        insertAtCursor(emoji);
        els.emojiPopover.hidden = true;
        els.btnEmoji.setAttribute('aria-expanded', 'false');
      });
      els.emojiPopover.appendChild(b);
    }
  }

  /* ---------- protection presets ---------- */
  function renderProtection() {
    const preset = FBP.PROTECTION[protection] || FBP.PROTECTION.balanced;
    const bounds = FBP.resolveDelayBounds(protection, settingsCache);
    els.protLabel.textContent = preset.label;
    els.protDesc.textContent = `${bounds.minSec}-${bounds.maxSec}s`;
    els.protDot.className = `prot-dot dot-${preset.id}`;
    els.customDelayBox.hidden = preset.id !== 'custom';
    els.customMinSec.value = String(settingsCache.customMinSec ?? 30);
    els.customMaxSec.value = String(settingsCache.customMaxSec ?? 120);
    els.customJitterSec.value = String(settingsCache.jitterSec ?? 15);
    els.shuffleGroups.checked = Boolean(settingsCache.shuffleGroups);
    els.backgroundWindow.checked = settingsCache.backgroundWindow !== false;

    const postingMode = settingsCache.postingMode === 'fast' ? 'fast' : 'safe';
    document.querySelectorAll('[data-posting-mode]').forEach((btn) => {
      const active = btn.dataset.postingMode === postingMode;
      btn.classList.toggle('pill-btn-accent', active);
      btn.setAttribute('aria-checked', String(active));
    });
    if (els.fastModeNote) els.fastModeNote.hidden = postingMode !== 'fast';

    const bpEvery = Number(settingsCache.batchPauseEvery) || 0;
    const bpMin = Number(settingsCache.batchPauseMin) || 2;
    els.pacingMeta.textContent = bpEvery > 0
      ? `Batch pause: ${bpMin}-${bpMin + 1.5}m every ${bpEvery} posts. Auto-slows at 15+/25+ daily.`
      : 'Batch pauses off. Auto-slows at 15+/25+ daily (configurable in Settings).';

    document.querySelectorAll('.prot-option').forEach((btn) => {
      const selected = btn.dataset.prot === preset.id;
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-checked', String(selected));
    });
  }

  async function renderStrikeStatus() {
    if (!els.strikeBox || !els.strikeSummary) return;
    const state = FBP.getStrikeState(await FBP.get(FBP.STORAGE.strikes, null));
    els.strikeBox.classList.toggle('is-active', state.activeCooldown);
    if (state.activeCooldown) {
      els.strikeSummary.textContent = `Cooldown active: Strike #${state.count} · ${state.remainingLabel} left${state.lastReason ? ` (${state.lastReason})` : ''}`;
      els.btnResetStrikes.hidden = false;
    } else if (state.count > 0) {
      els.strikeSummary.textContent = `Cooldown ended (${state.count} past strike${state.count === 1 ? '' : 's'}; next: ${state.nextCooldownHours}h)`;
      els.btnResetStrikes.hidden = false;
    } else {
      els.strikeSummary.textContent = `Account cooldown: Clear (0 strikes; next: ${state.nextCooldownHours}h)`;
      els.btnResetStrikes.hidden = true;
    }
  }

  async function saveSettingsPatch(patch) {
    settingsCache = { ...FBP.DEFAULT_SETTINGS, ...(await FBP.get(FBP.STORAGE.settings, {})), ...patch };
    await FBP.set(FBP.STORAGE.settings, settingsCache);
  }

  /* ---------- groups & lists ---------- */
  function renderGroupsSummary() {
    const listObj = groupLists.find((l) => l.id === activeListId);
    const count = activeGroups.length;
    if (count === 0) {
      els.groupsSummary.textContent = 'No groups selected';
      els.composerHint.textContent = 'Choose groups to post to';
    } else {
      els.groupsSummary.textContent = listObj
        ? `${listObj.name} (${count})`
        : `${count} group${count === 1 ? '' : 's'} ready`;
      els.composerHint.textContent = `Ready for ${count} group${count === 1 ? '' : 's'}`;
    }
  }

  function updateGroupsValidation() {
    const lines = String(els.groupsTextarea.value || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const { valid, invalid } = FBP.parseGroupList(els.groupsTextarea.value);
    const pageUrls = invalid.filter((u) => FBP.isPageUrl(u));
    const trulyInvalid = invalid.length - pageUrls.length;
    const summaryParts = [`${valid.length} group${valid.length === 1 ? '' : 's'}`];
    if (pageUrls.length) summaryParts.push(`${pageUrls.length} Page${pageUrls.length === 1 ? '' : 's'}`);
    if (trulyInvalid) summaryParts.push(`${trulyInvalid} ignored`);
    els.groupsValidation.textContent = lines.length ? summaryParts.join(', ') : '0 valid groups';
    renderGroupBadges([...valid]);
  }

  function renderGroupBadges(urls) {
    if (!urls.length) {
      els.groupBadgesList.hidden = true;
      els.groupBadgesList.innerHTML = '';
      return;
    }
    els.groupBadgesList.hidden = false;
    els.groupBadgesList.innerHTML = '';
    urls.slice(0, 30).forEach((url) => {
      const info = groupMeta[url];
      const isBuySell = info?.type === 'buy_sell';
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'group-type-chip' + (isBuySell ? ' is-buy-sell' : '');
      chip.title = 'Click to toggle Buy & Sell badge manually';
      chip.textContent = `${FBP.groupLabel(url)}${isBuySell ? ' · Buy & Sell' : ''}`;
      chip.addEventListener('click', async () => {
        const meta = await FBP.get(FBP.STORAGE.groupMeta, {});
        meta[url] = { type: isBuySell ? 'standard' : 'buy_sell', checkedAt: Date.now() };
        groupMeta = meta;
        await FBP.set(FBP.STORAGE.groupMeta, meta);
        renderGroupBadges(urls);
      });
      els.groupBadgesList.appendChild(chip);
    });
  }

  /* ---------- Phase 4: run modes, pages, listing preview, auto-share watcher ---------- */
  function setRunTypeUI(nextType) {
    runType = ['listing', 'share'].includes(nextType) ? nextType : 'post';
    document.querySelectorAll('.mode-btn[data-run-type]').forEach((btn) => {
      const active = btn.dataset.runType === runType;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    els.listingCard.hidden = runType !== 'listing';
    els.shareCard.hidden = runType !== 'share';
    if (runType === 'listing') {
      els.postText.placeholder = 'Listing description (supports Spintax). Attach photos below.';
      renderListingPreview();
    } else if (runType === 'share') {
      els.postText.placeholder = 'Optional caption to add when sharing (supports Spintax).';
      renderWatchRules();
    } else {
      els.postText.placeholder = 'Write your group post here. Use {Option A|Option B} or the Spintax button to vary text per group.';
    }
  }

  function setShareModeUI(nextMode) {
    shareMode = nextMode === 'copy' ? 'copy' : 'original';
    document.querySelectorAll('[data-share-mode]').forEach((btn) => {
      const active = btn.dataset.shareMode === shareMode;
      btn.classList.toggle('pill-btn-accent', active);
      btn.setAttribute('aria-checked', String(active));
    });
  }

  function renderSavedPages() {
    els.savedPagesList.innerHTML = '';
    savedPages.forEach((name) => {
      const opt = document.createElement('option');
      opt.value = name;
      els.savedPagesList.appendChild(opt);
    });
  }

  async function rememberActorName(name) {
    const clean = String(name || '').trim();
    if (!clean) return;
    if (!savedPages.some((p) => p.toLowerCase() === clean.toLowerCase())) {
      savedPages.push(clean);
      if (savedPages.length > 15) savedPages.shift();
      await FBP.set(FBP.STORAGE.pages, savedPages);
      renderSavedPages();
    }
  }

  function renderListingPreview() {
    const title = els.listingTitle.value.trim();
    const price = els.listingPrice.value.trim();
    const cat = els.listingCategory.options[els.listingCategory.selectedIndex]?.text || 'Item';
    if (title || price) {
      els.listingPreview.hidden = false;
      els.listingPreview.textContent = `Preview: ${cat} · ${title || '(no title)'} · ${price || '(no price)'}${els.listingLocation.value.trim() ? ` · ${els.listingLocation.value.trim()}` : ''}`;
    } else {
      els.listingPreview.hidden = true;
    }
    if (activeGroups.length > FBP.MAX_LISTING_GROUPS) {
      els.listingLimitWarn.hidden = false;
      els.listingLimitWarn.textContent = `Facebook limits Buy & Sell listings to ${FBP.MAX_LISTING_GROUPS} groups per run. First ${FBP.MAX_LISTING_GROUPS} will be used.`;
    } else {
      els.listingLimitWarn.hidden = true;
    }
  }

  async function renderWatchRules() {
    els.watchListSelect.innerHTML = '';
    const emptyOpt = document.createElement('option');
    emptyOpt.value = '';
    emptyOpt.textContent = 'Select list...';
    els.watchListSelect.appendChild(emptyOpt);
    groupLists.forEach((l) => {
      const opt = document.createElement('option');
      opt.value = l.id;
      opt.textContent = `${l.name} (${l.groups.length})`;
      els.watchListSelect.appendChild(opt);
    });

    const rules = await FBP.get(FBP.STORAGE.autoShareRules, []);
    els.watchRulesList.innerHTML = '';
    rules.forEach((rule) => {
      const row = document.createElement('div');
      row.className = 'watch-rule-row';
      const lbl = document.createElement('label');
      lbl.className = 'inline-check compact-check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(rule.enabled);
      cb.addEventListener('change', async () => {
        const list = await FBP.get(FBP.STORAGE.autoShareRules, []);
        const found = list.find((r) => r.id === rule.id);
        if (found) found.enabled = cb.checked;
        await FBP.set(FBP.STORAGE.autoShareRules, list);
      });
      const listName = groupLists.find((l) => l.id === rule.listId)?.name || 'Missing list';
      const txt = document.createElement('span');
      txt.textContent = `${rule.pageUrl.replace(/^https?:\/\/(www\.|web\.|m\.)?facebook\.com\//i, '')} → ${listName}`;
      lbl.appendChild(cb);
      lbl.appendChild(txt);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'pill-btn btn-danger-outline';
      del.textContent = '×';
      del.setAttribute('aria-label', 'Delete auto-share rule');
      del.addEventListener('click', async () => {
        const list = await FBP.get(FBP.STORAGE.autoShareRules, []);
        await FBP.set(FBP.STORAGE.autoShareRules, list.filter((r) => r.id !== rule.id));
        renderWatchRules();
      });
      row.appendChild(lbl);
      row.appendChild(del);
      els.watchRulesList.appendChild(row);
    });
  }

  async function addWatchRule() {
    const pageUrl = FBP.normalizeFbUrl(els.watchPageUrl.value);
    const listId = els.watchListSelect.value;
    if (!pageUrl || !listId) {
      showNotice('Enter a valid Facebook Page URL and choose a Setup List.', 'err');
      return;
    }
    const rules = await FBP.get(FBP.STORAGE.autoShareRules, []);
    rules.push({
      id: FBP.genId('watch'),
      pageUrl,
      listId,
      shareMode,
      caption: els.postText.value.trim(),
      enabled: true,
      lastSeenPostUrl: '',
      createdAt: Date.now(),
    });
    await FBP.set(FBP.STORAGE.autoShareRules, rules);
    els.watchPageUrl.value = '';
    await renderWatchRules();
    showNotice('Saved Page auto-share rule (checks every 30 min while Chrome is open).', 'ok');
  }

  function renderListSelect() {
    els.groupListSelect.innerHTML = '';
    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = 'Default groups';
    els.groupListSelect.appendChild(defaultOpt);
    for (const l of groupLists) {
      const opt = document.createElement('option');
      opt.value = l.id;
      opt.textContent = `${l.name} (${l.groups.length})`;
      els.groupListSelect.appendChild(opt);
    }
    els.groupListSelect.value = activeListId || '';
    els.btnDeleteList.disabled = !activeListId;
  }

  async function openGroupsModal(focusName = false) {
    renderListSelect();
    els.listNameInput.value = '';
    const listObj = groupLists.find((l) => l.id === activeListId);
    els.groupsTextarea.value = (listObj ? listObj.groups : activeGroups).join('\n');
    updateGroupsValidation();
    openModal('modal-groups');
    if (focusName) els.listNameInput.focus();
  }

  async function saveGroupsFromModal() {
    const { valid, invalid } = FBP.parseGroupList(els.groupsTextarea.value);
    const pageUrls = invalid.map((u) => FBP.normalizeFbUrl(u)).filter((u) => u && FBP.isPageUrl(u));
    const combined = Array.from(new Set([...valid, ...pageUrls]));
    if (!combined.length) {
      showNotice('Enter at least one valid Facebook group or Page URL.', 'err');
      return;
    }
    const name = els.listNameInput.value.trim();
    if (name) {
      const existing = groupLists.find((l) => l.name.toLowerCase() === name.toLowerCase());
      if (existing) {
        existing.groups = combined;
        activeListId = existing.id;
      } else {
        const created = { id: FBP.genId('list'), name, groups: combined };
        groupLists.push(created);
        activeListId = created.id;
      }
      await FBP.set(FBP.STORAGE.lists, groupLists);
      await FBP.set(FBP.STORAGE.activeListId, activeListId);
    } else if (activeListId) {
      const selected = groupLists.find((l) => l.id === activeListId);
      if (selected) {
        selected.groups = combined;
        await FBP.set(FBP.STORAGE.lists, groupLists);
      }
    }
    activeGroups = combined;
    await FBP.set(FBP.STORAGE.groups, combined);
    renderGroupsSummary();
    renderListingPreview();
    closeModal('modal-groups');
    const skipped = invalid.length - pageUrls.length;
    showNotice(
      skipped > 0
        ? `Saved ${combined.length} target(s). Skipped ${skipped} invalid line(s).`
        : `Saved ${combined.length} target(s).`,
      'ok'
    );
  }

  async function scanOpenFacebookTab() {
    const tabs = await chrome.tabs.query({ url: FBP.FB_URL_PATTERNS });
    const target = tabs.find((t) => t.active) || tabs[0];
    if (!target) {
      showNotice('Open a Facebook tab first, then try scanning.', 'err');
      return;
    }
    try {
      let res = await chrome.tabs.sendMessage(target.id, { type: 'SCAN_GROUPS' }).catch(() => null);
      if (!res?.ok) {
        await chrome.scripting.executeScript({ target: { tabId: target.id }, files: ['shared.js', 'content.js'] });
        res = await chrome.tabs.sendMessage(target.id, { type: 'SCAN_GROUPS' });
      }
      if (!res?.ok) throw new Error('No response');
      if (!res.groups.length) {
        showNotice('No group links found on that page. Try scrolling facebook.com/groups/joins/.');
        return;
      }
      const existing = FBP.parseGroupList(els.groupsTextarea.value).valid;
      const merged = Array.from(new Set([...existing, ...res.groups.map((g) => g.url)]));
      els.groupsTextarea.value = merged.join('\n');
      updateGroupsValidation();
      showNotice(`Found ${res.groups.length} group link(s).`, 'ok');
    } catch {
      showNotice('Reload the Facebook tab once so the extension can attach, then scan again.', 'err');
    }
  }

  async function handleCsvImport(file) {
    if (!file) return;
    try {
      const raw = await file.text();
      const extracted = FBP.extractGroupUrlsFromCsv(raw);
      if (!extracted.length) {
        showNotice('No Facebook group URLs found in that file.', 'err');
        return;
      }
      const existing = FBP.parseGroupList(els.groupsTextarea.value).valid;
      const merged = Array.from(new Set([...existing, ...extracted]));
      const added = merged.length - existing.length;
      els.groupsTextarea.value = merged.join('\n');
      updateGroupsValidation();
      showNotice(`Imported ${extracted.length} group URL(s) (${added} new).`, 'ok');
    } catch {
      showNotice('Could not read file. Use CSV or TXT format (Excel users: Save As CSV).', 'err');
    } finally {
      els.csvImportInput.value = '';
    }
  }

  /* ---------- images ---------- */
  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read file.'));
      reader.readAsDataURL(file);
    });
  }

  function renderImages() {
    const hasFlat = draftImages.length > 0;
    const hasSets = selectedSetIds.length > 0;
    if (!hasFlat && !hasSets) {
      els.imageStrip.hidden = true;
      els.imageThumbs.innerHTML = '';
      els.btnFooterSets.textContent = 'Sets';
      return;
    }
    els.imageStrip.hidden = false;
    els.imageThumbs.innerHTML = '';
    draftImages.forEach((img, idx) => {
      const wrap = document.createElement('div');
      wrap.className = 'img-thumb';
      if (FBP.isVideoItem(img)) {
        const badge = document.createElement('div');
        badge.className = 'video-badge';
        badge.textContent = 'VIDEO';
        badge.title = img.name || 'Video';
        wrap.appendChild(badge);
      } else {
        const el = document.createElement('img');
        el.src = img.dataUrl;
        el.alt = img.name || `Image ${idx + 1}`;
        el.width = 60;
        el.height = 60;
        wrap.appendChild(el);
      }
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'img-remove';
      rm.setAttribute('aria-label', `Remove ${img.name || 'media'}`);
      rm.textContent = '×';
      rm.addEventListener('click', () => {
        draftImages.splice(idx, 1);
        renderImages();
      });
      wrap.appendChild(rm);
      els.imageThumbs.appendChild(wrap);
    });
    const parts = [];
    if (draftImages.length) {
      const vidCount = draftImages.filter(FBP.isVideoItem).length;
      const imgCount = draftImages.length - vidCount;
      if (imgCount) parts.push(`${imgCount} img`);
      if (vidCount) parts.push(`${vidCount} vid`);
    }
    if (selectedSetIds.length) {
      parts.push(`${selectedSetIds.length} set${selectedSetIds.length === 1 ? '' : 's'} active`);
    }
    els.imageCount.textContent = parts.join(' · ') || '0 files';
    els.btnFooterSets.textContent = selectedSetIds.length ? `Sets (${selectedSetIds.length})` : 'Sets';
    els.btnImageMode.hidden = draftImages.length < 2 || selectedSetIds.length > 0;
    els.btnImageMode.textContent = imageMode === 'random' ? 'Random 1 per group' : 'All images';
    els.chkImageSpintax.checked = settingsCache.imageSpintax !== false;
    els.chkImageMirror.checked = Boolean(settingsCache.imageSpintaxMirror);
  }

  async function handleImageSelection(fileList) {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    let added = 0;
    for (const file of incoming) {
      if (draftImages.length >= MAX_IMAGES) {
        showNotice(`Maximum ${MAX_IMAGES} media files per post.`, 'err');
        break;
      }
      const isImg = file.type.startsWith('image/');
      const isVid = file.type.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(file.name);
      if (!isImg && !isVid) {
        showNotice(`Skipped ${file.name}: unsupported file type.`, 'err');
        continue;
      }
      const cap = isVid ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
      if (file.size > cap) {
        showNotice(`Skipped ${file.name}: larger than ${isVid ? '40' : '8'} MB.`, 'err');
        continue;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        draftImages.push({
          id: FBP.genId(isVid ? 'vid' : 'img'),
          name: file.name,
          type: file.type || (isVid ? 'video/mp4' : 'image/png'),
          dataUrl,
        });
        added++;
      } catch {
        showNotice(`Could not read ${file.name}.`, 'err');
      }
    }
    els.imageInput.value = '';
    renderImages();
    if (added) showNotice(`Attached ${added} file${added === 1 ? '' : 's'}.`, 'ok');
  }

  /* ---------- image sets ---------- */
  async function renderImageSets() {
    imageSets = await FBP.get(FBP.STORAGE.imageSets, []);
    // Prune deleted IDs from selection.
    const validIds = new Set(imageSets.map((s) => s.id));
    selectedSetIds = selectedSetIds.filter((id) => validIds.has(id));
    els.imageSetsList.innerHTML = '';
    els.imageSetsEmpty.hidden = imageSets.length > 0;

    imageSets.forEach((set) => {
      const card = document.createElement('div');
      card.className = 'item-card';
      const row = document.createElement('div');
      row.className = 'imgset-row';
      const label = document.createElement('label');
      label.className = 'imgset-check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = selectedSetIds.includes(set.id);
      cb.addEventListener('change', () => {
        if (cb.checked) {
          if (!selectedSetIds.includes(set.id)) selectedSetIds.push(set.id);
        } else {
          selectedSetIds = selectedSetIds.filter((id) => id !== set.id);
        }
        renderImages();
      });
      const nameSpan = document.createElement('span');
      nameSpan.textContent = set.name || 'Untitled set';
      label.appendChild(cb);
      label.appendChild(nameSpan);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'pill-btn btn-danger-outline';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', async () => {
        imageSets = imageSets.filter((s) => s.id !== set.id);
        selectedSetIds = selectedSetIds.filter((id) => id !== set.id);
        await FBP.set(FBP.STORAGE.imageSets, imageSets);
        renderImageSets();
        renderImages();
      });

      row.appendChild(label);
      row.appendChild(delBtn);
      const meta = document.createElement('div');
      meta.className = 'item-meta';
      const vidCount = (set.items || []).filter(FBP.isVideoItem).length;
      const imgCount = (set.items || []).length - vidCount;
      meta.textContent = `${imgCount} image(s)${vidCount ? ` · ${vidCount} video(s)` : ''}`;
      card.appendChild(row);
      card.appendChild(meta);
      els.imageSetsList.appendChild(card);
    });
  }

  async function saveImageSet() {
    if (!draftImages.length) {
      showNotice('Attach photos or a video in Content first, then save as a set.', 'err');
      return;
    }
    const name = els.imgsetName.value.trim() || `Set ${imageSets.length + 1}`;
    const list = await FBP.get(FBP.STORAGE.imageSets, []);
    const created = {
      id: FBP.genId('iset'),
      name,
      items: draftImages.map((i) => ({ ...i })),
      createdAt: Date.now(),
    };
    list.push(created);
    await FBP.set(FBP.STORAGE.imageSets, list);
    selectedSetIds.push(created.id);
    els.imgsetName.value = '';
    await renderImageSets();
    renderImages();
    showNotice(`Saved Image Set "${name}".`, 'ok');
  }

  /* ---------- text background styles (Aa) ---------- */
  function buildBgStylePicker() {
    els.bgPopover.innerHTML = '';
    const styles = FBP.BG_STYLES || [];
    for (const st of styles) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bg-swatch-btn' + (bgStyle === st.id ? ' is-active' : '');
      const dot = document.createElement('span');
      dot.className = 'bg-dot';
      dot.style.background = st.swatch;
      const lbl = document.createElement('span');
      lbl.textContent = st.label;
      btn.appendChild(dot);
      btn.appendChild(lbl);
      btn.addEventListener('click', () => {
        if (st.id !== 'none' && (draftImages.length || selectedSetIds.length)) {
          showNotice('Background styles only work on text-only posts (no media).');
        } else if (st.id !== 'none' && els.postText.value.length > 130) {
          showNotice('Facebook only applies background styles to short posts (under 130 characters).');
        }
        bgStyle = st.id;
        renderBgStyleButton();
        els.bgPopover.hidden = true;
        els.btnBgStyle.setAttribute('aria-expanded', 'false');
      });
      els.bgPopover.appendChild(btn);
    }
  }

  function renderBgStyleButton() {
    const preset = (FBP.BG_STYLES || []).find((s) => s.id === bgStyle) || { id: 'none', swatch: '' };
    els.btnBgStyle.classList.toggle('is-none', preset.id === 'none');
    els.btnBgStyle.style.background = preset.id === 'none' ? '' : preset.swatch;
    els.btnBgStyle.title = preset.id === 'none'
      ? 'Background style (short text-only posts)'
      : `Background: ${preset.label}`;
    buildBgStylePicker();
  }

  /* ---------- multi & timed comments ---------- */
  const DELAY_PRESETS = [
    { value: '0', label: 'Immediately' },
    { value: '15', label: '15 min later' },
    { value: '60', label: '1 hour later' },
    { value: '180', label: '3 hours later' },
    { value: 'custom', label: 'Custom (min)' },
  ];

  function getCleanDraftComments() {
    return FBP.normalizeComments(draftComments);
  }

  function renderDraftComments() {
    els.commentsList.innerHTML = '';
    draftComments.forEach((cmt, idx) => {
      const card = document.createElement('div');
      card.className = 'cmt-card';

      const head = document.createElement('div');
      head.className = 'cmt-head';
      const title = document.createElement('span');
      title.className = 'cmt-title';
      title.textContent = `Comment ${idx + 1}`;
      const controls = document.createElement('div');
      controls.className = 'cmt-controls';

      const sel = document.createElement('select');
      sel.className = 'mini-select';
      sel.setAttribute('aria-label', `Timing for comment ${idx + 1}`);
      const isPreset = ['0', '15', '60', '180'].includes(String(cmt.delayMinutes));
      DELAY_PRESETS.forEach((p) => {
        const opt = document.createElement('option');
        opt.value = p.value;
        opt.textContent = p.label;
        sel.appendChild(opt);
      });
      sel.value = isPreset ? String(cmt.delayMinutes) : 'custom';

      const customNum = document.createElement('input');
      customNum.type = 'number';
      customNum.className = 'cmt-delay-num';
      customNum.min = '1';
      customNum.max = '1440';
      customNum.value = String(cmt.delayMinutes > 0 ? cmt.delayMinutes : 30);
      customNum.setAttribute('aria-label', `Custom delay in minutes for comment ${idx + 1}`);
      customNum.hidden = isPreset;

      sel.addEventListener('change', () => {
        if (sel.value === 'custom') {
          customNum.hidden = false;
          cmt.delayMinutes = Math.max(1, Math.min(1440, Number(customNum.value) || 30));
          customNum.focus();
        } else {
          customNum.hidden = true;
          cmt.delayMinutes = Number(sel.value) || 0;
        }
      });
      customNum.addEventListener('change', () => {
        const m = Math.max(1, Math.min(1440, Number(customNum.value) || 30));
        customNum.value = String(m);
        cmt.delayMinutes = m;
      });

      controls.appendChild(sel);
      controls.appendChild(customNum);

      if (draftComments.length > 1) {
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'icon-btn icon-btn-sm';
        rm.setAttribute('aria-label', `Remove comment ${idx + 1}`);
        rm.textContent = '×';
        rm.addEventListener('click', () => {
          draftComments.splice(idx, 1);
          renderDraftComments();
        });
        controls.appendChild(rm);
      }

      head.appendChild(title);
      head.appendChild(controls);

      const ta = document.createElement('textarea');
      ta.className = 'compact-textarea';
      ta.value = cmt.text || '';
      ta.placeholder = 'Optional text (supports Spintax)';
      ta.setAttribute('aria-label', `Comment ${idx + 1} text`);
      ta.addEventListener('input', () => { cmt.text = ta.value; });

      const foot = document.createElement('div');
      foot.className = 'cmt-foot';

      const imgBtn = document.createElement('button');
      imgBtn.type = 'button';
      imgBtn.className = 'pill-btn';
      imgBtn.textContent = cmt.image ? 'Change photo' : '+ Photo';
      imgBtn.addEventListener('click', () => {
        pendingCommentImgIdx = idx;
        els.commentImageInput.click();
      });
      foot.appendChild(imgBtn);

      if (cmt.image) {
        const preview = document.createElement('div');
        preview.className = 'cmt-img-preview';
        const im = document.createElement('img');
        im.src = cmt.image.dataUrl;
        im.alt = cmt.image.name || 'Comment photo';
        const rmImg = document.createElement('button');
        rmImg.type = 'button';
        rmImg.className = 'pill-btn btn-danger-outline';
        rmImg.textContent = '×';
        rmImg.setAttribute('aria-label', `Remove photo from comment ${idx + 1}`);
        rmImg.addEventListener('click', () => {
          cmt.image = null;
          renderDraftComments();
        });
        preview.appendChild(im);
        preview.appendChild(rmImg);
        foot.appendChild(preview);
      }

      card.appendChild(head);
      card.appendChild(ta);
      card.appendChild(foot);
      els.commentsList.appendChild(card);
    });

    els.btnAddComment.hidden = draftComments.length >= 3;
    els.btnAddComment.textContent = `+ Add comment (${draftComments.length}/3)`;
    const filledCount = getCleanDraftComments().length;
    els.commentToggleLabel.textContent = filledCount
      ? `First comments (${filledCount})`
      : 'Add first comment';
  }

  async function renderWaitingCommentsStatus() {
    const queue = await FBP.get(FBP.STORAGE.commentQueue, []);
    const waiting = queue
      .filter((c) => c && (c.status === 'waiting' || c.status === 'running'))
      .sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0));

    if (!waiting.length) {
      els.commentWaitingMeta.hidden = true;
      els.commentsWaitingBar.hidden = true;
      els.queueCommentsSection.hidden = true;
      return;
    }

    const nextDue = waiting[0].dueAt;
    const nextLabel = nextDue ? FBP.formatNextRunLabel(nextDue) : 'soon';
    els.commentWaitingMeta.hidden = false;
    els.commentWaitingMeta.textContent = `${waiting.length} waiting · ${nextLabel}`;
    els.commentsWaitingBar.hidden = false;
    els.commentsWaitingText.textContent = `${waiting.length} waiting · next ${nextLabel}`;

    els.queueCommentsSection.hidden = false;
    els.queueCommentsList.innerHTML = '';
    waiting.forEach((c) => {
      const card = document.createElement('div');
      card.className = 'item-card';
      const top = document.createElement('div');
      top.className = 'item-top';
      const title = document.createElement('div');
      title.className = 'item-title';
      title.textContent = `Comment #${c.slot || 1} → ${FBP.groupLabel(c.groupUrl)}`;
      const badge = document.createElement('span');
      badge.className = `status-badge status-${c.status === 'running' ? 'running' : 'scheduled'}`;
      badge.textContent = c.status === 'running' ? 'Posting' : 'Waiting';
      top.appendChild(title);
      top.appendChild(badge);
      const meta = document.createElement('div');
      meta.className = 'item-meta';
      const preview = (c.text || '').slice(0, 50);
      meta.textContent = `${FBP.formatNextRunLabel(c.dueAt)}${preview ? ` • ${preview}` : ''}${c.image ? ' • photo' : ''}${c.note ? ` • ${c.note}` : ''}`;
      card.appendChild(top);
      card.appendChild(meta);
      if (c.status === 'waiting') {
        const actions = document.createElement('div');
        actions.className = 'item-actions';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'pill-btn btn-danger-outline';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', async () => {
          try {
            await chrome.runtime.sendMessage({ type: 'CANCEL_COMMENT', id: c.id });
          } catch {}
          renderWaitingCommentsStatus();
        });
        actions.appendChild(cancelBtn);
        card.appendChild(actions);
      }
      els.queueCommentsList.appendChild(card);
    });
  }

  async function handleCommentImageSelection(file) {
    if (!file || pendingCommentImgIdx < 0 || !draftComments[pendingCommentImgIdx]) {
      els.commentImageInput.value = '';
      return;
    }
    if (!file.type.startsWith('image/')) {
      showNotice('Selected file is not an image.', 'err');
      els.commentImageInput.value = '';
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      showNotice('Comment image must be 8 MB or smaller.', 'err');
      els.commentImageInput.value = '';
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      draftComments[pendingCommentImgIdx].image = {
        id: FBP.genId('cimg'),
        name: file.name,
        type: file.type,
        dataUrl,
      };
      renderDraftComments();
    } catch {
      showNotice('Could not read comment image.', 'err');
    } finally {
      pendingCommentImgIdx = -1;
      els.commentImageInput.value = '';
    }
  }

  /* ---------- templates ---------- */
  async function renderTemplates() {
    const list = await FBP.get(FBP.STORAGE.templates, []);
    els.templatesList.innerHTML = '';
    els.templatesEmpty.hidden = list.length > 0;
    list.slice().reverse().forEach((tpl) => {
      const card = document.createElement('div');
      card.className = 'item-card';
      const title = document.createElement('div');
      title.className = 'item-title';
      title.textContent = tpl.name || 'Untitled template';
      const meta = document.createElement('div');
      meta.className = 'item-meta';
      const preview = (tpl.versions?.[0] || '').slice(0, 80) || (tpl.images?.length ? `${tpl.images.length} image(s)` : '');
      meta.textContent = `${preview}${preview.length >= 80 ? '...' : ''}`;
      const actions = document.createElement('div');
      actions.className = 'item-actions';

      const loadBtn = document.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = 'pill-btn pill-btn-accent';
      loadBtn.textContent = 'Use template';
      loadBtn.addEventListener('click', () => {
        versions = Array.isArray(tpl.versions) && tpl.versions.length ? [...tpl.versions] : [''];
        activeVersionIdx = 0;
        els.postText.value = versions[0];
        draftImages = Array.isArray(tpl.images) ? tpl.images.map((i) => ({ ...i })) : [];
        imageMode = tpl.imageMode === 'random' ? 'random' : 'all';
        bgStyle = tpl.bgStyle || 'none';
        renderImages();
        renderBgStyleButton();
        const loadedComments = FBP.normalizeComments(
          Array.isArray(tpl.comments) && tpl.comments.length ? tpl.comments : tpl.comment
        );
        if (loadedComments.length) {
          draftComments = loadedComments;
          renderDraftComments();
          els.commentBody.hidden = false;
          els.btnToggleComment.setAttribute('aria-expanded', 'true');
          els.commentPlus.textContent = '−';
        }
        renderVersions();
        closeModal('modal-templates');
        showNotice('Template loaded.', 'ok');
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'pill-btn btn-danger-outline';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', async () => {
        const current = await FBP.get(FBP.STORAGE.templates, []);
        await FBP.set(FBP.STORAGE.templates, current.filter((x) => x.id !== tpl.id));
        renderTemplates();
      });

      actions.appendChild(loadBtn);
      actions.appendChild(delBtn);
      card.appendChild(title);
      card.appendChild(meta);
      card.appendChild(actions);
      els.templatesList.appendChild(card);
    });
  }

  async function saveTemplate() {
    syncActiveVersionFromInput();
    const cleanVersions = versions.map((v) => v.trim()).filter(Boolean);
    if (!cleanVersions.length && !draftImages.length) {
      showNotice('Write a post or attach an image before saving a template.', 'err');
      return;
    }
    const list = await FBP.get(FBP.STORAGE.templates, []);
    list.push({
      id: FBP.genId('tpl'),
      name: els.tplName.value.trim() || cleanVersions[0]?.slice(0, 32) || `${draftImages.length} image template`,
      versions: cleanVersions,
      images: draftImages.map((i) => ({ ...i })),
      imageMode,
      bgStyle,
      comments: getCleanDraftComments(),
      comment: getCleanDraftComments().find((c) => c.delayMinutes === 0)?.text || '',
      createdAt: Date.now(),
    });
    await FBP.set(FBP.STORAGE.templates, list);
    els.tplName.value = '';
    renderTemplates();
    showNotice('Template saved.', 'ok');
  }

  /* ---------- variation builder (spintax + word sets) ---------- */
  async function loadWordSetsDropdown() {
    const sets = await FBP.get(FBP.STORAGE.wordSets, []);
    els.wordsetSelect.innerHTML = '<option value="">Word sets</option>';
    for (const ws of sets) {
      const opt = document.createElement('option');
      opt.value = ws.id;
      opt.textContent = `${ws.name} (${ws.options.length})`;
      els.wordsetSelect.appendChild(opt);
    }
  }

  function updateInsertVariationBtn() {
    const filled = spinOptions.map((s) => s.trim()).filter(Boolean);
    els.btnInsertVariation.disabled = filled.length < 2;
  }

  function renderSpinOptions(focusIndex = -1) {
    els.spinOptions.innerHTML = '';
    spinOptions.forEach((value, idx) => {
      const row = document.createElement('div');
      row.className = 'spin-row';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'text-input';
      input.value = value;
      input.placeholder = `Option ${idx + 1}`;
      input.setAttribute('aria-label', `Option ${idx + 1}`);
      input.addEventListener('input', () => {
        spinOptions[idx] = input.value;
        updateInsertVariationBtn();
      });
      input.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          insertVariation();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          spinOptions.push('');
          renderSpinOptions(spinOptions.length - 1);
        }
      });

      row.appendChild(input);
      if (spinOptions.length > 2) {
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'icon-btn icon-btn-sm';
        rm.setAttribute('aria-label', `Remove option ${idx + 1}`);
        rm.textContent = '×';
        rm.addEventListener('click', () => {
          spinOptions.splice(idx, 1);
          renderSpinOptions();
        });
        row.appendChild(rm);
      }
      els.spinOptions.appendChild(row);
      if (idx === focusIndex) input.focus();
    });
    updateInsertVariationBtn();
  }

  function openVariationBuilder() {
    lastSelection = {
      start: els.postText.selectionStart ?? els.postText.value.length,
      end: els.postText.selectionEnd ?? els.postText.value.length,
    };
    const selectedText = els.postText.value.slice(lastSelection.start, lastSelection.end).trim();
    spinOptions = selectedText ? [selectedText, ''] : ['', ''];
    loadWordSetsDropdown();
    renderSpinOptions();
    openModal('modal-spintax');
    const targetInput = els.spinOptions.querySelectorAll('input')[selectedText ? 1 : 0];
    if (targetInput) targetInput.focus();
  }

  function insertVariation() {
    const filled = spinOptions.map((s) => s.trim()).filter(Boolean);
    if (filled.length < 2) return;
    const token = `{${filled.join('|')}}`;
    const val = els.postText.value;
    els.postText.value = val.slice(0, lastSelection.start) + token + val.slice(lastSelection.end);
    const pos = lastSelection.start + token.length;
    closeModal('modal-spintax');
    els.postText.focus();
    els.postText.setSelectionRange(pos, pos);
    syncActiveVersionFromInput();
  }

  async function saveWordSet() {
    const filled = spinOptions.map((s) => s.trim()).filter(Boolean);
    if (filled.length < 2) {
      showNotice('Add at least two options before saving a word set.', 'err');
      return;
    }
    const sets = await FBP.get(FBP.STORAGE.wordSets, []);
    const name = `${filled[0]} / ${filled[1]}`.slice(0, 32);
    sets.push({ id: FBP.genId('ws'), name, options: filled });
    await FBP.set(FBP.STORAGE.wordSets, sets);
    await loadWordSetsDropdown();
    showNotice(`Saved word set "${name}".`, 'ok');
  }

  /* ---------- preview ---------- */
  function renderPreview() {
    syncActiveVersionFromInput();
    const cleanVersions = versions.map((v) => v.trim()).filter(Boolean);
    els.previewList.innerHTML = '';
    if (!cleanVersions.length) {
      const empty = document.createElement('div');
      empty.className = 'preview-card';
      empty.textContent = 'Write a post first to preview variations.';
      els.previewList.appendChild(empty);
      return;
    }
    for (let i = 0; i < 3; i++) {
      const sample = cleanVersions[i % cleanVersions.length];
      const card = document.createElement('div');
      card.className = 'preview-card';
      card.textContent = FBP.spintax(sample);
      els.previewList.appendChild(card);
    }
  }

  /* ---------- publish & schedule ---------- */
  function buildJobPayload() {
    syncActiveVersionFromInput();
    const cleanVersions = versions.map((v) => v.trim()).filter(Boolean);
    const postAsName = els.postAsName.value.trim();
    if (postAsName) rememberActorName(postAsName);

    if (!activeGroups.length) {
      showNotice('Add at least one Facebook group or Page first.', 'err');
      return null;
    }

    let listing = null;
    let shareSourceUrl = null;
    if (runType === 'listing') {
      const title = els.listingTitle.value.trim();
      const price = els.listingPrice.value.trim();
      if (!title || !price) {
        showNotice('Enter a listing title and price for Buy & Sell mode.', 'err');
        return null;
      }
      if (!draftImages.length && !selectedSetIds.length) {
        showNotice('Add at least one photo (or select an Image Set) for Buy & Sell listings.', 'err');
        return null;
      }
      const meetupPrefs = [];
      if (els.meetupPublic?.checked) meetupPrefs.push('public');
      if (els.meetupPickup?.checked) meetupPrefs.push('pickup');
      if (els.meetupDropoff?.checked) meetupPrefs.push('dropoff');
      listing = {
        category: els.listingCategory.value || 'item',
        title,
        price,
        condition: els.listingCondition.value || 'New',
        location: els.listingLocation.value.trim(),
        meetupPrefs: meetupPrefs.length ? meetupPrefs : ['public'],
        description: cleanVersions[0] || '',
      };
    } else if (runType === 'share') {
      shareSourceUrl = FBP.normalizeFbUrl(els.shareSourceUrl.value);
      if (!shareSourceUrl) {
        showNotice('Enter a valid Facebook post URL to share.', 'err');
        return null;
      }
    } else if (!cleanVersions.length && !draftImages.length && !selectedSetIds.length) {
      showNotice('Write post text, attach media, or select an Image Set before publishing or scheduling.', 'err');
      return null;
    }

    const cleanComments = getCleanDraftComments();
    const activeSets = imageSets.filter((s) => selectedSetIds.includes(s.id));
    const targetGroups = runType === 'listing'
      ? activeGroups.slice(0, FBP.MAX_LISTING_GROUPS)
      : [...activeGroups];

    return {
      id: FBP.genId('post'),
      runType,
      postAsName,
      listing,
      shareSourceUrl,
      shareMode,
      versions: cleanVersions.length ? cleanVersions : [''],
      text: cleanVersions[0] || (listing ? `${listing.title} - ${listing.price}` : shareSourceUrl || ''),
      images: draftImages.map((i) => ({ ...i })),
      imageSets: activeSets,
      imageMode,
      imageSpintax: settingsCache.imageSpintax !== false,
      imageSpintaxMirror: Boolean(settingsCache.imageSpintaxMirror),
      bgStyle,
      comments: cleanComments,
      comment: cleanComments.find((c) => c.delayMinutes === 0)?.text || '',
      groups: targetGroups,
      protection,
      customMinSec: Number(settingsCache.customMinSec) || 30,
      customMaxSec: Number(settingsCache.customMaxSec) || 120,
      jitterSec: Number(settingsCache.jitterSec) || 0,
      shuffleGroups: Boolean(settingsCache.shuffleGroups),
      backgroundWindow: settingsCache.backgroundWindow !== false,
      postingMode: settingsCache.postingMode === 'fast' ? 'fast' : 'safe',
      fastFallbackToSafe: settingsCache.fastFallbackToSafe !== false,
      batchPauseEvery: Number(settingsCache.batchPauseEvery) || 0,
      batchPauseMin: Number(settingsCache.batchPauseMin) || 2,
      createdAt: Date.now(),
    };
  }

  async function dispatchRunNow(job) {
    job.status = 'running';
    job.runAt = Date.now();
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: 'START_RUN', job });
    } catch (err) {
      showNotice(err?.message || 'Could not reach background worker. Try reloading the extension.', 'err');
      return;
    }
    if (!res?.ok) {
      showNotice(res?.error || 'Could not start run.', 'err');
      return;
    }
    const posts = await FBP.get(FBP.STORAGE.posts, []);
    posts.push(job);
    await FBP.set(FBP.STORAGE.posts, posts);
    showNotice(`Started posting to ${job.groups.length} group(s).`, 'ok');
    renderActiveRun();
  }

  async function publishNow() {
    const job = buildJobPayload();
    if (!job) return;
    const [history, strikes] = await Promise.all([
      FBP.get(FBP.STORAGE.history, []),
      FBP.get(FBP.STORAGE.strikes, null),
    ]);
    const warnings = FBP.runPreFlight(job, history, settingsCache, strikes);
    if (warnings.length) {
      pendingPreFlightJob = job;
      els.preflightWarnings.innerHTML = '';
      warnings.forEach((w) => {
        const div = document.createElement('div');
        div.className = 'preflight-item';
        div.textContent = w;
        els.preflightWarnings.appendChild(div);
      });
      openModal('modal-preflight');
      return;
    }
    await dispatchRunNow(job);
  }

  function getSelectedScheduleMs() {
    const dateVal = els.schedDate.value;
    const timeVal = els.schedTime.value;
    if (!dateVal || !timeVal) return 0;
    const ts = new Date(`${dateVal}T${timeVal}`).getTime();
    return Number.isNaN(ts) ? 0 : ts;
  }

  async function updateSchedulePreview() {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
    els.schedTz.textContent = `All times are in your local timezone: ${tz}`;
    const baseMs = getSelectedScheduleMs();
    if (!baseMs) {
      els.schedNextRun.textContent = 'Next run: choose date and time';
      els.schedOverlapWarning.hidden = true;
      return;
    }
    let displayMs = baseMs;
    if (displayMs < Date.now() && schedRepeat !== 'none') {
      displayMs = FBP.nextRunAt(displayMs, schedRepeat) || displayMs;
    }
    const suffix = els.schedNatural.checked ? ' (+0-15m natural delay)' : '';
    els.schedNextRun.textContent = `Next run: ${FBP.formatNextRunLabel(displayMs)}${suffix}`;

    const [posts, commentQueue] = await Promise.all([
      FBP.get(FBP.STORAGE.posts, []),
      FBP.get(FBP.STORAGE.commentQueue, []),
    ]);
    const overlaps = FBP.findScheduleOverlaps(displayMs, posts, commentQueue, 30);
    if (overlaps.length) {
      els.schedOverlapWarning.textContent = `Schedule warning: ${overlaps[0]}${overlaps.length > 1 ? ` (+${overlaps.length - 1} more)` : ''}.`;
      els.schedOverlapWarning.hidden = false;
    } else {
      els.schedOverlapWarning.hidden = true;
    }
  }

  function setSchedRepeatUI(val) {
    schedRepeat = val || 'none';
    document.querySelectorAll('.seg-btn[data-repeat]').forEach((btn) => {
      const active = btn.dataset.repeat === schedRepeat;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    updateSchedulePreview();
  }

  function openScheduleModal() {
    if (!buildJobPayload()) return;
    const plusOneHour = new Date(Date.now() + 3600000);
    const localIso = new Date(plusOneHour.getTime() - plusOneHour.getTimezoneOffset() * 60000)
      .toISOString();
    els.schedDate.value = localIso.slice(0, 10);
    els.schedTime.value = localIso.slice(11, 16);
    els.schedNatural.checked = settingsCache.naturalStartTime !== false;
    setSchedRepeatUI('none');
    openModal('modal-schedule');
  }

  async function confirmSchedule() {
    const job = buildJobPayload();
    if (!job) return;
    let baseRunAt = getSelectedScheduleMs();
    if (!baseRunAt) {
      showNotice('Choose a valid date and time.', 'err');
      return;
    }
    if (baseRunAt < Date.now()) {
      if (schedRepeat !== 'none') {
        baseRunAt = FBP.nextRunAt(baseRunAt, schedRepeat) || (Date.now() + 60000);
      } else {
        showNotice('Selected time is in the past. Choose a future date/time.', 'err');
        return;
      }
    }
    const natural = Boolean(els.schedNatural.checked);
    const actualRunAt = FBP.applyNaturalJitter(baseRunAt, natural);

    job.baseRunAt = baseRunAt;
    job.runAt = actualRunAt;
    job.repeat = schedRepeat;
    job.naturalStartTime = natural;
    job.status = 'scheduled';
    job.alarmed = false;

    await saveSettingsPatch({ naturalStartTime: natural });
    const posts = await FBP.get(FBP.STORAGE.posts, []);
    posts.push(job);
    await FBP.set(FBP.STORAGE.posts, posts);
    closeModal('modal-schedule');
    await renderQueue();
    switchTab('queue');
    showNotice(
      natural
        ? `Scheduled for ${FBP.formatNextRunLabel(actualRunAt)} (natural start time applied).`
        : `Scheduled for ${FBP.formatNextRunLabel(actualRunAt)}.`,
      'ok'
    );
  }

  /* ---------- queue ---------- */
  async function renderQueue() {
    const posts = await FBP.get(FBP.STORAGE.posts, []);
    const commentQueue = await FBP.get(FBP.STORAGE.commentQueue, []);
    const activeComments = commentQueue.filter((c) => c && (c.status === 'waiting' || c.status === 'running')).length;
    const activeCount = posts.filter((p) => p.status === 'scheduled' || p.status === 'running').length + activeComments;
    els.queueCount.textContent = String(activeCount);
    els.queueCount.hidden = activeCount === 0;

    els.queueList.innerHTML = '';
    els.queueEmpty.hidden = posts.length > 0;

    posts.slice().reverse().forEach((p) => {
      const card = document.createElement('div');
      card.className = 'item-card';

      const top = document.createElement('div');
      top.className = 'item-top';
      const title = document.createElement('div');
      title.className = 'item-title';
      const body = (p.versions?.[0] || p.text || '').replace(/\s+/g, ' ');
      title.textContent = body
        ? body.slice(0, 68) + (body.length > 68 ? '...' : '')
        : `${p.images?.length || 0} image(s)`;
      const badge = document.createElement('span');
      badge.className = `status-badge status-${p.status || 'scheduled'}`;
      badge.textContent = p.status || 'scheduled';
      top.appendChild(title);
      top.appendChild(badge);

      const meta = document.createElement('div');
      meta.className = 'item-meta';
      const parts = [
        `${(p.groups || []).length} group(s)`,
        new Date(p.runAt || p.createdAt).toLocaleString(),
      ];
      if (p.images?.length) {
        parts.push(p.imageMode === 'random' && p.images.length > 1 ? `1/${p.images.length} random img` : `${p.images.length} img`);
      }
      if (p.repeat && p.repeat !== 'none') parts.push(`repeats ${p.repeat}`);
      if (p.naturalStartTime) parts.push('natural start');
      if (p.summary) parts.push(p.summary);
      meta.textContent = parts.join(' • ');

      const actions = document.createElement('div');
      actions.className = 'item-actions';
      if (p.status !== 'running') {
        const runBtn = document.createElement('button');
        runBtn.type = 'button';
        runBtn.className = 'pill-btn pill-btn-accent';
        runBtn.textContent = 'Run now';
        runBtn.addEventListener('click', async () => {
          let res;
          try {
            res = await chrome.runtime.sendMessage({ type: 'START_RUN', job: p });
          } catch (err) {
            showNotice(err?.message || 'Could not reach background worker.', 'err');
            return;
          }
          if (!res?.ok) showNotice(res?.error || 'Could not start run.', 'err');
          else {
            const list = await FBP.get(FBP.STORAGE.posts, []);
            const found = list.find((x) => x.id === p.id);
            if (found) found.status = 'running';
            await FBP.set(FBP.STORAGE.posts, list);
            switchTab('content');
            renderActiveRun();
          }
        });
        actions.appendChild(runBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'pill-btn btn-danger-outline';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', async () => {
        const list = await FBP.get(FBP.STORAGE.posts, []);
        await FBP.set(FBP.STORAGE.posts, list.filter((x) => x.id !== p.id));
        renderQueue();
      });
      actions.appendChild(delBtn);

      card.appendChild(top);
      card.appendChild(meta);
      card.appendChild(actions);
      els.queueList.appendChild(card);
    });
    await renderWaitingCommentsStatus();
  }

  /* ---------- active run & daily count ---------- */
  async function renderActiveRun() {
    const pending = await FBP.get(FBP.STORAGE.pending, null);
    if (!pending || pending.status !== 'running') {
      els.activeRun.hidden = true;
      return;
    }
    els.activeRun.hidden = false;
    const total = Math.max(1, (pending.groups || []).length);
    const done = Math.min(total, pending.index || 0);
    els.activeRunTitle.textContent = `Posting ${done}/${total} groups`;
    els.activeRunSub.textContent = pending.message || 'Working...';
    els.activeRunBar.style.width = `${Math.round((done / total) * 100)}%`;

    els.activeRunLog.innerHTML = '';
    const rows = Array.isArray(pending.groupStates) ? pending.groupStates : [];
    const statusTextMap = {
      waiting: 'Waiting',
      posting: 'Posting...',
      retrying: 'Retrying',
      ok: 'Posted',
      'pending-approval': 'In review',
      failed: 'Failed',
    };
    rows.forEach((row) => {
      const div = document.createElement('div');
      div.className = `run-log-row is-${row.status || 'waiting'}`;
      const name = document.createElement('span');
      name.className = 'run-log-name';
      name.textContent = FBP.groupLabel(row.group);
      const note = document.createElement('span');
      note.className = 'run-log-note';
      note.textContent = row.note || statusTextMap[row.status] || row.status;
      div.appendChild(name);
      div.appendChild(note);
      els.activeRunLog.appendChild(div);
    });
  }

  async function renderDailyMeta() {
    const today = FBP.todayKey();
    const stored = await FBP.get(FBP.STORAGE.dailyCount, { date: today, count: 0 });
    const count = stored?.date === today ? Number(stored.count) || 0 : 0;
    const settings = { ...FBP.DEFAULT_SETTINGS, ...(await FBP.get(FBP.STORAGE.settings, {})) };
    els.dailyMeta.textContent = `${count}/${settings.dailyLimit} posted today`;
  }

  /* ---------- history ---------- */
  function formatDayHeading(ts) {
    const d = new Date(ts);
    const now = new Date();
    const same = (a, b) =>
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate();
    if (same(d, now)) return 'Today';
    const yest = new Date(now);
    yest.setDate(now.getDate() - 1);
    if (same(d, yest)) return 'Yesterday';
    return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  }

  async function renderHistory() {
    const filter = els.historyFilter.value;
    const all = await FBP.get(FBP.STORAGE.history, []);
    const failing = FBP.findFailingGroups(all);
    els.btnRemoveFailing.disabled = failing.length === 0;
    els.btnRemoveFailing.textContent = failing.length ? `Remove failing (${failing.length})` : 'Remove failing';

    const filtered = filter === 'all' ? all : all.filter((h) => h.status === filter);
    els.historyList.innerHTML = '';
    els.historyEmpty.hidden = filtered.length > 0;

    // Group entries by calendar day (newest first).
    const buckets = new Map();
    filtered.slice().reverse().slice(0, 200).forEach((entry) => {
      const label = formatDayHeading(entry.at);
      if (!buckets.has(label)) buckets.set(label, []);
      buckets.get(label).push(entry);
    });

    for (const [dayLabel, items] of buckets.entries()) {
      const okCount = items.filter((i) => i.status === 'ok').length;
      const failCount = items.length - okCount;
      const cmtCount = items.filter((i) => i.commentPosted).length;

      const head = document.createElement('div');
      head.className = 'hist-date-head';
      const headTitle = document.createElement('span');
      headTitle.textContent = dayLabel;
      const headMeta = document.createElement('span');
      headMeta.className = 'hist-date-meta';
      headMeta.textContent = `${okCount} ok · ${failCount} fail${cmtCount ? ` · ${cmtCount} cmt` : ''}`;
      head.appendChild(headTitle);
      head.appendChild(headMeta);
      els.historyList.appendChild(head);

      items.forEach((entry) => {
        const card = document.createElement('div');
        card.className = 'item-card';
        const top = document.createElement('div');
        top.className = 'item-top';
        const title = document.createElement('div');
        title.className = 'item-title';
        title.textContent = FBP.groupLabel(entry.group);
        const badge = document.createElement('span');
        if (entry.pendingApproval) {
          badge.className = 'status-badge status-pending-approval';
          badge.textContent = 'In review';
        } else {
          badge.className = `status-badge status-${entry.status === 'ok' ? 'ok' : 'failed'}`;
          badge.textContent = entry.status === 'ok' ? 'Posted' : 'Failed';
        }
        top.appendChild(title);
        top.appendChild(badge);
        const meta = document.createElement('div');
        meta.className = 'item-meta';
        const note = FBP.friendlyReason(entry.reason);
        meta.textContent = new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + (note ? ` • ${note}` : '');
        card.appendChild(top);
        card.appendChild(meta);
        els.historyList.appendChild(card);
      });
    }
  }

  async function removeFailingGroups() {
    const all = await FBP.get(FBP.STORAGE.history, []);
    const failing = FBP.findFailingGroups(all);
    if (!failing.length) return;
    const badSet = new Set(failing.map((f) => f.group));

    activeGroups = activeGroups.filter((g) => !badSet.has(FBP.normalizeGroupUrl(g)));
    await FBP.set(FBP.STORAGE.groups, activeGroups);

    groupLists = groupLists.map((list) => ({
      ...list,
      groups: (list.groups || []).filter((g) => !badSet.has(FBP.normalizeGroupUrl(g))),
    }));
    await FBP.set(FBP.STORAGE.lists, groupLists);

    renderGroupsSummary();
    await renderHistory();
    showNotice(`Removed ${failing.length} repeatedly failing group(s) from saved lists.`, 'ok');
  }

  async function exportHistoryCsv() {
    const all = await FBP.get(FBP.STORAGE.history, []);
    if (!all.length) {
      showNotice('No history entries to export.');
      return;
    }
    const rows = [
      ['Timestamp', 'Status', 'Group URL', 'Version', 'Note'],
      ...all.map((e) => [
        new Date(e.at).toISOString(),
        e.status,
        e.group,
        e.versionIndex !== undefined ? e.versionIndex + 1 : '',
        e.reason || '',
      ]),
    ];
    const csv = rows.map((r) => r.map(FBP.csvEscape).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `fb-poster-history-${FBP.todayKey()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  /* ---------- AI assistant (local MCP — UI removed, code kept for later) ---------- */
  async function renderAiBridgeStatus() {
    if (!els.aiBridgeUrl || !els.aiStatusBadge || !els.aiStatusMeta) return;
    const bridge = await FBP.get(FBP.STORAGE.aiBridge, null);
    const connected = Boolean(bridge?.token && bridge?.url);
    els.aiBridgeUrl.value = bridge?.url || 'http://127.0.0.1:4789';
    els.btnAiSync.disabled = !connected;
    els.btnAiDisconnect.disabled = !connected;
    els.btnAiConnect.textContent = connected ? 'Reconnect' : 'Connect';

    if (connected && !bridge?.error) {
      els.aiStatusBadge.className = 'status-badge status-ok';
      els.aiStatusBadge.textContent = 'Connected';
      els.aiStatusMeta.textContent = bridge.lastSyncAt
        ? `Last synced ${new Date(bridge.lastSyncAt).toLocaleTimeString()} · polling every 30s`
        : 'Paired · syncing with local MCP bridge...';
    } else if (connected && bridge?.error) {
      els.aiStatusBadge.className = 'status-badge status-pending-approval';
      els.aiStatusBadge.textContent = 'Offline';
      els.aiStatusMeta.textContent = bridge.error;
    } else {
      els.aiStatusBadge.className = 'status-badge status-failed';
      els.aiStatusBadge.textContent = 'Disconnected';
      els.aiStatusMeta.textContent = bridge?.error || 'Start the bridge: node mcp-server/server.js';
    }
  }

  async function renderAiDraftBanner() {
    if (!els.aiDraftBanner) return;
    const drafts = await FBP.get(FBP.STORAGE.aiDrafts, []);
    if (!drafts.length) {
      els.aiDraftBanner.hidden = true;
      return;
    }
    const first = drafts[0];
    els.aiDraftBanner.hidden = false;
    els.aiDraftCount.textContent = `${drafts.length}`;
    const preview = String(first.versions?.[0] || '').trim();
    els.aiDraftPreview.textContent = preview.slice(0, 140) + (preview.length > 140 ? '...' : '');
    const meta = [];
    if (first.listName) meta.push(`List: ${first.listName}`);
    if (first.versions?.length > 1) meta.push(`${first.versions.length} versions`);
    if (first.comments?.length) meta.push(`${first.comments.length} comment(s)`);
    if (first.bgStyle && first.bgStyle !== 'none') meta.push(`bg: ${first.bgStyle}`);
    els.aiDraftMeta.textContent = meta.join(' · ') || 'Review before publishing';
  }

  async function loadFirstAiDraft() {
    const drafts = await FBP.get(FBP.STORAGE.aiDrafts, []);
    if (!drafts.length) return;
    const draft = drafts.shift();
    await FBP.set(FBP.STORAGE.aiDrafts, drafts);

    versions = Array.isArray(draft.versions) && draft.versions.length ? [...draft.versions] : [''];
    activeVersionIdx = 0;
    els.postText.value = versions[0];
    renderVersions();

    if (draft.listId) {
      const found = groupLists.find((l) => l.id === draft.listId);
      if (found) {
        activeListId = found.id;
        activeGroups = [...(found.groups || [])];
        await FBP.set(FBP.STORAGE.activeListId, activeListId);
        await FBP.set(FBP.STORAGE.groups, activeGroups);
        renderGroupsSummary();
      }
    }

    if (Array.isArray(draft.comments) && draft.comments.length) {
      draftComments = FBP.normalizeComments(draft.comments);
      renderDraftComments();
      els.commentBody.hidden = false;
      els.btnToggleComment.setAttribute('aria-expanded', 'true');
      els.commentPlus.textContent = '−';
    }

    if (draft.bgStyle) {
      bgStyle = draft.bgStyle;
      renderBgStyleButton();
    }

    await renderAiDraftBanner();
    showNotice('AI draft loaded into composer. Review it and click Publish Now or Set Schedule.', 'ok');
  }

  async function dismissFirstAiDraft() {
    const drafts = await FBP.get(FBP.STORAGE.aiDrafts, []);
    if (!drafts.length) return;
    drafts.shift();
    await FBP.set(FBP.STORAGE.aiDrafts, drafts);
    await renderAiDraftBanner();
    showNotice('AI draft dismissed.');
  }

  /* ---------- event wiring ---------- */
  function bindEvents() {
    els.tabContent.addEventListener('click', () => switchTab('content'));
    els.tabQueue.addEventListener('click', () => switchTab('queue'));

    // MCP UI is currently removed from sidepanel.html; guard listeners so code stays intact.
    $('btn-ai')?.addEventListener('click', async () => {
      await renderAiBridgeStatus();
      openModal('modal-ai');
    });
    $('btn-load-ai-draft')?.addEventListener('click', loadFirstAiDraft);
    $('btn-dismiss-ai-draft')?.addEventListener('click', dismissFirstAiDraft);
    els.btnAiConnect?.addEventListener('click', async () => {
      const url = els.aiBridgeUrl.value.trim() || 'http://127.0.0.1:4789';
      const code = els.aiPairCode.value.trim().toUpperCase();
      if (!code) {
        showNotice('Enter the 6-character pairing code printed by mcp-server.', 'err');
        return;
      }
      els.btnAiConnect.disabled = true;
      try {
        const res = await chrome.runtime.sendMessage({ type: 'AI_PAIR', url, code });
        if (!res?.ok) showNotice(res?.error || 'Pairing failed.', 'err');
        else {
          els.aiPairCode.value = '';
          showNotice('Connected to local MCP bridge.', 'ok');
        }
      } catch (err) {
        showNotice(err?.message || 'Could not reach background worker.', 'err');
      } finally {
        els.btnAiConnect.disabled = false;
        await renderAiBridgeStatus();
      }
    });
    els.btnAiSync?.addEventListener('click', async () => {
      try {
        const res = await chrome.runtime.sendMessage({ type: 'AI_SYNC_NOW' });
        if (!res?.ok) showNotice(res?.error || 'Sync failed.', 'err');
        else showNotice(res.draftsAdded ? `Synced! ${res.draftsAdded} new AI draft(s) ready.` : 'Synced with local MCP bridge.', 'ok');
      } catch (err) {
        showNotice(err?.message || 'Sync error.', 'err');
      }
      await renderAiBridgeStatus();
      await renderAiDraftBanner();
    });
    els.btnAiDisconnect?.addEventListener('click', async () => {
      try {
        await chrome.runtime.sendMessage({ type: 'AI_UNPAIR' });
      } catch {}
      await renderAiBridgeStatus();
      showNotice('Disconnected from local MCP bridge.');
    });

    $('btn-history').addEventListener('click', async () => {
      await renderHistory();
      openModal('modal-history');
    });
    $('btn-options').addEventListener('click', () => chrome.runtime.openOptionsPage());
    $('btn-help').addEventListener('click', () => openModal('modal-help'));

    $('btn-add-groups').addEventListener('click', () => openGroupsModal(false));
    $('btn-setup-list').addEventListener('click', () => openGroupsModal(true));
    document.querySelectorAll('.mode-btn[data-run-type]').forEach((btn) => {
      btn.addEventListener('click', () => setRunTypeUI(btn.dataset.runType));
    });
    document.querySelectorAll('[data-share-mode]').forEach((btn) => {
      btn.addEventListener('click', () => setShareModeUI(btn.dataset.shareMode));
    });
    els.listingTitle.addEventListener('input', renderListingPreview);
    els.listingPrice.addEventListener('input', renderListingPreview);
    els.listingLocation.addEventListener('input', renderListingPreview);
    els.listingCategory.addEventListener('change', renderListingPreview);
    $('btn-add-watch').addEventListener('click', addWatchRule);

    $('btn-save-groups').addEventListener('click', saveGroupsFromModal);
    $('btn-scan-groups').addEventListener('click', scanOpenFacebookTab);
    $('btn-import-csv').addEventListener('click', () => els.csvImportInput.click());
    els.csvImportInput.addEventListener('change', (e) => handleCsvImport(e.target.files?.[0]));
    els.groupsTextarea.addEventListener('input', updateGroupsValidation);

    els.groupListSelect.addEventListener('change', () => {
      activeListId = els.groupListSelect.value;
      const listObj = groupLists.find((l) => l.id === activeListId);
      els.groupsTextarea.value = (listObj ? listObj.groups : activeGroups).join('\n');
      els.btnDeleteList.disabled = !activeListId;
      updateGroupsValidation();
      FBP.set(FBP.STORAGE.activeListId, activeListId);
      if (listObj) {
        activeGroups = [...listObj.groups];
        FBP.set(FBP.STORAGE.groups, activeGroups);
      }
      renderGroupsSummary();
    });

    els.btnDeleteList.addEventListener('click', async () => {
      if (!activeListId) return;
      groupLists = groupLists.filter((l) => l.id !== activeListId);
      activeListId = '';
      await FBP.set(FBP.STORAGE.lists, groupLists);
      await FBP.set(FBP.STORAGE.activeListId, '');
      renderListSelect();
      renderGroupsSummary();
      showNotice('List deleted.');
    });

    const saveSelection = () => {
      lastSelection = { start: els.postText.selectionStart, end: els.postText.selectionEnd };
    };
    els.postText.addEventListener('input', () => {
      saveSelection();
      syncActiveVersionFromInput();
    });
    els.postText.addEventListener('mouseup', saveSelection);
    els.postText.addEventListener('keyup', saveSelection);
    els.postText.addEventListener('select', saveSelection);
    els.postText.addEventListener('keydown', handleListEnter);

    document.querySelectorAll('[data-fmt]').forEach((btn) => {
      // Keep focus and selection inside the textarea when clicking toolbar buttons.
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', () => applyFormatting(btn.dataset.fmt));
    });

    $('btn-add-version').addEventListener('click', () => {
      syncActiveVersionFromInput();
      versions.push('');
      activeVersionIdx = versions.length - 1;
      els.postText.value = '';
      renderVersions();
      els.postText.focus();
    });

    $('btn-open-spintax').addEventListener('click', openVariationBuilder);
    $('btn-add-spin-option').addEventListener('click', () => {
      spinOptions.push('');
      renderSpinOptions(spinOptions.length - 1);
    });
    $('btn-insert-variation').addEventListener('click', insertVariation);
    $('btn-save-wordset').addEventListener('click', saveWordSet);
    els.wordsetSelect.addEventListener('change', async () => {
      const sets = await FBP.get(FBP.STORAGE.wordSets, []);
      const found = sets.find((w) => w.id === els.wordsetSelect.value);
      if (found) {
        spinOptions = [...found.options];
        renderSpinOptions();
      }
      els.wordsetSelect.value = '';
    });

    $('btn-open-templates').addEventListener('click', async () => {
      await renderTemplates();
      openModal('modal-templates');
    });
    $('btn-save-template').addEventListener('click', saveTemplate);

    $('btn-preview').addEventListener('click', () => {
      renderPreview();
      openModal('modal-preview');
    });
    $('btn-reroll-preview').addEventListener('click', renderPreview);

    $('btn-add-image').addEventListener('click', () => els.imageInput.click());
    els.imageInput.addEventListener('change', (e) => handleImageSelection(e.target.files));
    els.btnImageMode.addEventListener('click', () => {
      imageMode = imageMode === 'all' ? 'random' : 'all';
      renderImages();
    });
    els.btnClearImages.addEventListener('click', () => {
      draftImages = [];
      selectedSetIds = [];
      renderImages();
    });
    els.chkImageSpintax.addEventListener('change', async () => {
      await saveSettingsPatch({ imageSpintax: els.chkImageSpintax.checked });
    });
    els.chkImageMirror.addEventListener('change', async () => {
      await saveSettingsPatch({ imageSpintaxMirror: els.chkImageMirror.checked });
    });
    const openImageSetsModal = async () => {
      await renderImageSets();
      openModal('modal-image-sets');
    };
    $('btn-open-image-sets').addEventListener('click', openImageSetsModal);
    $('btn-footer-sets').addEventListener('click', openImageSetsModal);
    $('btn-save-image-set').addEventListener('click', saveImageSet);

    els.btnBgStyle.addEventListener('click', () => {
      const nextHidden = !els.bgPopover.hidden;
      els.bgPopover.hidden = nextHidden;
      els.btnBgStyle.setAttribute('aria-expanded', String(!nextHidden));
    });

    els.btnEmoji.addEventListener('click', () => {
      const nextHidden = !els.emojiPopover.hidden;
      els.emojiPopover.hidden = nextHidden;
      els.btnEmoji.setAttribute('aria-expanded', String(!nextHidden));
    });
    document.addEventListener('click', (e) => {
      if (!els.emojiPopover.hidden && !e.target.closest('.emoji-anchor')) {
        els.emojiPopover.hidden = true;
        els.btnEmoji.setAttribute('aria-expanded', 'false');
      }
      if (!els.bgPopover.hidden && !e.target.closest('.bg-anchor')) {
        els.bgPopover.hidden = true;
        els.btnBgStyle.setAttribute('aria-expanded', 'false');
      }
    });

    els.btnToggleComment.addEventListener('click', () => {
      const expand = els.commentBody.hidden;
      els.commentBody.hidden = !expand;
      els.btnToggleComment.setAttribute('aria-expanded', String(expand));
      els.commentPlus.textContent = expand ? '−' : '+';
      if (expand) renderDraftComments();
    });

    els.btnAddComment.addEventListener('click', () => {
      if (draftComments.length >= 3) return;
      draftComments.push({ id: FBP.genId('cmt'), text: '', image: null, delayMinutes: 60 });
      renderDraftComments();
    });
    els.commentImageInput.addEventListener('change', (e) => handleCommentImageSelection(e.target.files?.[0]));

    const cancelAllWaitingComments = async () => {
      try {
        await chrome.runtime.sendMessage({ type: 'CANCEL_WAITING_COMMENTS' });
      } catch {}
      renderWaitingCommentsStatus();
      showNotice('Cancelled waiting comments.');
    };
    $('btn-cancel-waiting-comments').addEventListener('click', cancelAllWaitingComments);
    $('btn-queue-cancel-comments').addEventListener('click', cancelAllWaitingComments);

    els.btnToggleProtection.addEventListener('click', () => {
      const expand = els.protectionBody.hidden;
      els.protectionBody.hidden = !expand;
      els.btnToggleProtection.setAttribute('aria-expanded', String(expand));
    });

    document.querySelectorAll('.prot-option').forEach((btn) => {
      btn.addEventListener('click', async () => {
        protection = btn.dataset.prot;
        await saveSettingsPatch({ protection });
        renderProtection();
      });
    });

    const syncCustomDelays = async () => {
      const minSec = Math.max(10, Math.min(300, Number(els.customMinSec.value) || 30));
      const maxSec = Math.max(minSec, Math.min(300, Number(els.customMaxSec.value) || 120));
      const jitterSec = Math.max(0, Math.min(60, Number(els.customJitterSec.value) || 0));
      await saveSettingsPatch({ customMinSec: minSec, customMaxSec: maxSec, jitterSec });
      renderProtection();
    };
    els.customMinSec.addEventListener('change', syncCustomDelays);
    els.customMaxSec.addEventListener('change', syncCustomDelays);
    els.customJitterSec.addEventListener('change', syncCustomDelays);
    els.shuffleGroups.addEventListener('change', async () => {
      await saveSettingsPatch({ shuffleGroups: els.shuffleGroups.checked });
    });
    els.backgroundWindow.addEventListener('change', async () => {
      await saveSettingsPatch({ backgroundWindow: els.backgroundWindow.checked });
    });

    document.querySelectorAll('[data-posting-mode]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const mode = btn.dataset.postingMode === 'fast' ? 'fast' : 'safe';
        await saveSettingsPatch({ postingMode: mode });
        renderProtection();
      });
    });

    document.querySelectorAll('.seg-btn[data-repeat]').forEach((btn) => {
      btn.addEventListener('click', () => setSchedRepeatUI(btn.dataset.repeat));
    });
    els.schedDate.addEventListener('change', updateSchedulePreview);
    els.schedTime.addEventListener('change', updateSchedulePreview);
    els.schedNatural.addEventListener('change', updateSchedulePreview);

    els.btnRecordStrike?.addEventListener('click', async () => {
      const current = await FBP.get(FBP.STORAGE.strikes, null);
      const next = FBP.applyStrike(current, 'Manual strike recorded');
      await FBP.set(FBP.STORAGE.strikes, next);
      await renderStrikeStatus();
      const st = FBP.getStrikeState(next);
      showNotice(`Cooldown started: Strike #${st.count} (${st.remainingLabel}).`, 'err');
    });
    els.btnResetStrikes?.addEventListener('click', async () => {
      await FBP.set(FBP.STORAGE.strikes, { count: 0, lastAt: 0, cooldownUntil: 0, lastReason: '', history: [] });
      await renderStrikeStatus();
      showNotice('Strike cooldown cleared.', 'ok');
    });

    $('btn-preflight-proceed').addEventListener('click', async () => {
      const job = pendingPreFlightJob;
      pendingPreFlightJob = null;
      closeModal('modal-preflight');
      if (job) await dispatchRunNow({ ...job, allowDuringCooldown: true });
    });

    $('btn-publish').addEventListener('click', publishNow);
    $('btn-open-schedule').addEventListener('click', openScheduleModal);
    $('btn-confirm-schedule').addEventListener('click', confirmSchedule);

    $('btn-stop-run').addEventListener('click', async () => {
      try {
        await chrome.runtime.sendMessage({ type: 'STOP_RUN' });
      } catch {
        // Fallback: clear running flag directly so UI never gets stuck.
        const pending = await FBP.get(FBP.STORAGE.pending, null);
        if (pending) {
          pending.status = 'stopped';
          pending.message = 'Stopped by user';
          await FBP.set(FBP.STORAGE.pending, pending);
        }
      }
      renderActiveRun();
      showNotice('Stopped active run.');
    });

    $('btn-clear-done').addEventListener('click', async () => {
      const posts = await FBP.get(FBP.STORAGE.posts, []);
      await FBP.set(
        FBP.STORAGE.posts,
        posts.filter((p) => p.status === 'scheduled' || p.status === 'running')
      );
      renderQueue();
    });

    els.historyFilter.addEventListener('change', renderHistory);
    $('btn-remove-failing').addEventListener('click', removeFailingGroups);
    $('btn-export-history').addEventListener('click', exportHistoryCsv);
    $('btn-clear-history').addEventListener('click', async () => {
      await FBP.set(FBP.STORAGE.history, []);
      renderHistory();
      showNotice('History cleared.');
    });

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModal(backdrop.id);
      });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!els.emojiPopover.hidden) {
          els.emojiPopover.hidden = true;
          els.btnEmoji.setAttribute('aria-expanded', 'false');
        } else if (!els.bgPopover.hidden) {
          els.bgPopover.hidden = true;
          els.btnBgStyle.setAttribute('aria-expanded', 'false');
        } else if (openModalId) {
          closeModal(openModalId);
        }
      }
    });

    chrome.storage.onChanged.addListener(async (changes, areaName) => {
      if (areaName !== 'local') return;
      if (changes[FBP.STORAGE.pending]) renderActiveRun();
      if (changes[FBP.STORAGE.posts] || changes[FBP.STORAGE.commentQueue]) renderQueue();
      if (changes[FBP.STORAGE.settings]) {
        settingsCache = { ...FBP.DEFAULT_SETTINGS, ...(changes[FBP.STORAGE.settings].newValue || {}) };
        protection = FBP.PROTECTION[settingsCache.protection] ? settingsCache.protection : protection;
        renderProtection();
        renderDailyMeta();
      }
      if (changes[FBP.STORAGE.dailyCount]) renderDailyMeta();
      if (changes[FBP.STORAGE.groupMeta]) {
        groupMeta = changes[FBP.STORAGE.groupMeta].newValue || {};
        if (openModalId === 'modal-groups') updateGroupsValidation();
      }
      if (changes[FBP.STORAGE.aiDrafts]) renderAiDraftBanner();
      if (changes[FBP.STORAGE.aiBridge] && openModalId === 'modal-ai') renderAiBridgeStatus();
      if (changes[FBP.STORAGE.strikes]) renderStrikeStatus();
      if (changes[FBP.STORAGE.history] && openModalId === 'modal-history') renderHistory();
    });
  }

  /* ---------- bootstrap ---------- */
  async function init() {
    buildEmojiPicker();
    bindEvents();

    settingsCache = { ...FBP.DEFAULT_SETTINGS, ...(await FBP.get(FBP.STORAGE.settings, {})) };
    protection = FBP.PROTECTION[settingsCache.protection] ? settingsCache.protection : 'balanced';
    groupLists = await FBP.get(FBP.STORAGE.lists, []);
    groupMeta = await FBP.get(FBP.STORAGE.groupMeta, {});
    savedPages = await FBP.get(FBP.STORAGE.pages, []);
    imageSets = await FBP.get(FBP.STORAGE.imageSets, []);
    activeListId = await FBP.get(FBP.STORAGE.activeListId, '');
    activeGroups = await FBP.get(FBP.STORAGE.groups, []);

    renderProtection();
    renderGroupsSummary();
    renderSavedPages();
    renderDraftComments();
    renderBgStyleButton();
    await renderStrikeStatus();
    await renderDailyMeta();
    await renderQueue();
    await renderActiveRun();
    await renderAiDraftBanner();
  }

  init();
})();
