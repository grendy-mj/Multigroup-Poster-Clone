/* FB Poster MV3 background service worker.
   Keeps no mutable state in globals; persists everything in chrome.storage.local
   and uses chrome.alarms for scheduled and repeating runs. */
importScripts('shared.js', 'fastmode.js');

const ALARM_PREFIX = 'fbp-post-';
const WAKE_PREFIX = 'fbp-wake-';
const CMT_PREFIX = 'fbp-cmt-';
const FAST_NEXT_ALARM = 'fbp-fast-next';
const AI_POLL_ALARM = 'fbp-ai-poll';
const SHARE_WATCH_ALARM = 'fbp-share-watch';
const KEEP_AWAKE_WINDOW_MS = 60 * 60 * 1000; // 1 hour before scheduled run

// Open the side panel when clicking the extension toolbar icon.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((err) => {
  console.warn('FB Poster: setPanelBehavior failed:', err);
});

chrome.runtime.onInstalled.addListener(async () => {
  // Sanitize any malformed values left over from earlier builds.
  const arrayKeys = [
    FBP.STORAGE.groups,
    FBP.STORAGE.lists,
    FBP.STORAGE.pages,
    FBP.STORAGE.posts,
    FBP.STORAGE.history,
    FBP.STORAGE.commentQueue,
    FBP.STORAGE.autoShareRules,
    FBP.STORAGE.templates,
    FBP.STORAGE.wordSets,
    FBP.STORAGE.imageSets,
    FBP.STORAGE.aiDrafts,
  ];
  const raw = await chrome.storage.local.get(arrayKeys);
  const fixes = {};
  for (const k of arrayKeys) {
    if (raw[k] !== undefined && !Array.isArray(raw[k])) fixes[k] = [];
  }
  if (Object.keys(fixes).length) await chrome.storage.local.set(fixes);

  const existing = await FBP.get(FBP.STORAGE.settings, null);
  if (!existing || typeof existing !== 'object') {
    await FBP.set(FBP.STORAGE.settings, FBP.DEFAULT_SETTINGS);
  }
  const activeSettings = { ...FBP.DEFAULT_SETTINGS, ...(existing || {}) };
  await FBPFast.syncOriginRule(activeSettings.postingMode === 'fast');
  await syncAlarms();
});

chrome.runtime.onStartup.addListener(async () => {
  const activeSettings = { ...FBP.DEFAULT_SETTINGS, ...(await FBP.get(FBP.STORAGE.settings, {})) };
  await FBPFast.syncOriginRule(activeSettings.postingMode === 'fast');
  await syncAlarms();
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'open-side-panel') return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.windowId !== undefined) {
      await chrome.sidePanel.open({ windowId: tab.windowId });
    }
  } catch (err) {
    console.warn('FB Poster: command open-side-panel failed:', err);
  }
});

async function updateCommentBadge() {
  if (!chrome.action?.setBadgeText) return;
  const queue = await FBP.get(FBP.STORAGE.commentQueue, []);
  const waiting = queue.filter((c) => c && (c.status === 'waiting' || c.status === 'running')).length;
  try {
    await chrome.action.setBadgeText({ text: waiting > 0 ? String(waiting) : '' });
    if (waiting > 0) {
      await chrome.action.setBadgeBackgroundColor({ color: '#4f46e5' });
    }
  } catch (err) {
    console.warn('FB Poster: badge error:', err);
  }
}

async function updateKeepAwakeState() {
  if (!chrome.power?.requestKeepAwake) return;
  const pending = await FBP.get(FBP.STORAGE.pending, null);
  const posts = await FBP.get(FBP.STORAGE.posts, []);
  const queue = await FBP.get(FBP.STORAGE.commentQueue, []);
  const now = Date.now();
  const runActive = pending && pending.status === 'running';
  const upcomingPost = posts.some(
    (p) => p && p.status === 'scheduled' && p.runAt - now <= KEEP_AWAKE_WINDOW_MS && p.runAt - now > -5 * 60 * 1000
  );
  const upcomingComment = queue.some(
    (c) => c && c.status === 'waiting' && c.dueAt - now <= KEEP_AWAKE_WINDOW_MS && c.dueAt - now > -5 * 60 * 1000
  );
  try {
    if (runActive || upcomingPost || upcomingComment) {
      chrome.power.requestKeepAwake('system');
    } else {
      chrome.power.releaseKeepAwake();
    }
  } catch (err) {
    console.warn('FB Poster: chrome.power error:', err);
  }
}

async function syncAlarms() {
  const posts = await FBP.get(FBP.STORAGE.posts, []);
  const queue = await FBP.get(FBP.STORAGE.commentQueue, []);
  const alarms = await chrome.alarms.getAll();
  const desiredNames = new Set();
  let mutated = false;

  for (const post of posts) {
    if (!post || !post.id) continue;
    if (post.status === 'done' || post.status === 'failed' || post.status === 'cancelled') continue;
    if (post.status !== 'scheduled') continue;

    const name = ALARM_PREFIX + post.id;
    desiredNames.add(name);
    const targetWhen = Math.max(Date.now() + 5000, Number(post.runAt) || Date.now() + 60000);
    const existing = alarms.find((a) => a.name === name);
    if (!existing || Math.abs(existing.scheduledTime - targetWhen) > 15000) {
      await chrome.alarms.create(name, { when: targetWhen });
    }

    // Wake alarm 1 hour before scheduled run to keep system awake via chrome.power.
    const wakeWhen = targetWhen - KEEP_AWAKE_WINDOW_MS;
    if (wakeWhen > Date.now() + 10000) {
      const wakeName = WAKE_PREFIX + post.id;
      desiredNames.add(wakeName);
      const existingWake = alarms.find((a) => a.name === wakeName);
      if (!existingWake || Math.abs(existingWake.scheduledTime - wakeWhen) > 15000) {
        await chrome.alarms.create(wakeName, { when: wakeWhen });
      }
    }

    if (!post.alarmed) {
      post.alarmed = true;
      mutated = true;
    }
  }

  for (const item of queue) {
    if (!item || !item.id || item.status !== 'waiting') continue;
    const name = CMT_PREFIX + item.id;
    desiredNames.add(name);
    const targetWhen = Math.max(Date.now() + 5000, Number(item.dueAt) || Date.now() + 60000);
    const existing = alarms.find((a) => a.name === name);
    if (!existing || Math.abs(existing.scheduledTime - targetWhen) > 15000) {
      await chrome.alarms.create(name, { when: targetWhen });
    }
  }

  for (const alarm of alarms) {
    if (alarm.name === AI_POLL_ALARM || alarm.name === SHARE_WATCH_ALARM) continue;
    if (
      (alarm.name.startsWith(ALARM_PREFIX) ||
        alarm.name.startsWith(WAKE_PREFIX) ||
        alarm.name.startsWith(CMT_PREFIX)) &&
      !desiredNames.has(alarm.name)
    ) {
      await chrome.alarms.clear(alarm.name);
    }
  }

  // Keep Page auto-share watcher alarm active only when at least one rule is enabled.
  const watchRules = await FBP.get(FBP.STORAGE.autoShareRules, []);
  const hasEnabledWatch = watchRules.some((r) => r && r.enabled && r.pageUrl && r.listId);
  const existingWatchAlarm = alarms.find((a) => a.name === SHARE_WATCH_ALARM);
  if (hasEnabledWatch) {
    if (!existingWatchAlarm) {
      await chrome.alarms.create(SHARE_WATCH_ALARM, { periodInMinutes: 30 });
    }
  } else if (existingWatchAlarm) {
    await chrome.alarms.clear(SHARE_WATCH_ALARM);
  }

  // Keep 30s AI bridge poll alarm active only while paired.
  const bridge = await FBP.get(FBP.STORAGE.aiBridge, null);
  const existingAiAlarm = alarms.find((a) => a.name === AI_POLL_ALARM);
  if (bridge?.token && bridge?.url) {
    if (!existingAiAlarm) {
      await chrome.alarms.create(AI_POLL_ALARM, { periodInMinutes: 0.5 });
    }
  } else if (existingAiAlarm) {
    await chrome.alarms.clear(AI_POLL_ALARM);
  }

  if (mutated) {
    await FBP.set(FBP.STORAGE.posts, posts);
  }
  await updateCommentBadge();
  await updateKeepAwakeState();
}

