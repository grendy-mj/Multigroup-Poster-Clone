/* FB Poster MV3 background service worker.
   Keeps no mutable state in globals; persists everything in chrome.storage.local
   and uses chrome.alarms for scheduled and repeating runs. */
importScripts('shared.js');

const ALARM_PREFIX = 'fbp-post-';
const WAKE_PREFIX = 'fbp-wake-';
const CMT_PREFIX = 'fbp-cmt-';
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
    FBP.STORAGE.posts,
    FBP.STORAGE.history,
    FBP.STORAGE.commentQueue,
    FBP.STORAGE.templates,
    FBP.STORAGE.wordSets,
    FBP.STORAGE.imageSets,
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
  await syncAlarms();
});

chrome.runtime.onStartup.addListener(async () => {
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
    if (
      (alarm.name.startsWith(ALARM_PREFIX) ||
        alarm.name.startsWith(WAKE_PREFIX) ||
        alarm.name.startsWith(CMT_PREFIX)) &&
      !desiredNames.has(alarm.name)
    ) {
      await chrome.alarms.clear(alarm.name);
    }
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
  if (changes[FBP.STORAGE.posts] || changes[FBP.STORAGE.commentQueue]) {
    syncAlarms().catch((err) => console.warn('FB Poster: syncAlarms error:', err));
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
  const groups = (Array.isArray(job.groups) ? job.groups : [])
    .map((g) => FBP.normalizeGroupUrl(g))
    .filter(Boolean);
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

  if (!groups.length || (!versions.length && !images.length && !selectedImageSets.length)) {
    return { ok: false, error: 'Add post text, media, or an Image Set, plus at least one valid Facebook group URL.' };
  }

  const settings = {
    ...FBP.DEFAULT_SETTINGS,
    ...(await FBP.get(FBP.STORAGE.settings, {})),
  };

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

  if (!targetTabId) {
    if (useBgWindow) {
      const opened = await openBackgroundRunnerWindow(orderedGroups[0]);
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
        const created = await chrome.tabs.create({ url: orderedGroups[0], active: true });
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

chrome.alarms.onAlarm.addListener(async (alarm) => {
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

  const fbTabs = await chrome.tabs.query({ url: FBP.FB_URL_PATTERNS });
  if (!fbTabs.length) {
    // Open the first group directly so scheduled posts can proceed if Chrome is open.
    const firstGroup = FBP.normalizeGroupUrl((post.groups || [])[0]);
    if (!firstGroup) {
      post.status = 'failed';
      post.lastError = 'No valid group URL';
      await FBP.set(FBP.STORAGE.posts, posts);
      return;
    }
    const created = await chrome.tabs.create({ url: firstGroup, active: true });
    const res = await startRunFromJob(post, created.id);
    if (!res.ok) {
      post.status = 'failed';
      post.lastError = res.error;
    } else {
      post.status = 'running';
      post.lastRunAt = Date.now();
    }
  } else {
    const res = await startRunFromJob(post, fbTabs[0].id);
    if (!res.ok) {
      post.status = 'failed';
      post.lastError = res.error;
    } else {
      post.status = 'running';
      post.lastRunAt = Date.now();
    }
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
      sendResponse({
        ok: true,
        shouldResume,
        shouldRunComment,
        runId: pending?.runId || null,
      });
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
