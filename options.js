/* FB Poster options page script (external file for MV3 CSP compliance). */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const protectionEl = $('protection');
  const dailyLimitEl = $('daily-limit');
  const customMinEl = $('custom-min-sec');
  const customMaxEl = $('custom-max-sec');
  const jitterEl = $('jitter-sec');
  const batchEveryEl = $('batch-pause-every');
  const batchMinEl = $('batch-pause-min');
  const shuffleEl = $('shuffle-groups');
  const bgWindowEl = $('background-window');
  const naturalStartEl = $('natural-start');
  const retryOnceEl = $('retry-once');
  const imageSpintaxEl = $('image-spintax');
  const imageSpintaxMirrorEl = $('image-spintax-mirror');
  const settingsStatus = $('settings-status');

  const groupsEl = $('groups');
  const groupsMeta = $('groups-meta');
  const groupsStatus = $('groups-status');

  const historyEl = $('history');
  const historyStatus = $('history-status');

  const strikeStatusEl = $('strike-status');
  const strikeFlashEl = $('strike-flash');
  const resetStrikesBtn = $('reset-strikes');

  const postingModeEl = $('posting-mode');
  const fastFriendlyNameEl = $('fast-friendly-name');
  const fastDocIdEl = $('fast-doc-id');
  const fastTemplateEl = $('fast-variables-template');
  const fastFallbackEl = $('fast-fallback-safe');
  const fastStatusEl = $('fast-status');

  function renderStrikes(raw) {
    const st = FBP.getStrikeState(raw);
    if (st.activeCooldown) {
      strikeStatusEl.textContent = `Cooldown active: Strike #${st.count}, ${st.remainingLabel} remaining. Last reason: ${st.lastReason || 'Restriction detected'}`;
      resetStrikesBtn.disabled = false;
    } else if (st.count > 0) {
      strikeStatusEl.textContent = `Cooldown ended (${st.count} past strike${st.count === 1 ? '' : 's'}). Next strike cooldown: ${st.nextCooldownHours}h.`;
      resetStrikesBtn.disabled = false;
    } else {
      strikeStatusEl.textContent = `Clear (0 strikes). Next strike cooldown: ${st.nextCooldownHours}h.`;
      resetStrikesBtn.disabled = true;
    }
  }

  function flash(el, text, isErr = false) {
    el.textContent = text;
    el.classList.toggle('is-err', isErr);
    setTimeout(() => { el.textContent = ''; }, 3000);
  }

  function renderHistory(entries) {
    const removeBtn = $('remove-failing');
    const failing = FBP.findFailingGroups(entries);
    removeBtn.disabled = failing.length === 0;
    removeBtn.textContent = failing.length ? `Remove failing groups (${failing.length})` : 'Remove failing groups';

    historyEl.innerHTML = '';
    if (!entries.length) {
      historyEl.textContent = 'No history yet.';
      return;
    }

    entries.slice().reverse().forEach((e) => {
      const div = document.createElement('div');
      div.className = e.status === 'ok' ? 'ok' : 'err';
      const stamp = new Date(e.at).toLocaleString();
      const note = e.reason ? ` - ${FBP.friendlyReason(e.reason)}` : '';
      const cmt = e.commentPosted ? ' [cmt]' : '';
      div.textContent = `${stamp}  ${String(e.status || '').toUpperCase()}${cmt}  ${e.group}${note}`;
      historyEl.appendChild(div);
    });
  }

  async function load() {
    const settings = { ...FBP.DEFAULT_SETTINGS, ...(await FBP.get(FBP.STORAGE.settings, {})) };
    protectionEl.value = FBP.PROTECTION[settings.protection] ? settings.protection : 'balanced';
    dailyLimitEl.value = String(settings.dailyLimit ?? 25);
    customMinEl.value = String(settings.customMinSec ?? 30);
    customMaxEl.value = String(settings.customMaxSec ?? 120);
    jitterEl.value = String(settings.jitterSec ?? 15);
    batchEveryEl.value = String(settings.batchPauseEvery ?? 5);
    batchMinEl.value = String(settings.batchPauseMin ?? 2);
    shuffleEl.checked = Boolean(settings.shuffleGroups);
    bgWindowEl.checked = settings.backgroundWindow !== false;
    naturalStartEl.checked = settings.naturalStartTime !== false;
    retryOnceEl.checked = settings.retryOnce !== false;
    imageSpintaxEl.checked = settings.imageSpintax !== false;
    imageSpintaxMirrorEl.checked = Boolean(settings.imageSpintaxMirror);

    const groups = await FBP.get(FBP.STORAGE.groups, []);
    groupsEl.value = groups.join('\n');
    groupsMeta.textContent = `${groups.length} group(s) saved. Loaded into the side panel automatically.`;

    const history = await FBP.get(FBP.STORAGE.history, []);
    renderHistory(history);

    renderStrikes(await FBP.get(FBP.STORAGE.strikes, null));

    const fastCfg = { ...FBP.DEFAULT_FAST_CONFIG, ...(await FBP.get(FBP.STORAGE.fastConfig, {})) };
    postingModeEl.value = settings.postingMode === 'fast' ? 'fast' : 'safe';
    fastFriendlyNameEl.value = fastCfg.friendlyName || 'ComposerStoryCreateMutation';
    fastDocIdEl.value = fastCfg.docId || '';
    fastTemplateEl.value = fastCfg.variablesTemplate || '';
    fastFallbackEl.checked = settings.fastFallbackToSafe !== false;
  }

  $('save-settings').addEventListener('click', async () => {
    const minSec = Math.max(10, Math.min(300, Number(customMinEl.value) || 30));
    const maxSec = Math.max(minSec, Math.min(300, Number(customMaxEl.value) || 120));
    const next = {
      protection: FBP.PROTECTION[protectionEl.value] ? protectionEl.value : 'balanced',
      dailyLimit: Math.max(0, Math.min(500, Number(dailyLimitEl.value) || 0)),
      customMinSec: minSec,
      customMaxSec: maxSec,
      jitterSec: Math.max(0, Math.min(60, Number(jitterEl.value) || 0)),
      batchPauseEvery: Math.max(0, Math.min(50, Number(batchEveryEl.value) || 0)),
      batchPauseMin: Math.max(1, Math.min(15, Number(batchMinEl.value) || 2)),
      shuffleGroups: shuffleEl.checked,
      backgroundWindow: bgWindowEl.checked,
      naturalStartTime: naturalStartEl.checked,
      retryOnce: retryOnceEl.checked,
      postingMode: postingModeEl.value === 'fast' ? 'fast' : 'safe',
      fastFallbackToSafe: fastFallbackEl.checked,
      imageSpintax: imageSpintaxEl.checked,
      imageSpintaxMirror: imageSpintaxMirrorEl.checked,
    };
    customMinEl.value = String(minSec);
    customMaxEl.value = String(maxSec);
    await FBP.set(FBP.STORAGE.settings, next);
    flash(settingsStatus, 'Saved');
  });

  $('remove-failing').addEventListener('click', async () => {
    const all = await FBP.get(FBP.STORAGE.history, []);
    const failing = FBP.findFailingGroups(all);
    if (!failing.length) return;
    const badSet = new Set(failing.map((f) => f.group));
    const groups = (await FBP.get(FBP.STORAGE.groups, [])).filter((g) => !badSet.has(FBP.normalizeGroupUrl(g)));
    await FBP.set(FBP.STORAGE.groups, groups);
    const lists = (await FBP.get(FBP.STORAGE.lists, [])).map((l) => ({
      ...l,
      groups: (l.groups || []).filter((g) => !badSet.has(FBP.normalizeGroupUrl(g))),
    }));
    await FBP.set(FBP.STORAGE.lists, lists);
    groupsEl.value = groups.join('\n');
    groupsMeta.textContent = `${groups.length} group(s) saved.`;
    renderHistory(all);
    flash(historyStatus, `Removed ${failing.length} failing group(s)`);
  });

  $('save-groups').addEventListener('click', async () => {
    const { valid, invalid } = FBP.parseGroupList(groupsEl.value);
    await FBP.set(FBP.STORAGE.groups, valid);
    groupsEl.value = valid.join('\n');
    groupsMeta.textContent = invalid.length
      ? `${valid.length} saved (${invalid.length} invalid ignored).`
      : `${valid.length} group(s) saved.`;
    flash(groupsStatus, valid.length ? 'Saved' : 'Cleared');
  });

  $('export-history').addEventListener('click', async () => {
    const all = await FBP.get(FBP.STORAGE.history, []);
    if (!all.length) {
      flash(historyStatus, 'Nothing to export', true);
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
    flash(historyStatus, 'CSV exported');
  });

  $('clear-history').addEventListener('click', async () => {
    await FBP.set(FBP.STORAGE.history, []);
    renderHistory([]);
    flash(historyStatus, 'Cleared');
  });

  $('save-fast-config').addEventListener('click', async () => {
    const tpl = fastTemplateEl.value.trim();
    if (tpl) {
      try {
        // Test parse using dummy substitutions so broken JSON is caught before saving.
        const probe = tpl
          .replace(/\{\{GROUP_ID\}\}/g, '12345')
          .replace(/\{\{ACTOR_ID\}\}/g, '67890')
          .replace(/\{\{UUID\}\}/g, '00000000-0000-0000-0000-000000000000')
          .replace(/\{\{MESSAGE\}\}/g, 'test')
          .replace(/"\{\{PHOTO_IDS\}\}"/g, '[]')
          .replace(/\{\{PHOTO_IDS\}\}/g, '[]');
        JSON.parse(probe);
      } catch (err) {
        flash(fastStatusEl, `Invalid template JSON: ${err.message}`, true);
        return;
      }
    }
    const existingSettings = { ...FBP.DEFAULT_SETTINGS, ...(await FBP.get(FBP.STORAGE.settings, {})) };
    await FBP.set(FBP.STORAGE.settings, {
      ...existingSettings,
      postingMode: postingModeEl.value === 'fast' ? 'fast' : 'safe',
      fastFallbackToSafe: fastFallbackEl.checked,
    });
    await FBP.set(FBP.STORAGE.fastConfig, {
      docId: fastDocIdEl.value.trim(),
      friendlyName: fastFriendlyNameEl.value.trim() || 'ComposerStoryCreateMutation',
      variablesTemplate: tpl,
    });
    flash(fastStatusEl, 'Fast Mode settings saved');
  });

  $('test-fast-session').addEventListener('click', async () => {
    fastStatusEl.textContent = 'Checking session...';
    fastStatusEl.classList.remove('is-err');
    try {
      const res = await chrome.runtime.sendMessage({ type: 'FAST_TEST_SESSION' });
      if (res?.ok) {
        flash(fastStatusEl, `OK — actorID ${res.actorId}, token ${res.tokenPreview}, jazoest ${res.jazoest}, lsd ${res.hasLsd ? 'yes' : 'no'}`);
      } else {
        flash(fastStatusEl, res?.reason || 'Could not read Facebook session', true);
      }
    } catch (err) {
      flash(fastStatusEl, err?.message || 'Could not reach background worker', true);
    }
  });

  $('record-strike').addEventListener('click', async () => {
    const next = FBP.applyStrike(await FBP.get(FBP.STORAGE.strikes, null), 'Manual strike recorded');
    await FBP.set(FBP.STORAGE.strikes, next);
    renderStrikes(next);
    flash(strikeFlashEl, `Strike #${next.count} recorded`, true);
  });

  resetStrikesBtn.addEventListener('click', async () => {
    const cleared = { count: 0, lastAt: 0, cooldownUntil: 0, lastReason: '', history: [] };
    await FBP.set(FBP.STORAGE.strikes, cleared);
    renderStrikes(cleared);
    flash(strikeFlashEl, 'Cooldown reset');
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (changes[FBP.STORAGE.history]) renderHistory(changes[FBP.STORAGE.history].newValue || []);
    if (changes[FBP.STORAGE.strikes]) renderStrikes(changes[FBP.STORAGE.strikes].newValue || null);
  });

  load();
})();