// Re-sync alarms, badge, and keep-awake whenever posts, comment queue, or active run change.
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (changes[FBP.STORAGE.posts] || changes[FBP.STORAGE.commentQueue] || changes[FBP.STORAGE.autoShareRules]) {
    syncAlarms().catch((err) => console.warn('FB Poster: syncAlarms error:', err));
  } else if (changes[FBP.STORAGE.settings]) {
    const nextSettings = { ...FBP.DEFAULT_SETTINGS, ...(changes[FBP.STORAGE.settings].newValue || {}) };
    FBPFast.syncOriginRule(nextSettings.postingMode === 'fast').catch(() => {});
  } else if (changes[FBP.STORAGE.pending]) {
    updateKeepAwakeState().catch(() => {});
  }
});

async function sendToTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    return null;
  }
}

async function ensureContentScript(tabId) {
  const ping = await sendToTab(tabId, { type: 'PING' });
  if (ping?.ok) return true;
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['content.css'] });
  } catch {
    // CSS may already be present.
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['shared.js', 'content.js'] });
  } catch (err) {
    console.warn('FB Poster: executeScript failed:', err);
    return false;
  }
  const pingAfter = await sendToTab(tabId, { type: 'PING' });
  return Boolean(pingAfter?.ok);
}

async function openBackgroundRunnerWindow(url) {
  for (const opts of [
    { url, type: 'normal', focused: false, state: 'minimized' },
    { url, type: 'normal', focused: false },
  ]) {
    try {
      const win = await chrome.windows.create(opts);
      const tab = win?.tabs?.[0];
      if (tab && typeof tab.id === 'number') {
        return { windowId: win.id, tabId: tab.id };
      }
    } catch {}
  }
  const tab = await chrome.tabs.create({ url, active: false });
  return { windowId: tab.windowId, tabId: tab.id, ownsWindow: false };
}

async function injectKeepAliveForTab(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        if (window.__fbpRunnerKeepAlive) return;
        window.__fbpRunnerKeepAlive = true;
        try {
          Object.defineProperty(Document.prototype, 'visibilityState', {
            configurable: true,
            get: () => 'visible',
          });
          Object.defineProperty(Document.prototype, 'hidden', {
            configurable: true,
            get: () => false,
          });
          Document.prototype.hasFocus = () => true;
        } catch {}
        try {
          const stop = (e) => {
            e.stopImmediatePropagation();
          };
          document.addEventListener('visibilitychange', stop, true);
          window.addEventListener('blur', stop, true);
        } catch {}
      },
    });
  } catch {
    // Tab may still be transitioning or not a Facebook page yet.
  }
}

function scheduleCloseWindow(windowId, delayMs = 2000) {
  if (typeof windowId !== 'number') return;
  setTimeout(() => {
    chrome.windows.remove(windowId).catch(() => {});
  }, delayMs);
}

// Keep runner-owned background tabs active across navigations without touching user tabs.
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (changeInfo.status !== 'loading' && changeInfo.status !== 'complete') return;
  const pending = await FBP.get(FBP.STORAGE.pending, null);
  if (pending && pending.status === 'running' && pending.ownsWindow && pending.tabId === tabId) {
    injectKeepAliveForTab(tabId);
    return;
  }
  const activeComment = await FBP.get(FBP.STORAGE.activeComment, null);
  if (activeComment && activeComment.status === 'running' && activeComment.ownsWindow && activeComment.tabId === tabId) {
    injectKeepAliveForTab(tabId);
  }
});

// If user manually closes the runner window, mark the active run stopped cleanly.
chrome.windows.onRemoved.addListener(async (closedWindowId) => {
  const pending = await FBP.get(FBP.STORAGE.pending, null);
  if (pending && pending.status === 'running' && pending.ownsWindow && pending.windowId === closedWindowId) {
    pending.status = 'stopped';
    pending.message = 'Background window closed';
    pending.nextPostAt = null;
    pending.images = [];
    pending.imageSets = [];
    pending.updatedAt = Date.now();
    await FBP.set(FBP.STORAGE.pending, pending);
  }
});

async function startRunFromJob(job, preferredTabId) {
  const runType = ['listing', 'share'].includes(job.runType) ? job.runType : 'post';
  const allowPageTargets = runType === 'post';

  const rawTargets = Array.isArray(job.groups) ? job.groups : [];
  let groups = rawTargets
    .map((g) => FBP.normalizeGroupUrl(g) || (allowPageTargets ? FBP.normalizeFbUrl(g) : null))
    .filter(Boolean);

  if (runType === 'listing' && groups.length > FBP.MAX_LISTING_GROUPS) {
    groups = groups.slice(0, FBP.MAX_LISTING_GROUPS);
  }

  const versions = (Array.isArray(job.versions) && job.versions.length
    ? job.versions
    : [job.text || '']
  )
    .map((v) => String(v || '').trim())
    .filter(Boolean);

  const images = (Array.isArray(job.images) ? job.images : [])
    .filter((img) => img && typeof img.dataUrl === 'string' && img.dataUrl.startsWith('data:'));

  const selectedImageSets = (Array.isArray(job.imageSets) ? job.imageSets : [])
    .map((set) => ({
      id: set.id || '',
      name: set.name || '',
      items: (Array.isArray(set.items) ? set.items : [])
        .filter((it) => it && typeof it.dataUrl === 'string' && it.dataUrl.startsWith('data:')),
    }))
    .filter((set) => set.items.length > 0);

  if (!groups.length) {
    return { ok: false, error: 'Add at least one valid Facebook group or Page URL.' };
  }
  if (runType === 'post' && !versions.length && !images.length && !selectedImageSets.length) {
    return { ok: false, error: 'Add post text, media, or an Image Set.' };
  }
  if (runType === 'listing' && (!job.listing?.title || !job.listing?.price)) {
    return { ok: false, error: 'Listing title and price are required for Buy & Sell listings.' };
  }
  if (runType === 'share' && !FBP.normalizeFbUrl(job.shareSourceUrl)) {
    return { ok: false, error: 'Enter a valid Facebook post URL to share.' };
  }

  // Guard scheduled/automatic runs during active ban-strike cooldown unless explicitly overridden.
  const strikeState = FBP.getStrikeState(await FBP.get(FBP.STORAGE.strikes, null));
  if (strikeState.activeCooldown && !job.allowDuringCooldown) {
    return {
      ok: false,
      error: `Account cooldown active (Strike #${strikeState.count}, ${strikeState.remainingLabel} left). Reset or override in Protection/Settings.`,
    };
  }

  const settings = {
    ...FBP.DEFAULT_SETTINGS,
    ...(await FBP.get(FBP.STORAGE.settings, {})),
  };

  const postingMode = job.postingMode === 'fast' || (!job.postingMode && settings.postingMode === 'fast')
    ? 'fast'
    : 'safe';
  const fastEligible = postingMode === 'fast' && runType === 'post' && !preferredTabId;

  const shouldShuffle = job.shuffleGroups !== undefined
    ? Boolean(job.shuffleGroups)
    : Boolean(settings.shuffleGroups);
  const orderedGroups = shouldShuffle ? FBP.shuffle(groups) : groups;

  const useBgWindow = !preferredTabId && (
    job.backgroundWindow !== undefined
      ? Boolean(job.backgroundWindow)
      : settings.backgroundWindow !== false
  );

  let targetTabId = preferredTabId || null;
  let runnerWindowId = null;
  let ownsWindow = false;
  let createdNewTab = false;
  let targetOrigin = null;

  const initialOpenUrl = runType === 'share'
    ? (FBP.normalizeFbUrl(job.shareSourceUrl) || orderedGroups[0])
    : orderedGroups[0];

  if (!fastEligible && !targetTabId) {
    if (useBgWindow) {
      const opened = await openBackgroundRunnerWindow(initialOpenUrl);
      targetTabId = opened.tabId;
      runnerWindowId = opened.windowId ?? null;
      ownsWindow = opened.ownsWindow !== false && typeof runnerWindowId === 'number';
      createdNewTab = true;
    } else {
      const fbTabs = await chrome.tabs.query({ url: FBP.FB_URL_PATTERNS });
      const activeFb = fbTabs.find((t) => t.active) || fbTabs[0];
      if (activeFb) {
        targetTabId = activeFb.id;
        try { targetOrigin = new URL(activeFb.url).origin; } catch {}
      } else {
        const created = await chrome.tabs.create({ url: initialOpenUrl, active: true });
        targetTabId = created.id;
        createdNewTab = true;
      }
    }
  } else {
    const existingTab = await chrome.tabs.get(targetTabId).catch(() => null);
    if (existingTab?.url) {
      try { targetOrigin = new URL(existingTab.url).origin; } catch {}
    }
  }

  const firstTargetUrl = FBP.groupUrlForOrigin(orderedGroups[0], targetOrigin) || orderedGroups[0];

  const comments = FBP.normalizeComments(
    Array.isArray(job.comments) && job.comments.length ? job.comments : job.comment
  );

  const run = {
    runId: job.id || FBP.genId('run'),
    runType,
    engine: fastEligible ? 'fast' : 'safe',
    fastFallbackToSafe: job.fastFallbackToSafe !== undefined
      ? Boolean(job.fastFallbackToSafe)
      : settings.fastFallbackToSafe !== false,
    useBgWindow,
    postAsName: String(job.postAsName || '').trim(),
    listing: runType === 'listing' ? job.listing : null,
    shareSourceUrl: runType === 'share' ? FBP.normalizeFbUrl(job.shareSourceUrl) : null,
    shareMode: job.shareMode === 'copy' ? 'copy' : 'original',
    copiedPostCache: null,
    tabId: targetTabId,
    windowId: runnerWindowId,
    ownsWindow,
    origin: targetOrigin,
    versions,
    images,
    imageSets: selectedImageSets,
    imageMode: job.imageMode === 'random' ? 'random' : 'all',
    imageSpintax: job.imageSpintax !== undefined ? Boolean(job.imageSpintax) : settings.imageSpintax !== false,
    imageSpintaxMirror: job.imageSpintaxMirror !== undefined ? Boolean(job.imageSpintaxMirror) : Boolean(settings.imageSpintaxMirror),
    bgStyle: job.bgStyle || 'none',
    lastSetIndex: -1,
    comment: comments.find((c) => c.delayMinutes === 0)?.text || '',
    comments,
    groups: orderedGroups,
    groupStates: orderedGroups.map((url) => ({ group: url, status: 'waiting', note: '' })),
    protection: FBP.PROTECTION[job.protection] ? job.protection : settings.protection,
    customMinSec: Number(job.customMinSec ?? settings.customMinSec) || 30,
    customMaxSec: Number(job.customMaxSec ?? settings.customMaxSec) || 120,
    jitterSec: Number(job.jitterSec ?? settings.jitterSec) || 0,
    batchPauseEvery: Number(job.batchPauseEvery ?? settings.batchPauseEvery) || 0,
    batchPauseMin: Number(job.batchPauseMin ?? settings.batchPauseMin) || 2,
    dailyLimit: Number(settings.dailyLimit) || 25,
    retryOnce: settings.retryOnce !== false,
    shuffled: shouldShuffle,
    index: 0,
    lastVersionIndex: -1,
    attempt: 0,
    results: [],
    status: 'running',
    message: createdNewTab
      ? `Opening ${FBP.groupLabel(orderedGroups[0])}...`
      : 'Connecting to Facebook tab...',
    nextPostAt: null,
    startedAt: Date.now(),
    updatedAt: Date.now(),
  };

  await FBP.set(FBP.STORAGE.pending, run);
  await updateKeepAwakeState();

  if (fastEligible) {
    processFastModeStep(run.runId).catch((err) => {
      console.warn('FB Poster: Fast Mode step error:', err);
    });
    return { ok: true, runId: run.runId, engine: 'fast' };
  }

  if (createdNewTab) {
    return { ok: true, runId: run.runId, tabId: targetTabId };
  }

  const tab = await chrome.tabs.get(targetTabId).catch(() => null);
  const currentNorm = tab?.url ? FBP.normalizeGroupUrl(tab.url) : null;

  if (currentNorm === orderedGroups[0]) {
    const ready = await ensureContentScript(targetTabId);
    if (ready) {
      await sendToTab(targetTabId, { type: 'RUN_START', runId: run.runId });
    } else {
      run.message = 'Reloading Facebook tab to attach...';
      run.updatedAt = Date.now();
      await FBP.set(FBP.STORAGE.pending, run);
      await chrome.tabs.reload(targetTabId);
    }
  } else {
    run.message = `Opening ${FBP.groupLabel(orderedGroups[0])}...`;
    run.updatedAt = Date.now();
    await FBP.set(FBP.STORAGE.pending, run);
    await chrome.tabs.update(targetTabId, { url: firstTargetUrl, active: true });
  }

  return { ok: true, runId: run.runId, tabId: targetTabId };
}

async function cancelWaitingComments(onlyRunId) {
  const queue = await FBP.get(FBP.STORAGE.commentQueue, []);
  let count = 0;
  for (const item of queue) {
    if (item && item.status === 'waiting') {
      if (!onlyRunId || item.runId === onlyRunId) {
        item.status = 'cancelled';
        item.note = 'Cancelled by user';
        count++;
      }
    }
  }
  await FBP.set(FBP.STORAGE.commentQueue, queue);
  await syncAlarms();
  return { ok: true, count };
}

async function stopActiveRun() {
  await chrome.alarms.clear(FAST_NEXT_ALARM).catch(() => {});
  const pending = await FBP.get(FBP.STORAGE.pending, null);
  if (pending && pending.status === 'running') {
    pending.status = 'stopped';
    pending.message = 'Stopped by user';
    pending.nextPostAt = null;
    pending.updatedAt = Date.now();
    await FBP.set(FBP.STORAGE.pending, pending);
    if (pending.tabId) {
      await sendToTab(pending.tabId, { type: 'RUN_STOP' });
    }
    if (pending.ownsWindow && pending.windowId) {
      scheduleCloseWindow(pending.windowId, 1200);
    }
  }
  // Stop also cancels remaining queued comments.
  await cancelWaitingComments();
  return { ok: true };
}

async function dispatchQueuedComment(itemId) {
  const queue = await FBP.get(FBP.STORAGE.commentQueue, []);
  const item = queue.find((c) => c && c.id === itemId);
  if (!item || item.status !== 'waiting') return;

  // Posts come first: defer due comments while a campaign is actively posting or another comment is running.
  const pending = await FBP.get(FBP.STORAGE.pending, null);
  const activeComment = await FBP.get(FBP.STORAGE.activeComment, null);
  if ((pending && pending.status === 'running') || (activeComment && activeComment.status === 'running')) {
    item.note = 'Deferred while campaign is posting';
    item.dueAt = Date.now() + 2 * 60 * 1000;
    await FBP.set(FBP.STORAGE.commentQueue, queue);
    await chrome.alarms.create(CMT_PREFIX + item.id, { delayInMinutes: 2 });
    return;
  }

  const settings = { ...FBP.DEFAULT_SETTINGS, ...(await FBP.get(FBP.STORAGE.settings, {})) };
  const useBgWindow = settings.backgroundWindow !== false;

  let targetTabId = null;
  let runnerWindowId = null;
  let ownsWindow = false;
  let createdNew = false;

  if (useBgWindow) {
    const opened = await openBackgroundRunnerWindow(item.postUrl);
    targetTabId = opened.tabId;
    runnerWindowId = opened.windowId ?? null;
    ownsWindow = opened.ownsWindow !== false && typeof runnerWindowId === 'number';
    createdNew = true;
  } else {
    const fbTabs = await chrome.tabs.query({ url: FBP.FB_URL_PATTERNS });
    if (fbTabs.length) {
      targetTabId = fbTabs[0].id;
    } else {
      const created = await chrome.tabs.create({ url: item.postUrl, active: true });
      targetTabId = created.id;
      createdNew = true;
    }
  }

  item.status = 'running';
  item.note = 'Opening post...';
  await FBP.set(FBP.STORAGE.commentQueue, queue);
  await FBP.set(FBP.STORAGE.activeComment, {
    ...item,
    tabId: targetTabId,
    windowId: runnerWindowId,
    ownsWindow,
    status: 'running',
    startedAt: Date.now(),
  });

  if (createdNew) return;

  const tab = await chrome.tabs.get(targetTabId).catch(() => null);
  if (tab?.url && FBP.normalizePostPermalink(tab.url) === FBP.normalizePostPermalink(item.postUrl)) {
    const ready = await ensureContentScript(targetTabId);
    if (ready) {
      await sendToTab(targetTabId, { type: 'RUN_COMMENT' });
    } else {
      await chrome.tabs.reload(targetTabId);
    }
  } else {
    await chrome.tabs.update(targetTabId, { url: item.postUrl, active: true });
  }
}

async function buildAiSnapshot() {
  const [lists, templates, imageSets, posts, commentQueue, pending, daily, settings] = await Promise.all([
    FBP.get(FBP.STORAGE.lists, []),
    FBP.get(FBP.STORAGE.templates, []),
    FBP.get(FBP.STORAGE.imageSets, []),
    FBP.get(FBP.STORAGE.posts, []),
    FBP.get(FBP.STORAGE.commentQueue, []),
    FBP.get(FBP.STORAGE.pending, null),
    FBP.get(FBP.STORAGE.dailyCount, { date: '', count: 0 }),
    FBP.get(FBP.STORAGE.settings, FBP.DEFAULT_SETTINGS),
  ]);
  const today = FBP.todayKey();
  return {
    groupLists: lists.map((l) => ({ id: l.id, name: l.name, count: (l.groups || []).length })),
    templates: templates.map((t) => ({ id: t.id, name: t.name, versionCount: (t.versions || []).length })),
    imageSets: imageSets.map((s) => ({ id: s.id, name: s.name, count: (s.items || []).length })),
    schedules: posts.slice(-20).map((p) => ({
      id: p.id,
      status: p.status,
      runAt: p.runAt,
      repeat: p.repeat || 'none',
      groupCount: (p.groups || []).length,
      preview: String(p.versions?.[0] || p.text || '').slice(0, 60),
    })),
    dailyCount: daily?.date === today ? Number(daily.count) || 0 : 0,
    dailyLimit: Number(settings?.dailyLimit) || 25,
    activeRun: pending && pending.status === 'running'
      ? { done: pending.index || 0, total: (pending.groups || []).length, message: pending.message || '' }
      : null,
    waitingComments: commentQueue.filter((c) => c && (c.status === 'waiting' || c.status === 'running')).length,
  };
}

async function aiBridgeFetch(url, token, path, options) {
  const cleanBase = String(url || '').replace(/\/+$/, '');
  const headers = { 'Content-Type': 'application/json', ...(options?.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${cleanBase}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function aiSyncAndPoll() {
  const bridge = await FBP.get(FBP.STORAGE.aiBridge, null);
  if (!bridge?.token || !bridge?.url) return { ok: false, error: 'Not paired' };

  try {
    const snapshot = await buildAiSnapshot();
    const syncRes = await aiBridgeFetch(bridge.url, bridge.token, '/ext/sync', {
      method: 'POST',
      body: JSON.stringify(snapshot),
    });
    if (syncRes.status === 401) {
      await FBP.set(FBP.STORAGE.aiBridge, { ...bridge, token: null, error: 'Pairing expired or unpaired' });
      await chrome.alarms.clear(AI_POLL_ALARM);
      return { ok: false, error: 'Unauthorized' };
    }

    const jobsRes = await aiBridgeFetch(bridge.url, bridge.token, '/ext/jobs', { method: 'GET' });
    const jobs = Array.isArray(jobsRes.data?.jobs) ? jobsRes.data.jobs : [];
    let draftsAdded = 0;

    if (jobs.length) {
      const lists = await FBP.get(FBP.STORAGE.lists, []);
      const drafts = await FBP.get(FBP.STORAGE.aiDrafts, []);
      for (const job of jobs) {
        if (job.type === 'create_draft' && job.payload) {
          const p = job.payload;
          const matchedList = lists.find((l) =>
            (p.listId && l.id === p.listId) ||
            (p.listName && String(l.name || '').toLowerCase() === String(p.listName).toLowerCase())
          );
          const draft = {
            id: FBP.genId('draft'),
            jobId: job.id,
            versions: Array.isArray(p.versions) && p.versions.length ? p.versions : [''],
            listId: matchedList?.id || '',
            listName: matchedList?.name || p.listName || '',
            comments: FBP.normalizeComments(p.comments),
            bgStyle: p.bgStyle || 'none',
            scheduleAt: p.scheduleAt || null,
            createdAt: Date.now(),
          };
          drafts.push(draft);
          draftsAdded++;
          await aiBridgeFetch(bridge.url, bridge.token, `/ext/jobs/${encodeURIComponent(job.id)}/result`, {
            method: 'POST',
            body: JSON.stringify({
              ok: true,
              draftId: draft.id,
              message: matchedList
                ? `Draft queued for review (list: ${matchedList.name})`
                : 'Draft queued for review (select a group list in Chrome)',
            }),
          });
        } else {
          await aiBridgeFetch(bridge.url, bridge.token, `/ext/jobs/${encodeURIComponent(job.id)}/result`, {
            method: 'POST',
            body: JSON.stringify({ ok: false, message: `Unsupported job type: ${job.type}` }),
          });
        }
      }
      await FBP.set(FBP.STORAGE.aiDrafts, drafts);
    }

    await FBP.set(FBP.STORAGE.aiBridge, {
      ...bridge,
      lastSyncAt: Date.now(),
      error: '',
    });
    return { ok: true, draftsAdded };
  } catch (err) {
    const msg = err?.message || 'Could not reach local MCP bridge';
    await FBP.set(FBP.STORAGE.aiBridge, { ...bridge, error: msg });
    return { ok: false, error: msg };
  }
}

async function runPageShareWatcher() {
  const pending = await FBP.get(FBP.STORAGE.pending, null);
  const activeWatch = await FBP.get(FBP.STORAGE.activeWatch, null);
  if ((pending && pending.status === 'running') || (activeWatch && activeWatch.status === 'running')) return;

  const rules = (await FBP.get(FBP.STORAGE.autoShareRules, [])).filter((r) => r && r.enabled && r.pageUrl && r.listId);
  if (!rules.length) return;
  const rule = rules[0];
  const opened = await openBackgroundRunnerWindow(rule.pageUrl);
  await FBP.set(FBP.STORAGE.activeWatch, {
    ruleId: rule.id,
    pageUrl: rule.pageUrl,
    listId: rule.listId,
    shareMode: rule.shareMode === 'copy' ? 'copy' : 'original',
    lastSeenPostUrl: rule.lastSeenPostUrl || '',
    tabId: opened.tabId,
    windowId: opened.windowId,
    ownsWindow: opened.ownsWindow !== false,
    status: 'running',
    startedAt: Date.now(),
  });
}

async function appendHistoryEntry(entry) {
  const h = await FBP.get(FBP.STORAGE.history, []);
  h.push(entry);
  if (h.length > 500) h.splice(0, h.length - 500);
  await FBP.set(FBP.STORAGE.history, h);
}

async function incrementDailyCountBg() {
  const today = FBP.todayKey();
  const cur = await FBP.get(FBP.STORAGE.dailyCount, { date: today, count: 0 });
  const nextCount = cur.date === today ? (Number(cur.count) || 0) + 1 : 1;
  await FBP.set(FBP.STORAGE.dailyCount, { date: today, count: nextCount });
  return nextCount;
}

function chooseVersionForRun(run) {
  const versions = Array.isArray(run.versions) && run.versions.length ? run.versions : [''];
  if (versions.length === 1) return { index: 0, text: FBP.spintax(versions[0]) };
  const candidates = versions.map((_, i) => i).filter((i) => i !== run.lastVersionIndex);
  const chosen = candidates[Math.floor(Math.random() * candidates.length)];
  return { index: chosen, text: FBP.spintax(versions[chosen]) };
}

function chooseMediaForRun(run) {
  const sets = Array.isArray(run.imageSets) ? run.imageSets.filter((s) => s?.items?.length) : [];
  if (sets.length) {
    const candidates = sets.length > 1
      ? sets.map((_, i) => i).filter((i) => i !== run.lastSetIndex)
      : [0];
    const setIndex = candidates[Math.floor(Math.random() * candidates.length)];
    const items = sets[setIndex].items;
    return { items: run.imageMode === 'random' ? [items[Math.floor(Math.random() * items.length)]] : items, setIndex };
  }
  const imgs = Array.isArray(run.images) ? run.images : [];
  if (!imgs.length) return { items: [], setIndex: -1 };
  return {
    items: run.imageMode === 'random' ? [imgs[Math.floor(Math.random() * imgs.length)]] : imgs,
    setIndex: -1,
  };
}

async function handoffFastRunToSafeMode(run, reason) {
  const nextGroup = run.groups[run.index];
  if (!nextGroup) return;

  run.engine = 'safe';
  run.message = `Fast Mode fallback (${reason}) — opening Safe Mode...`;
  run.nextPostAt = null;
  if (Array.isArray(run.groupStates) && run.groupStates[run.index]) {
    run.groupStates[run.index].status = 'running';
    run.groupStates[run.index].note = `Fallback to Safe Mode: ${reason}`;
  }

  let targetTabId = null;
  let runnerWindowId = null;
  let ownsWindow = false;
  if (run.useBgWindow !== false) {
    const opened = await openBackgroundRunnerWindow(nextGroup);
    targetTabId = opened.tabId;
    runnerWindowId = opened.windowId ?? null;
    ownsWindow = opened.ownsWindow !== false && typeof runnerWindowId === 'number';
  } else {
    const created = await chrome.tabs.create({ url: nextGroup, active: true });
    targetTabId = created.id;
  }

  run.tabId = targetTabId;
  run.windowId = runnerWindowId;
  run.ownsWindow = ownsWindow;
  run.updatedAt = Date.now();
  await FBP.set(FBP.STORAGE.pending, run);
  await chrome.alarms.clear(FAST_NEXT_ALARM).catch(() => {});
  await updateKeepAwakeState();
}

async function processFastModeStep(expectedRunId) {
  const run = await FBP.get(FBP.STORAGE.pending, null);
  if (!run || run.status !== 'running' || run.engine !== 'fast') return;
  if (expectedRunId && run.runId !== expectedRunId) return;

  if (run.index >= run.groups.length) {
    const okCount = (run.results || []).filter((r) => r.ok).length;
    run.status = 'done';
    run.nextPostAt = null;
    run.message = `Completed (Fast Mode): ${okCount}/${run.groups.length} posted`;
    run.updatedAt = Date.now();
    await FBP.set(FBP.STORAGE.pending, run);
    await updateKeepAwakeState();
    return;
  }

  const today = FBP.todayKey();
  const dailyObj = await FBP.get(FBP.STORAGE.dailyCount, { date: today, count: 0 });
  const daily = dailyObj.date === today ? (Number(dailyObj.count) || 0) : 0;
  if (run.dailyLimit > 0 && daily >= run.dailyLimit) {
    run.status = 'done';
    run.nextPostAt = null;
    run.message = `Daily limit reached (${daily}/${run.dailyLimit})`;
    run.updatedAt = Date.now();
    await FBP.set(FBP.STORAGE.pending, run);
    await updateKeepAwakeState();
    return;
  }

  const targetUrl = run.groups[run.index];
  const stepLabel = `[${run.index + 1}/${run.groups.length}]`;
  if (Array.isArray(run.groupStates) && run.groupStates[run.index]) {
    run.groupStates[run.index].status = 'running';
    run.groupStates[run.index].note = 'Fast Mode GraphQL request...';
  }
  run.message = `${stepLabel} Fast Mode posting to ${FBP.groupLabel(targetUrl)}...`;
  run.updatedAt = Date.now();
  await FBP.set(FBP.STORAGE.pending, run);

  const version = chooseVersionForRun(run);
  const mediaChoice = chooseMediaForRun(run);
  const fastConfig = {
    ...FBP.DEFAULT_FAST_CONFIG,
    ...(await FBP.get(FBP.STORAGE.fastConfig, {})),
  };

  let fbOrigin = 'https://www.facebook.com';
  try { fbOrigin = new URL(targetUrl).origin; } catch {}

  const res = await FBPFast.publishGroupPostFast({
    groupUrl: targetUrl,
    text: version.text,
    images: mediaChoice.items,
    config: fastConfig,
    origin: fbOrigin,
    postAsName: run.postAsName || '',
    imageSpintax: run.imageSpintax !== false,
    imageSpintaxMirror: Boolean(run.imageSpintaxMirror),
  });

  // Re-read in case user clicked Stop while the request was in flight.
  const latest = await FBP.get(FBP.STORAGE.pending, null);
  if (!latest || latest.status !== 'running' || latest.runId !== run.runId) return;

  if (!res.ok && res.blocked) {
    const entry = {
      group: targetUrl,
      status: 'failed',
      pendingApproval: false,
      commentPosted: false,
      at: Date.now(),
      reason: res.reason,
      versionIndex: version.index,
      textPreview: String(version.text || '').replace(/\s+/g, ' ').trim().slice(0, 240),
    };
    await appendHistoryEntry(entry);
    const strikes = FBP.applyStrike(await FBP.get(FBP.STORAGE.strikes, null), res.reason);
    await FBP.set(FBP.STORAGE.strikes, strikes);
    latest.results.push({ group: targetUrl, ok: false, reason: res.reason, at: entry.at });
    if (Array.isArray(latest.groupStates) && latest.groupStates[latest.index]) {
      latest.groupStates[latest.index].status = 'failed';
      latest.groupStates[latest.index].note = res.reason;
    }
    latest.status = 'stopped';
    latest.nextPostAt = null;
    latest.message = 'Paused: possible Facebook restriction detected (cooldown started)';
    latest.updatedAt = Date.now();
    await FBP.set(FBP.STORAGE.pending, latest);
    await chrome.alarms.clear(FAST_NEXT_ALARM).catch(() => {});
    await updateKeepAwakeState();
    return;
  }

  if (!res.ok && res.fallback && latest.fastFallbackToSafe !== false) {
    await handoffFastRunToSafeMode(latest, res.reason);
    return;
  }

  let commentsQueuedCount = 0;
  const commentList = Array.isArray(latest.comments) ? latest.comments : [];
  if (res.ok && commentList.length && res.permalink) {
    const queue = await FBP.get(FBP.STORAGE.commentQueue, []);
    const now = Date.now();
    commentList.forEach((c, idx) => {
      const delayMs = (Number(c.delayMinutes) || 0) > 0
        ? Number(c.delayMinutes) * 60 * 1000
        : 15000 + idx * 5000;
      queue.push({
        id: FBP.genId('cmt'),
        runId: latest.runId,
        postUrl: res.permalink,
        groupUrl: targetUrl,
        postAsName: latest.postAsName || '',
        text: c.text ? FBP.spintax(c.text) : '',
        image: c.image || null,
        dueAt: now + delayMs,
        slot: idx + 1,
        status: 'waiting',
        createdAt: now,
        note: '',
      });
      commentsQueuedCount++;
    });
    await FBP.set(FBP.STORAGE.commentQueue, queue);
    await syncAlarms();
  }

  const note = res.ok
    ? [
        'Fast Mode posted',
        commentsQueuedCount ? `${commentsQueuedCount} comment(s) queued` : '',
      ].filter(Boolean).join('; ')
    : res.reason;

  const entry = {
    group: targetUrl,
    status: res.ok ? 'ok' : 'failed',
    pendingApproval: false,
    commentPosted: false,
    commentsPostedCount: 0,
    commentsQueuedCount,
    at: Date.now(),
    reason: note,
    versionIndex: version.index,
    textPreview: String(version.text || '').replace(/\s+/g, ' ').trim().slice(0, 240),
  };
  await appendHistoryEntry(entry);
  const newDailyCount = res.ok ? await incrementDailyCountBg() : daily;

  latest.results.push({ group: targetUrl, ok: res.ok, reason: note, at: entry.at });
  if (Array.isArray(latest.groupStates) && latest.groupStates[latest.index]) {
    latest.groupStates[latest.index].status = res.ok ? 'ok' : 'failed';
    latest.groupStates[latest.index].note = note;
  }
  latest.lastVersionIndex = version.index;
  if (mediaChoice.setIndex >= 0) latest.lastSetIndex = mediaChoice.setIndex;
  latest.index++;
  latest.updatedAt = Date.now();

  if (latest.index >= latest.groups.length) {
    const okCount = latest.results.filter((r) => r.ok).length;
    latest.status = 'done';
    latest.nextPostAt = null;
    latest.message = `Completed (Fast Mode): ${okCount}/${latest.groups.length} posted`;
    await FBP.set(FBP.STORAGE.pending, latest);
    await updateKeepAwakeState();
    return;
  }

  const pauseEvery = Number(latest.batchPauseEvery) || 0;
  const isBatchPause = pauseEvery > 0 && latest.index > 0 && latest.index % pauseEvery === 0;
  const delayMs = isBatchPause
    ? FBP.batchPauseMs(latest.batchPauseMin)
    : FBP.randomDelayMs(latest.protection, {
        customMinSec: latest.customMinSec,
        customMaxSec: latest.customMaxSec,
        jitterSec: latest.jitterSec,
        dailyCount: newDailyCount,
      });
  const nextPostAt = Date.now() + delayMs;
  latest.nextPostAt = nextPostAt;
  latest.message = isBatchPause
    ? `Fast Mode batch pause: ${Math.ceil(delayMs / 60000)}m...`
    : `Fast Mode: waiting ${Math.ceil(delayMs / 1000)}s before next group...`;
  await FBP.set(FBP.STORAGE.pending, latest);
  await chrome.alarms.create(FAST_NEXT_ALARM, { when: nextPostAt });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === FAST_NEXT_ALARM) {
    await processFastModeStep();
    return;
  }
  if (alarm.name === SHARE_WATCH_ALARM) {
    await runPageShareWatcher();
    return;
  }
  if (alarm.name === AI_POLL_ALARM) {
    await aiSyncAndPoll();
    return;
  }
  if (alarm.name.startsWith(WAKE_PREFIX)) {
    await updateKeepAwakeState();
    return;
  }
  if (alarm.name.startsWith(CMT_PREFIX)) {
    const id = alarm.name.slice(CMT_PREFIX.length);
    await dispatchQueuedComment(id);
    return;
  }
  if (!alarm.name.startsWith(ALARM_PREFIX)) return;
  const id = alarm.name.slice(ALARM_PREFIX.length);
  const posts = await FBP.get(FBP.STORAGE.posts, []);
  const post = posts.find((p) => String(p.id) === id);
  if (!post || post.status !== 'scheduled') return;

  // Avoid interrupting an active run; defer 5 minutes.
  const pending = await FBP.get(FBP.STORAGE.pending, null);
  if (pending && pending.status === 'running') {
    await chrome.alarms.create(alarm.name, { delayInMinutes: 5 });
    return;
  }

  // Delegate tab/window/Fast Mode selection to startRunFromJob so scheduled runs
  // respect Background Window Safe Mode, Fast Mode, and Page URL targets.
  const res = await startRunFromJob(post);
  if (!res.ok) {
    post.status = 'failed';
    post.lastError = res.error;
  } else {
    post.status = 'running';
    post.lastRunAt = Date.now();
  }

  // Schedule next occurrence if repeating (advance from baseRunAt so jitter doesn't drift).
  if (post.repeat && post.repeat !== 'none') {
    const baseAt = Number(post.baseRunAt) || Number(post.runAt) || Date.now();
    const nextBase = FBP.nextRunAt(baseAt, post.repeat);
    if (nextBase) {
      const nextRunAt = FBP.applyNaturalJitter(nextBase, Boolean(post.naturalStartTime));
      posts.push({
        ...post,
        id: FBP.genId('post'),
        baseRunAt: nextBase,
        runAt: nextRunAt,
        status: 'scheduled',
        alarmed: false,
        lastRunAt: null,
        finishedAt: null,
        summary: '',
        createdAt: Date.now(),
      });
    }
  }

  await FBP.set(FBP.STORAGE.posts, posts);
  await updateKeepAwakeState();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'START_RUN') {
    (async () => {
      try {
        const res = await startRunFromJob(msg.job, msg.tabId);
        sendResponse(res);
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Failed to start run.' });
      }
    })();
    return true;
  }

  if (msg.type === 'STOP_RUN') {
    (async () => {
      const res = await stopActiveRun();
      sendResponse(res);
    })();
    return true;
  }

  if (msg.type === 'CONTENT_READY' && sender.tab) {
    (async () => {
      const pending = await FBP.get(FBP.STORAGE.pending, null);
      const activeComment = await FBP.get(FBP.STORAGE.activeComment, null);
      const activeWatch = await FBP.get(FBP.STORAGE.activeWatch, null);
      const shouldResume = Boolean(
        pending &&
        pending.status === 'running' &&
        (pending.tabId === sender.tab.id || !pending.tabId)
      );
      const shouldRunComment = Boolean(
        !shouldResume &&
        activeComment &&
        activeComment.status === 'running' &&
        (activeComment.tabId === sender.tab.id || !activeComment.tabId)
      );
      const shouldRunWatch = Boolean(
        !shouldResume &&
        !shouldRunComment &&
        activeWatch &&
        activeWatch.status === 'running' &&
        activeWatch.tabId === sender.tab.id
      );
      sendResponse({
        ok: true,
        shouldResume,
        shouldRunComment,
        shouldRunWatch,
        runId: pending?.runId || null,
      });
    })();
    return true;
  }

  if (msg.type === 'GROUP_TYPE_DETECTED') {
    (async () => {
      const norm = FBP.normalizeGroupUrl(msg.groupUrl);
      if (norm && (msg.groupType === 'buy_sell' || msg.groupType === 'standard')) {
        const meta = await FBP.get(FBP.STORAGE.groupMeta, {});
        meta[norm] = { type: msg.groupType, checkedAt: Date.now() };
        await FBP.set(FBP.STORAGE.groupMeta, meta);
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'WATCH_RESULT') {
    (async () => {
      const watch = await FBP.get(FBP.STORAGE.activeWatch, null);
      await FBP.set(FBP.STORAGE.activeWatch, null);
      if (watch?.ownsWindow && watch.windowId) scheduleCloseWindow(watch.windowId, 1500);
      if (watch && msg.latestPostUrl) {
        const rules = await FBP.get(FBP.STORAGE.autoShareRules, []);
        const rule = rules.find((r) => r.id === watch.ruleId);
        if (rule) {
          const isNew = rule.lastSeenPostUrl && rule.lastSeenPostUrl !== msg.latestPostUrl;
          rule.lastSeenPostUrl = msg.latestPostUrl;
          rule.lastCheckedAt = Date.now();
          await FBP.set(FBP.STORAGE.autoShareRules, rules);
          if (isNew) {
            const lists = await FBP.get(FBP.STORAGE.lists, []);
            const targetList = lists.find((l) => l.id === rule.listId);
            if (targetList?.groups?.length) {
              await startRunFromJob({
                id: FBP.genId('share'),
                runType: 'share',
                shareSourceUrl: msg.latestPostUrl,
                shareMode: rule.shareMode || 'original',
                groups: targetList.groups,
                text: rule.caption || '',
                protection: 'balanced',
              });
            }
          }
        }
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'QUEUE_COMMENTS') {
    (async () => {
      const incoming = Array.isArray(msg.items) ? msg.items : [];
      if (incoming.length) {
        const queue = await FBP.get(FBP.STORAGE.commentQueue, []);
        for (const item of incoming) {
          queue.push({
            id: FBP.genId('cq'),
            runId: item.runId || '',
            postUrl: item.postUrl,
            groupUrl: item.groupUrl,
            postAsName: item.postAsName || '',
            text: String(item.text || '').trim(),
            image: item.image || null,
            dueAt: Number(item.dueAt) || Date.now() + 60000,
            delayMinutes: Number(item.delayMinutes) || 15,
            slot: Number(item.slot) || 1,
            status: 'waiting',
            note: '',
            createdAt: Date.now(),
          });
        }
        await FBP.set(FBP.STORAGE.commentQueue, queue);
      }
      sendResponse({ ok: true, queued: incoming.length });
    })();
    return true;
  }

  if (msg.type === 'CANCEL_WAITING_COMMENTS') {
    (async () => {
      const res = await cancelWaitingComments(msg.runId);
      sendResponse(res);
    })();
    return true;
  }

  if (msg.type === 'CANCEL_COMMENT') {
    (async () => {
      const queue = await FBP.get(FBP.STORAGE.commentQueue, []);
      const found = queue.find((c) => c && c.id === msg.id);
      if (found && found.status === 'waiting') {
        found.status = 'cancelled';
        found.note = 'Cancelled';
        await FBP.set(FBP.STORAGE.commentQueue, queue);
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'COMMENT_DONE') {
    (async () => {
      const activeComment = await FBP.get(FBP.STORAGE.activeComment, null);
      const queue = await FBP.get(FBP.STORAGE.commentQueue, []);
      const found = queue.find((c) => c && c.id === msg.id);
      if (found) {
        found.status = msg.ok ? 'done' : 'failed';
        found.note = msg.note || (msg.ok ? 'Comment posted' : 'Failed');
        found.image = null; // Free stored image bytes after comment completes.
        found.finishedAt = Date.now();
        await FBP.set(FBP.STORAGE.commentQueue, queue);
      }
      await FBP.set(FBP.STORAGE.activeComment, null);
      if (activeComment?.ownsWindow && activeComment.windowId) {
        scheduleCloseWindow(activeComment.windowId, 2000);
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'OPEN_OPTIONS') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'AI_PAIR') {
    (async () => {
      try {
        const url = String(msg.url || 'http://127.0.0.1:4789').trim().replace(/\/+$/, '');
        const code = String(msg.code || '').trim().toUpperCase();
        if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(url)) {
          sendResponse({ ok: false, error: 'Local bridge URL must be http://127.0.0.1:<port> or http://localhost:<port>.' });
          return;
        }
        const pairRes = await aiBridgeFetch(url, null, '/ext/pair', {
          method: 'POST',
          body: JSON.stringify({ code }),
        });
        if (!pairRes.ok || !pairRes.data?.token) {
          sendResponse({ ok: false, error: pairRes.data?.error || 'Pairing failed.' });
          return;
        }
        await FBP.set(FBP.STORAGE.aiBridge, {
          url,
          token: pairRes.data.token,
          pairedAt: pairRes.data.pairedAt || Date.now(),
          lastSyncAt: null,
          error: '',
        });
        await chrome.alarms.create(AI_POLL_ALARM, { periodInMinutes: 0.5 });
        await aiSyncAndPoll();
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Could not reach bridge server.' });
      }
    })();
    return true;
  }

  if (msg.type === 'AI_UNPAIR') {
    (async () => {
      const bridge = await FBP.get(FBP.STORAGE.aiBridge, null);
      if (bridge?.token && bridge?.url) {
        await aiBridgeFetch(bridge.url, bridge.token, '/ext/unpair', { method: 'POST' }).catch(() => {});
      }
      await chrome.alarms.clear(AI_POLL_ALARM);
      await FBP.set(FBP.STORAGE.aiBridge, null);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'AI_SYNC_NOW') {
    (async () => {
      const res = await aiSyncAndPoll();
      sendResponse(res);
    })();
    return true;
  }

  if (msg.type === 'FAST_TEST_SESSION') {
    (async () => {
      try {
        const res = await FBPFast.testSession(msg.origin || 'https://www.facebook.com');
        sendResponse(res);
      } catch (err) {
        sendResponse({ ok: false, reason: err?.message || 'Fast Mode session check failed.' });
      }
    })();
    return true;
  }

  if (msg.type === 'RECORD_STRIKE') {
    (async () => {
      const current = await FBP.get(FBP.STORAGE.strikes, null);
      const next = FBP.applyStrike(current, msg.reason || 'Possible Facebook restriction');
      await FBP.set(FBP.STORAGE.strikes, next);
      sendResponse({ ok: true, strikes: FBP.getStrikeState(next) });
    })();
    return true;
  }

  if (msg.type === 'RESET_STRIKES') {
    (async () => {
      const cleared = { count: 0, lastAt: 0, cooldownUntil: 0, lastReason: '', history: [] };
      await FBP.set(FBP.STORAGE.strikes, cleared);
      sendResponse({ ok: true, strikes: FBP.getStrikeState(cleared) });
    })();
    return true;
  }

  if (msg.type === 'MARK_JOB_DONE') {
    (async () => {
      const pending = await FBP.get(FBP.STORAGE.pending, null);
      const posts = await FBP.get(FBP.STORAGE.posts, []);
      const post = posts.find((p) => String(p.id) === String(msg.runId));
      if (post) {
        post.status = msg.status || 'done';
        post.summary = msg.summary || '';
        post.finishedAt = Date.now();
        await FBP.set(FBP.STORAGE.posts, posts);
      }
      if (pending?.ownsWindow && pending.windowId) {
        scheduleCloseWindow(pending.windowId, 2500);
      }
      sendResponse({ ok: true });
    })();
    return true;
  }
});
