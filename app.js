import { DRIVE_SCOPE, driveQueueSync } from './sync.mjs';
import { dashboard, draftEditBlock, easternClock, localVideoPreview, nextDailyRelease, releaseAt, videoPageLink } from './dashboard.mjs?v=46';
import { CHUNK, clipKey, titleFor, nextOffset, metadataFor, canReorder, canMovePending, movePending, reorderPending, assignReleaseSlots, fileDate } from './queue.mjs?v=34';

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(node => [node.id, node]));
const queuePreview = localVideoPreview(ui.queuePreviewPlayer, ui.queuePreviewStatus);
ui.queuePreviewDialog.addEventListener('close', queuePreview.clear);
const fileMap = new Map();
const selectedClips = new Set();
let completed = {};
const verifiedUploads = new Map();
let lastScheduledReleases = {};
let recentUploads = {};
const uploadWindow = 24 * 60 * 60 * 1000;
const pacificClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const resetDisplay = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});
const database = indexedDB.open('shorts-queue', 1);
database.onupgradeneeded = () => database.result.createObjectStore('workspace');
const db = new Promise((resolve, reject) => {
  database.onsuccess = () => resolve(database.result);
  database.onerror = () => reject(database.error);
});
let clips = [];
let channel;
let accessToken;
let tokenExpiry = 0;
let expiryTimer;
let lastYouTubeRequest = 0;
let checkingConnection = false;
let running = false;
let paused = false;
let activeClip;
let batch;
let reviewedBatch;
let remembered;
let connecting = false;
let chooseAccountOnReconnect = false;
let writingQueue = false;
let needsQueueRefresh = false;
let refreshTimer;
const queueEventKey = 'shorts-queue-change';
const sessionKey = 'shorts-queue-oauth-session';
const batchSettingsKey = 'shorts-queue-batch-settings';
const folderKey = 'shorts-queue-batch-folder';
const batchFields = [ui.template, ui.mode, ui.first, ui.interval, ui.audience, ui.description];
const canRememberFolder = typeof window.showDirectoryPicker === 'function';
let savedFolder;
let loadingFolder = false;
const queueEvents = typeof BroadcastChannel === 'function' ? new BroadcastChannel(queueEventKey) : null;
const deviceKey = 'shorts-queue-device';
const deviceId = localStorage.getItem(deviceKey) || crypto.randomUUID();
localStorage.setItem(deviceKey, deviceId);
const deviceSync = driveQueueSync({
  currentChannel: () => channel,
  readQueue: async () => {
    const stored = await load();
    const entries = Array.isArray(stored) ? stored : stored?.clips || [];
    return entries.filter(clip => !clip.channelId || clip.channelId === channel?.id);
  },
  device: deviceId,
  request: async (url, options) => {
    const response = await googleFetch(url, options);
    if (!response.ok) throw await responseError(response);
    return response.json();
  },
  show: showDeviceQueues,
  status: text => { ui.deviceStatus.textContent = text; },
});

const { render: renderDashboard, afterConnect: showConnectedView } = dashboard(ui, {
  currentClips: () => clips,
  currentChannel: () => channel,
  uploadState: batchStatus,
  onMissingVideo: id => {
    if (clips.some(clip => clip.videoId === id) || Object.values(completed).some(record => (record.videoId || record) === id)) {
      void exclusive(() => verifySavedUploads(id)).catch(() => {});
    }
  },
  originalVideoFile: id => {
    const key = clips.find(clip => clip.videoId === id)?.key
      || Object.keys(completed).find(key => (completed[key]?.videoId || completed[key]) === id);
    return fileMap.get(key);
  },
  saveBulkEdits: saveBulkEdits,
  authorizeVideoEditing: async () => {
    if (running || connecting) throw new Error('Wait for the current activity to finish, then try again.');
    await connect(false, true);
    if (!channel?.canEditVideos) throw new Error('Allow video editing access in the Google permission screen.');
  },
  request: async (url, options) => {
    const response = await googleFetch(url, options);
    if (!response.ok) throw await responseError(response);
    return response.json();
  },
});

function message(text) { ui.status.textContent = text; }

const clipDate = clip => clip.date?.at ?? JSON.parse(clip.key)[2] ?? 0;
const compareClipPaths = (a, b) => a.path.localeCompare(b.path, undefined, { numeric: true });
const compareOldest = (a, b) => clipDate(a) - clipDate(b) || compareClipPaths(a, b);

async function storage(mode, operation) {
  const transaction = (await db).transaction('workspace', mode);
  const request = operation(transaction.objectStore('workspace'));
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

const load = () => storage('readonly', store => store.get('queue'));
async function save(nextClips = clips, nextCompleted = completed, nextUploads = recentUploads, adjustedReleases) {
  const releases = { ...(adjustedReleases || lastScheduledReleases) };
  for (const clip of adjustedReleases ? nextClips : clips) {
    const release = Date.parse(clip.release);
    if (clip.videoId && clip.channelId && release > (releases[clip.channelId] || 0)) {
      releases[clip.channelId] = release;
    }
  }
  try {
    await storage('readwrite', store => store.put({
      clips: nextClips, completed: nextCompleted, lastScheduledReleases: releases, recentUploads: nextUploads, batch,
    }, 'queue'));
  } catch (error) {
    throw new QueueWriteError('Could not save queue progress in this browser. Check available storage before resuming.', { cause: error });
  }
  clips = nextClips;
  completed = nextCompleted;
  lastScheduledReleases = releases;
  recentUploads = nextUploads;
  if (queueEvents) queueEvents.postMessage('changed');
  else localStorage.setItem(queueEventKey, crypto.randomUUID());
  deviceSync.schedule();
}

async function saveBulkEdits(drafts, remote, channelId, knownReleases) {
  if (running) throw new Error('Finish or pause the active upload before editing the queue.');
  return exclusive(async () => {
    const draftsByKey = new Map(drafts.map(item => [item.clipKey, item]));
    const remoteById = new Map(remote.map(item => [item.id, item]));
    for (const item of drafts) {
      const clip = clips.find(clip => clip.key === item.clipKey);
      if (!clip || draftEditBlock(clip) ||
          ('title' in item.patch && clip.title !== item.title) ||
          ('description' in item.patch && (clip.description || '') !== (item.description || '')) ||
          (item.patch.release && (Date.parse(clip.release) !== Date.parse(item.at) || Date.parse(item.patch.release) <= Date.now()))) {
        throw new Error('A selected local draft changed or started uploading. Refresh and select it again.');
      }
    }
    const nextClips = clips.map(clip => {
      const item = clip.videoId ? remoteById.get(clip.videoId) : draftsByKey.get(clip.key);
      return item && (!clip.videoId || !clip.channelId || clip.channelId === channelId) ? { ...clip, ...item.patch } : clip;
    });
    const nextCompleted = { ...completed };
    for (const [key, record] of Object.entries(nextCompleted)) {
      const item = remoteById.get(typeof record === 'string' ? record : record.videoId);
      if (item && (!record.channelId || record.channelId === channelId)) {
        nextCompleted[key] = { ...(typeof record === 'string' ? { videoId: record } : record), ...item.patch };
      }
    }
    const releases = { ...lastScheduledReleases };
    const shifted = remote.filter(item => item.patch.release);
    if (shifted.length && channelId) {
      const previous = releases[channelId] || 0;
      const changedLatest = shifted.some(item => Date.parse(item.at) === previous);
      releases[channelId] = Math.max(changedLatest ? 0 : previous, ...knownReleases.map(at => Date.parse(at) || 0),
        ...shifted.map(item => Date.parse(item.patch.release)));
    }
    await save(nextClips, nextCompleted, recentUploads, releases);
  });
}

function matchingClips() {
  const terms = ui.queueSearch.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return clips.filter(clip => {
    if (ui.queueFilter.value === 'history' && !clip.videoId) return false;
    if (ui.queueFilter.value === 'pending' && (clip.videoId || clip.note || clipIssue(clip))) return false;
    if (ui.queueFilter.value === 'attention' && !clip.note && !clipIssue(clip) && !(clip.videoId && !isUploadVerified(clip))) return false;
    const searchable = (clip.path + ' ' + clip.title).toLowerCase();
    return terms.every(term => searchable.includes(term));
  });
}

function renderQueueSelection(visible = matchingClips(), pending = clips.filter(canReorder)) {
  const count = selectedClips.size;
  const visibleCount = visible.filter(clip => selectedClips.has(clip.key)).length;
  const outsideSearch = count - visibleCount;
  ui.selectionCount.textContent = count + ' selected' + (outsideSearch ? ' · ' + outsideSearch + ' outside search' : '');
  ui.selectAllClips.checked = visible.length > 0 && visibleCount === visible.length;
  ui.selectAllClips.indeterminate = visibleCount > 0 && visibleCount < visible.length;
  ui.selectAllClips.disabled = running || !visible.length;
  ui.deleteAllClips.disabled = running || !clips.length;
  ui.deleteSelectedClips.disabled = running || !count;
  ui.moveSelectedUp.disabled = running || !canMovePending(pending, selectedClips, -1);
  ui.moveSelectedDown.disabled = running || !canMovePending(pending, selectedClips, 1);
  ui.reviewSelected.disabled = !batch && !count;
  renderBatchReview();
}

async function moveClips(keys, direction) {
  const order = movePending(clips, keys, direction);
  if (order === clips) {
    message('The selected pending clips are already at that end of the queue.');
    return;
  }
  await save(alignQueueReleases(order));
  message('Upload order and release dates saved.');
}

function latestUploadedRelease() {
  const channelId = channel?.id || remembered?.id;
  return clips.reduce((latest, clip) => clip.videoId && clip.channelId === channelId
    ? Math.max(latest, Date.parse(clip.release) || 0) : latest, lastScheduledReleases[channelId] || 0);
}

function alignQueueReleases(order) {
  const cutoff = Math.max(Date.now(), latestUploadedRelease());
  return assignReleaseSlots(order, slots => {
    const start = slots.findIndex(release => Date.parse(release) > cutoff);
    if (start < 0 || start === slots.length - 1) return slots;
    const interval = Number(ui.interval.value);
    if (!Number.isSafeInteger(interval) || interval < 1) throw new Error('Set a whole number of hours between releases in Batch options.');
    const first = easternClock(slots[start]);
    return slots.map((release, index) => index <= start ? release : releaseAt(first, interval, index - start));
  });
}

async function deleteClips(entries) {
  if (!entries.length) return;
  const keys = new Set(entries.map(clip => clip.key));
  const nextCompleted = { ...completed };
  for (const clip of entries) {
    if (clip.videoId) {
      const { videoId, channelId, uploadedAt, review } = clip;
      nextCompleted[clip.key] = { videoId, channelId, uploadedAt, review };
    } else if (clip.finalSent || clip.review) {
      const { key, path, name, size, date, title, description, kids, release, channelId, finalSent, session, offset, review } = clip;
      nextCompleted[key] = { key, path, name, size, date, title, description, kids, release, channelId, finalSent, session, offset,
        review };
    }
  }
  if (batch) {
    batch = { ...batch, keys: batch.keys.filter(key => !keys.has(key)) };
    if (!batch.keys.length) batch = undefined;
  }
  await save(clips.filter(clip => !keys.has(clip.key)), nextCompleted);
  for (const clip of entries) {
    selectedClips.delete(clip.key);
    if (!clip.videoId) fileMap.delete(clip.key);
  }
}

function requestQueueRefresh() {
  needsQueueRefresh = true;
  if (refreshTimer !== undefined) return;
  refreshTimer = setTimeout(async () => {
    refreshTimer = undefined;
    if (writingQueue || ui.queue.contains(document.activeElement)) return;
    if (!needsQueueRefresh) return;
    needsQueueRefresh = false;
    try {
      const state = await load();
      if (writingQueue) return requestQueueRefresh();
      applyStoredQueue(state);
      render();
      ui.tabSyncStatus.textContent = 'Queue updated from shared browser storage.';
    } catch (error) {
      ui.tabSyncStatus.textContent = error.message;
    }
  }, 100);
}

if (queueEvents) queueEvents.onmessage = requestQueueRefresh;
window.addEventListener('storage', event => {
  if (event.key === queueEventKey) requestQueueRefresh();
});
window.addEventListener('focus', requestQueueRefresh);
ui.queue.addEventListener('focusout', () => {
  if (needsQueueRefresh) requestQueueRefresh();
});

function showDeviceQueues(queues) {
  ui.deviceQueues.replaceChildren();
  for (const snapshot of queues) {
    const card = document.createElement('article');
    card.className = 'comment';
    const heading = document.createElement('h3');
    heading.textContent = 'Device ' + String(snapshot.device).slice(0, 8);
    const time = document.createElement('p');
    time.textContent = 'Last synced ' + new Date(snapshot.updatedAt).toLocaleString();
    const list = document.createElement('ul');
    list.className = 'dashboard-list';
    for (const clip of snapshot.clips) {
      const row = document.createElement('li');
      const release = clip.release ? ' · ' + new Date(clip.release).toLocaleString() : '';
      const progress = clip.state === 'Started' && clip.size ? ' · ' + Math.round(100 * clip.offset / clip.size) + '%' : '';
      row.textContent = clip.title + ' · ' + clip.state + progress + release;
      list.append(row);
    }
    if (!list.children.length) {
      const empty = document.createElement('li');
      empty.textContent = 'Queue is empty.';
      list.append(empty);
    }
    card.append(heading, time, list);
    ui.deviceQueues.append(card);
  }
}

ui.refreshDevices.onclick = async () => {
  ui.refreshDevices.disabled = true;
  try { await deviceSync.syncNow(); }
  finally { ui.refreshDevices.disabled = false; }
};
document.querySelector('[data-view="devices-view"]').addEventListener('click', () => deviceSync.refresh());
setInterval(() => {
  if (!document.hidden && !ui['devices-view'].hidden && accessToken && Date.now() < tokenExpiry) {
    void deviceSync.refresh();
  }
}, 30000);
function applyStoredQueue(saved) {
  clips = Array.isArray(saved) ? saved : saved?.clips || [];
  // Older versions cleared the video ID and left a note when a lookup missed it.
  for (const clip of clips) {
    if (!clip.videoId && !clip.review && clip.note?.startsWith('YouTube video unavailable.')) clip.review = 'missing';
  }
  completed = saved?.completed || {};
  lastScheduledReleases = saved?.lastScheduledReleases || {};
  recentUploads = saved?.recentUploads || {};
  batch = saved?.batch;
}

async function exclusive(action) {
  if (!navigator.locks) throw new Error('Open this HTTPS site in a current version of Chrome or Edge.');
  return navigator.locks.request('shorts-queue-workspace', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('The queue is busy in another tab. Try again after it finishes.');
    writingQueue = true;
    try {
      applyStoredQueue(await load());
      await action();
      render();
    } catch (error) {
      if (error instanceof QueueWriteError) {
        await load().then(applyStoredQueue).catch(() => {});
        render();
      }
      throw error;
    } finally {
      writingQueue = false;
      if (needsQueueRefresh) requestQueueRefresh();
    }
  });
}

function attempt(action) {
  return async event => {
    event?.preventDefault();
    try { await action(event); }
    catch (error) {
      message(error.message);
      if (!ui['settings-view'].hidden) ui.channel.textContent = error.message;
      if (!ui['dashboard-view'].hidden) ui.dashboardStatus.textContent = error.message;
    }
  };
}

function updateTokenClock() {
  if (!channel || !accessToken) {
    ui.tokenTimeLeft.textContent = 'Connect YouTube to see the time remaining.';
    return;
  }
  const seconds = Math.max(0, Math.ceil((tokenExpiry - Date.now()) / 1000));
  if (seconds === 0) {
    ui.tokenTimeLeft.textContent = 'YouTube access expired. Reconnect to continue.';
    return;
  }
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  ui.tokenTimeLeft.textContent = 'YouTube access expires in '
    + (hours ? hours + 'h ' : '') + minutes + 'm ' + (seconds % 60) + 's.';
}

setInterval(() => {
  if (!document.hidden && !ui['settings-view'].hidden) updateTokenClock();
}, 1000);
document.querySelector('[data-view="settings-view"]').addEventListener('click', updateTokenClock);
document.addEventListener('visibilitychange', updateTokenClock);

function nextApiReset(now = Date.now()) {
  const day = pacificClock.format(now).slice(0, 10);
  const midnightUtc = Date.parse(day + 'T00:00:00Z') + uploadWindow;
  const daylightCandidate = midnightUtc + 7 * 3600000;
  return pacificClock.format(daylightCandidate).endsWith('00:00')
    ? daylightCandidate : midnightUtc + 8 * 3600000;
}

function recentChannelUploads(channelId, now) {
  return (recentUploads[channelId] || []).filter(time => time > now - uploadWindow && time <= now);
}

function updateUsageReset() {
  const now = Date.now();
  ui.apiUsageReset.textContent = 'Next daily YouTube API quota reset: ' + resetDisplay.format(nextApiReset(now)) + ' (midnight Pacific).';
  const channelId = channel?.id || remembered?.id;
  const uploads = recentChannelUploads(channelId, now);
  let lastEstimate = 0;
  if (channelId) {
    try { lastEstimate = Number(localStorage.getItem('shorts-channel-retry:' + channelId)); } catch {}
  }
  if (lastEstimate > now || uploads.length) {
    const retryAt = lastEstimate > now ? lastEstimate : Math.min(...uploads) + uploadWindow;
    ui.channelUsageReset.textContent = 'Estimated channel retry time: ' + resetDisplay.format(retryAt) + '.';
  } else {
    ui.channelUsageReset.textContent = 'Channel retry estimate appears after a recorded upload or a channel-limit error.';
  }
}

document.querySelector('[data-view="settings-view"]').addEventListener('click', updateUsageReset);
setInterval(() => {
  if (!document.hidden && !ui['settings-view'].hidden) updateUsageReset();
}, 60000);

function batchStatus() {
  if (!batch) return { total: 0, running, paused, activeClip };
  const byKey = new Map(clips.map(clip => [clip.key, clip]));
  const entries = batch.keys.map(key => byKey.get(key)).filter(Boolean);
  const accepted = entries.filter(clip => clip.videoId).length;
  const verified = entries.filter(isUploadVerified).length;
  const remaining = entries.filter(clip => !clip.videoId);
  const retryable = remaining.filter(clip => !clip.review);
  const attention = entries.filter(clip => clip.review || (!clip.videoId && (clip.note || clipIssue(clip)))).length;
  let action = '';
  if (!running && retryable.length) {
    if (!channel || channel.id !== batch.channelId) action = 'Reconnect YouTube';
    else if (retryable.every(clip => !fileMap.has(clip.key))) action = 'Find original files';
    else if (retryable.some(clip => !clipIssue(clip))) action = batch.finished ? 'Retry remaining clips' : 'Resume batch';
  }
  const label = running ? paused ? 'Pausing' : 'Uploading'
    : !remaining.length ? 'Transfer finished' : batch.finished ? 'Batch needs attention' : 'Batch paused';
  const summary = accepted + ' of ' + entries.length + ' sent · ' + verified + ' verified'
    + (attention ? ' · ' + attention + ' need attention' : '');
  return { total: entries.length, accepted, action, label, summary, entries, running, paused, activeClip };
}

function reviewSelection() {
  const pending = clips.filter(clip => selectedClips.has(clip.key) && !clip.videoId);
  const rows = pending.map(clip => ({ clip, issue: clipIssue(clip) }));
  const ready = rows.filter(row => !row.issue).map(row => row.clip);
  const signature = JSON.stringify([channel?.id, rows.map(({ clip, issue }) =>
    [clip.key, clip.title, clip.release, clip.kids, clip.description, issue])]);
  return { rows, ready, signature };
}

function renderBatchReview() {
  const state = batchStatus();
  ui.batchDestination.textContent = batch ? batch.channelTitle : channel?.title || 'Connect YouTube to choose a destination';
  ui.batchReviewTitle.textContent = batch ? state.label : 'Review uploads';
  ui.reviewClips.replaceChildren();
  ui.batchProgress.hidden = !batch;
  ui.currentClipProgress.hidden = !activeClip;
  ui.pause.hidden = !running;
  ui.dismissBatch.hidden = !batch || running;
  ui.batchConnection.hidden = Boolean(batch || channel);
  ui.batchConnection.textContent = remembered ? 'Reconnect YouTube' : 'Connect YouTube';
  ui.start.disabled = connecting || loadingFolder;
  if (batch) {
    ui.batchProgress.max = Math.max(1, state.total);
    ui.batchProgress.value = state.accepted;
    ui.reviewSummary.textContent = state.summary;
    ui.batchDetail.textContent = activeClip ? activeClip.title : batch.stop || '';
    if (activeClip) {
      ui.currentClipProgress.max = activeClip.size;
      ui.currentClipProgress.value = activeClip.offset || 0;
    }
    ui.start.hidden = !state.action;
    ui.start.textContent = state.action;
    if (!running) {
      for (const clip of state.entries) {
        const issue = clipIssue(clip) || (!clip.videoId && clip.note);
        if (issue) appendReviewClip(clip, issue);
      }
    }
    return;
  }
  const { rows, ready, signature } = reviewSelection();
  reviewedBatch = signature;
  ui.reviewSummary.textContent = rows.length ? ready.length + ' ready · ' + (rows.length - ready.length) + ' need attention'
    : 'Select clips to see their titles and release times here.';
  for (const { clip, issue } of rows) appendReviewClip(clip, issue);
  ui.batchDetail.textContent = '';
  ui.start.hidden = false;
  ui.start.textContent = ready.length ? 'Upload ' + ready.length + (ready.length === 1 ? ' clip' : ' clips') : 'Upload selected clips';
  ui.start.disabled ||= !ready.length || !channel;
}

function appendReviewClip(clip, issue) {
  const item = document.createElement('li');
  const title = document.createElement('strong');
  title.textContent = clip.title || clip.path;
  const details = document.createElement('span');
  const release = clip.release && Date.parse(clip.release);
  details.textContent = (Number.isFinite(release) ? easternClock(release).replace('T', ' ') + ' ET' : clip.release ? 'Invalid release' : 'Private')
    + (issue ? ' · ' + issue : '');
  item.append(title, details);
  ui.reviewClips.append(item);
}

function render() {
  updateTokenClock();
  updateUsageReset();
  ui.count.textContent = clips.filter(isUploadVerified).length + ' / ' + clips.length + ' uploaded';
  ui.pause.disabled = !running || paused;
  ui.chooseFolder.disabled = ui.reopenFolder.disabled = running || loadingFolder;
  for (const input of [ui.files, ui.folder, ui.apply]) {
    input.disabled = running;
  }
  ui.prune.disabled = running || !clips.some(isUploadVerified);
  ui.verifyUploads.disabled = running || connecting || (!clips.some(clip => clip.videoId) && !Object.keys(completed).length);
  ui.alignReleases.disabled = running || !clips.some(clip => !clip.videoId && clip.release && !clip.session);
  renderDashboard();
  const label = remembered ? 'Reconnect ' + remembered.title : 'Connect YouTube';
  ui.connectAccount.textContent = remembered ? 'Reconnect YouTube' : 'Connect YouTube';
  ui.dashboardConnect.textContent = label;
  ui.switchAccount.hidden = !remembered;
  ui.disconnectAccount.hidden = !channel;
  ui.connectionWarning.hidden = !remembered || Boolean(channel);
  if (!ui.connectionWarning.hidden) {
    ui.connectionWarningText.textContent = connecting
      ? 'Connecting to YouTube…'
      : 'YouTube is disconnected. Reconnect to ' + remembered.title + ' to continue.';
  }
  for (const control of [ui.client, ui.loginHint, ui.analyticsAccess, ui.deviceSync, ui.connectAccount, ui.switchAccount, ui.disconnectAccount, ui.dashboardConnect, ui.reconnectYouTube]) {
    control.disabled = running || connecting;
  }
  renderRemovedUploads();
  renderQueue();
}

function renderRemovedUploads() {
  const visibleKeys = new Set(clips.map(clip => clip.key));
  const removed = [...fileMap].filter(([key]) => completed[key]?.videoId && !visibleKeys.has(key));
  ui.removedUploads.hidden = removed.length === 0;
  ui.removedUploadsSummary.textContent = removed.length + (removed.length === 1
    ? ' uploaded clip hidden after removal' : ' uploaded clips hidden after removal');
  const list = document.createDocumentFragment();
  for (const [key, file] of removed) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = file.webkitRelativePath || file.name;
    const details = videoPageLink(completed[key].videoId, 'Video details');
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.textContent = 'Restore to queue';
    restore.setAttribute('aria-label', 'Restore to queue: ' + file.name);
    restore.disabled = running || loadingFolder;
    restore.onclick = attempt(() => importFiles([file], '', [], true));
    item.append(label, ' ', details, ' ', restore);
    list.append(item);
  }
  ui.removedUploadsList.replaceChildren(list);
}

const queueFileDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const queueFileTime = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

function queueMetadata(primary, secondary) {
  const value = document.createElement('span');
  value.className = 'queue-metadata';
  const main = document.createElement('span');
  main.textContent = primary;
  value.append(main);
  if (secondary) {
    const detail = document.createElement('small');
    detail.textContent = secondary;
    value.append(detail);
  }
  return value;
}

function renderQueue() {
  const pending = clips.filter(canReorder);
  ui.queueOrder.disabled = running || clips.length < 2;
  ui.reverseQueue.disabled = running || pending.length < 2;
  const queueKeys = new Set(clips.map(clip => clip.key));
  for (const key of selectedClips) {
    if (!queueKeys.has(key)) selectedClips.delete(key);
  }
  const visible = matchingClips();
  ui.queueSearchStatus.textContent = ui.queueSearch.value.trim() || ui.queueFilter.value !== 'all'
    ? (visible.length ? visible.length + ' of ' + clips.length + ' clips match' : 'No clips match your search.')
    : '';
  renderQueueSelection(visible, pending);
  ui.queue.replaceChildren();
  for (const clip of visible) {
    const row = ui.queue.insertRow();
    row.setAttribute('role', 'row');
    const selection = document.createElement('input');
    selection.type = 'checkbox';
    selection.setAttribute('aria-label', 'Select ' + clip.path);
    selection.checked = selectedClips.has(clip.key);
    selection.disabled = running;
    selection.onchange = () => {
      if (selection.checked) selectedClips.add(clip.key);
      else selectedClips.delete(clip.key);
      renderQueueSelection(visible, pending);
    };
    const clipLabel = document.createElement('label');
    clipLabel.className = 'queue-clip';
    const folder = clip.path.slice(0, Math.max(0, clip.path.lastIndexOf('/')));
    const filename = queueMetadata(clip.name || clip.path, folder);
    filename.title = clip.path;
    clipLabel.append(selection, filename);
    row.insertCell().append(clipLabel);
    const date = clip.date || { at: JSON.parse(clip.key)[2], source: 'Modified' };
    const fileDateCell = row.insertCell();
    if (Number.isFinite(date.at)) {
      const fileDate = queueMetadata(queueFileDate.format(date.at), queueFileTime.format(date.at) + ' · ' + date.source);
      fileDate.title = new Date(date.at).toLocaleString() + ' (' + date.source + ')';
      fileDateCell.append(fileDate);
    } else fileDateCell.textContent = 'Unavailable';
    const titleCell = row.insertCell();
    if (clip.session || clip.videoId) titleCell.textContent = clip.title;
    else {
      const title = document.createElement('input');
      title.value = clip.title;
      title.title = clip.title;
      title.setAttribute('aria-label', 'Title for ' + clip.path);
      title.disabled = running;
      title.onchange = attempt(() => exclusive(async () => {
        const current = clips.find(item => item.key === clip.key);
        if (current && !current.session && !current.videoId) {
          current.title = title.value.trim();
          await save();
        }
      }));
      titleCell.append(title);
    }
    const releaseAtMs = clip.release && Date.parse(clip.release);
    const releaseCell = row.insertCell();
    if (Number.isFinite(releaseAtMs)) {
      const [releaseDate, releaseTime] = easternClock(releaseAtMs).split('T');
      releaseCell.append(queueMetadata(releaseDate, releaseTime + ' ET'));
    } else releaseCell.textContent = clip.release ? 'Invalid release' : clip.videoId && clip.release === undefined ? '—' : 'Private';
    const state = row.insertCell();
    if (clip.videoId) {
      const link = videoPageLink(clip.videoId, clip.review === 'missing' ? 'Unavailable in YouTube' : isUploadVerified(clip) ? 'Uploaded' : 'Upload unverified');
      link.setAttribute('aria-label', 'View video details for ' + clip.title);
      state.append(link);
    } else {
      state.textContent = clipIssue(clip) || clip.note || (clip.finalSent ? 'Final upload response unconfirmed — check Studio or resume to verify.' : 'Ready');
      if (clip.offset) {
        const progress = document.createElement('progress');
        progress.max = clip.size;
        progress.value = clip.offset;
        progress.setAttribute('aria-label', 'Upload progress');
        state.append(progress);
      }
    }
    const actions = document.createElement('div');
    actions.className = 'queue-row-actions';
    row.insertCell().append(actions);
    if (clip.review || (!clip.videoId && clip.finalSent)) {
      const studio = document.createElement('a');
      studio.href = 'https://studio.youtube.com/';
      studio.target = '_blank';
      studio.rel = 'noopener';
      studio.textContent = 'Open Studio';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.textContent = 'Prepare reupload';
      retry.disabled = running;
      retry.onclick = attempt(() => exclusive(() => prepareReupload(clip.key)));
      actions.append(studio, retry);
    }
    const original = fileMap.get(clip.key);
    if (original) {
      const preview = document.createElement('button');
      preview.type = 'button';
      preview.textContent = 'Preview';
      preview.setAttribute('aria-label', 'Preview ' + clip.title);
      preview.onclick = () => {
        ui.queuePreviewTitle.textContent = clip.title || clip.name;
        queuePreview.show(original);
        ui.queuePreviewDialog.showModal();
      };
      actions.append(preview);
    }
    if (clip.videoId) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', 'Remove uploaded clip ' + clip.title + ' from queue');
      remove.disabled = running;
      remove.onclick = attempt(() => exclusive(async () => {
        await deleteClips(clips.filter(item => item.key === clip.key && item.videoId));
        message('Uploaded clip removed from the queue.');
      }));
      actions.append(remove);
    } else if (canReorder(clip)) {
      const position = pending.indexOf(clip);
      for (const [label, icon, direction] of [['Move up', '↑', -1], ['Move down', '↓', 1]]) {
        const button = document.createElement('button');
        button.textContent = icon;
        button.title = label;
        button.setAttribute('aria-label', label + ': ' + clip.path);
        button.disabled = running || !pending[position + direction];
        button.onclick = attempt(() => exclusive(() => moveClips(new Set([clip.key]), direction)));
        actions.append(button);
      }
    }
    if (canReorder(clip) && !clip.session) {
      const remove = document.createElement('button');
      remove.textContent = 'Remove';
      remove.disabled = running;
      remove.onclick = attempt(() => exclusive(() => deleteClips(
        clips.filter(item => item.key === clip.key && canReorder(item) && !item.session)
      )));
      actions.append(remove);
    }
    ['Clip', 'File date', 'Title', 'Release', 'Status', 'Actions'].forEach((label, index) => {
      row.cells[index].dataset.label = label;
      row.cells[index].setAttribute('role', 'cell');
    });
  }
}

function settings(previousClips = clips) {
  let first = ui.first.value;
  const interval = Number(ui.interval.value);
  const scheduled = ui.mode.value === 'schedule';
  if (scheduled && ui.continueDaily.checked) {
    const channelId = channel?.id || remembered?.id;
    let latest = latestUploadedRelease();
    for (const clip of previousClips) {
      if (!clip.channelId || clip.channelId === channelId) {
        latest = Math.max(latest, Date.parse(clip.release) || 0);
      }
    }
    if (latest) first = nextDailyRelease(latest);
  }
  if (scheduled && (!first || !Number.isSafeInteger(interval) || interval < 1)) {
    throw new Error('Choose a future first release and a whole number of hours between releases.');
  }
  return {
    template: ui.template.value,
    description: ui.description.value,
    kids: ui.audience.value ? ui.audience.value === 'yes' : null,
    release: index => scheduled ? releaseAt(first, interval, index) : null,
  };
}

function applySettings(clip, config, index, releaseIndex = index) {
  Object.assign(clip, {
    title: titleFor(config.template, clip.name, index),
    description: config.description,
    kids: config.kids,
    release: config.release(releaseIndex),
  });
}

const videoExtension = /\.(mp4|webm|mov|m4v|mkv|avi|mpeg|mpg|wmv|flv|3gp|3gpp|3g2|mpeg4|mpegps|m1v|m2v|mts|m2ts|vob)$/i;

async function importFiles(files, folder = '', unreadable = [], restoreRemoved = false) {
  const skipped = [...unreadable];
  const selected = [];
  for (const file of files) {
    const path = file.webkitRelativePath || file.name;
    if (!file.size) skipped.push({ path, reason: 'Empty file' });
    else if (!file.type.startsWith('video/') && !videoExtension.test(file.name)) skipped.push({ path, reason: 'Unrecognized video format' });
    else selected.push(file);
  }
  selected.sort((a, b) => (a.webkitRelativePath || a.name)
    .localeCompare(b.webkitRelativePath || b.name, undefined, { numeric: true }));
  if (folder) {
    showFolderReport(folder, selected.length, skipped);
    if (!selected.length) return;
  }
  if (!selected.length) throw new Error('No supported video files were selected.');
  await exclusive(async () => {
    for (const file of selected) fileMap.set(clipKey(file), file);
    if (channel) await verifySavedUploads().catch(() => {});
    const known = new Map(clips.map(clip => [clip.key, clip]));
    const config = selected.some(file => !known.has(clipKey(file)) && !completed[clipKey(file)]) ? settings() : null;
    const additions = [];
    const restored = [];
    let queued = 0;
    let uploaded = 0;
    let unverified = 0;
    let hidden = 0;
    for (const file of selected) {
      const key = clipKey(file);
      const existing = known.get(key);
      const previousUpload = completed[key];
      if (!existing && previousUpload?.key && !previousUpload.videoId) {
        const clip = { ...previousUpload };
        restored.push(clip);
        known.set(key, clip);
        continue;
      }
      if (previousUpload || existing?.videoId) {
        const id = existing?.videoId || previousUpload?.videoId || previousUpload;
        if (isUploadVerified({ videoId: id })) uploaded++;
        else unverified++;
        // Older completion records contain only the video ID. Restore their rows once the original files are available.
        if (!existing && (typeof previousUpload === 'string' || previousUpload?.review || (restoreRemoved && previousUpload?.videoId))) {
          const clip = {
            key, name: file.name, path: file.webkitRelativePath || file.name, size: file.size,
            date: await fileDate(file), videoId: id,
            channelId: previousUpload?.channelId || verifiedUploads.get(id), uploadedAt: previousUpload?.uploadedAt,
            review: previousUpload?.review,
            title: titleFor('{filename}', file.name, 0),
          };
          restored.push(clip);
          known.set(key, clip);
        } else if (!existing) hidden++;
        continue;
      }
      if (existing) {
        queued++;
        if (!existing.date) existing.date = await fileDate(file);
        continue;
      }
      const clip = { key, name: file.name, path: file.webkitRelativePath || file.name, size: file.size, date: await fileDate(file) };
      const index = clips.length + additions.length;
      applySettings(clip, config, index, ui.continueDaily.checked ? additions.length : index);
      additions.push(clip);
      known.set(key, clip);
    }
    const next = [...clips, ...additions];
    for (const clip of restored.sort(compareOldest)) {
      const position = next.findIndex(item => compareOldest(clip, item) < 0);
      next.splice(position < 0 ? next.length : position, 0, clip);
    }
    await save(next);
    const summary = additions.length + ' added · ' + queued + ' already queued · ' + uploaded + ' already uploaded'
      + (unverified ? ' · ' + unverified + ' upload(s) unverified' : '')
      + (hidden ? ' · ' + hidden + ' hidden after removal' : '')
      + (restored.length ? ' · ' + restored.length + ' upload records restored' : '');
    if (folder) showFolderReport(folder, selected.length, skipped, summary);
    message(selected.length + ' video(s) found. ' + summary + '.');
  });
}

async function readFolder(directory, files, unreadable, path = directory.name) {
  for await (const entry of directory.values()) {
    const relativePath = path + '/' + entry.name;
    try {
      if (entry.kind === 'directory') {
        await readFolder(entry, files, unreadable, relativePath);
      } else {
        const file = await entry.getFile();
        Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
        files.push(file);
      }
    } catch {
      unreadable.push({ path: relativePath, reason: entry.kind === 'directory' ? 'Could not read subfolder' : 'Could not read file' });
    }
  }
}

function showFolderReport(folder, count, skipped, summary) {
  ui.folderStatus.textContent = folder + ' · ' + count + (count === 1 ? ' video found' : ' videos found')
    + (summary ? ' · ' + summary : '');
  ui.folderSkipped.hidden = !skipped.length;
  ui.folderSkippedSummary.textContent = skipped.length + ' skipped';
  const list = document.createDocumentFragment();
  for (const { path, reason } of skipped) {
    const item = document.createElement('li');
    item.textContent = path + ' · ' + reason;
    list.append(item);
  }
  ui.folderSkippedFiles.replaceChildren(list);
}

async function openBatchFolder(action, restoreRemoved = false) {
  if (running || loadingFolder) return;
  loadingFolder = true;
  render();
  try {
    const directory = await action();
    if (!directory) return;
    ui.reopenFolder.hidden = false;
    ui.folderStatus.textContent = 'Reading ' + directory.name + '…';
    ui.folderSkipped.hidden = true;
    const files = [];
    const unreadable = [];
    await readFolder(directory, files, unreadable);
    await importFiles(files, directory.name, unreadable, restoreRemoved);
  } catch (error) {
    if (error.name === 'AbortError') return;
    ui.folderStatus.textContent = error.message;
  } finally {
    loadingFolder = false;
    render();
  }
}

function forgetSession(expectedToken) {
  try { sessionStorage.removeItem(sessionKey); } catch {}
  void storage('readwrite', store => {
    if (!expectedToken) return store.delete(sessionKey);
    const request = store.get(sessionKey);
    request.onsuccess = () => {
      if (request.result?.token === expectedToken) store.delete(sessionKey);
    };
    return request;
  }).catch(() => {});
}

function expireConnection() {
  forgetSession(accessToken);
  clearTimeout(expiryTimer);
  accessToken = null;
  channel = null;
  ui.channel.textContent = 'YouTube access expired. Reconnect to the same channel.';
  render();
  ui.dashboardStatus.textContent = 'YouTube access expired. Use Reconnect to restore your session.';
}

class BatchStop extends Error {}
class QueueWriteError extends BatchStop {}

function checkToken() {
  if (accessToken && Date.now() >= tokenExpiry) expireConnection();
  if (!accessToken) throw new BatchStop('Reconnect YouTube to resume this batch.');
}

async function googleFetch(url, options = {}) {
  checkToken();
  const token = accessToken;
  const host = new URL(url).hostname;
  const isDrive = new URL(url).pathname.includes('/drive/');
  const response = await fetch(url, {
    ...options,
    signal: options.signal || AbortSignal.timeout(60000),
    headers: { ...options.headers, Authorization: 'Bearer ' + token },
  });
  if (accessToken === token && !isDrive) {
    if (response.status === 401) expireConnection();
    if (response.ok && host === 'www.googleapis.com') lastYouTubeRequest = Date.now();
  }
  return response;
}

function isUploadVerified(clip) {
  return Boolean(channel && clip.videoId && verifiedUploads.get(clip.videoId) === channel.id);
}

async function verifySavedUploads(onlyId) {
  if (!channel) throw new Error('Connect YouTube before verifying uploads.');
  const connected = channel;
  const records = new Map(Object.entries(completed).map(([key, record]) =>
    [key, typeof record === 'string' ? { videoId: record } : record]));
  for (const clip of clips) {
    if (clip.videoId) records.set(clip.key, { ...records.get(clip.key), ...clip });
  }
  const candidates = [...records].filter(([, record]) =>
    record.videoId && (!onlyId || record.videoId === onlyId) && (!record.channelId || record.channelId === connected.id));
  const ids = [...new Set(candidates.map(([, record]) => record.videoId))];
  const details = new Map();
  for (let start = 0; start < ids.length; start += 50) {
    const query = new URLSearchParams({ part: 'snippet,status', id: ids.slice(start, start + 50).join(',') });
    const response = await googleFetch('https://www.googleapis.com/youtube/v3/videos?' + query);
    if (!response.ok) throw await responseError(response);
    const { items } = await response.json();
    if (!Array.isArray(items) || items.some(item => !item?.id)) throw new Error('YouTube returned an incomplete video list. Try verifying again.');
    for (const item of items) details.set(item.id, item);
  }
  if (channel !== connected) return 0;
  const changed = new Map();
  for (const [key, record] of candidates) {
    const video = details.get(record.videoId);
    if (video?.snippet?.title && video.snippet.channelId === connected.id && video.status && video.status.uploadStatus !== 'deleted') {
      verifiedUploads.set(record.videoId, connected.id);
      if (record.review === 'missing') changed.set(key, undefined);
    } else {
      verifiedUploads.delete(record.videoId);
      // Newly accepted videos can take a few minutes to appear in videos.list.
      if (record.review !== 'missing' && (!video || video.status?.uploadStatus === 'deleted') && Date.now() - (record.uploadedAt || 0) >= 300000) {
        changed.set(key, 'missing');
      }
    }
  }
  if (!changed.size) return 0;
  const nextCompleted = { ...completed };
  for (const [key, review] of changed) {
    const record = completed[key];
    if (record) nextCompleted[key] = { ...(typeof record === 'string' ? { videoId: record } : record), review };
  }
  const nextClips = clips.map(clip => changed.has(clip.key) ? { ...clip, review: changed.get(clip.key) } : clip);
  await save(nextClips, nextCompleted);
  return [...changed.values()].filter(Boolean).length;
}

async function checkConnectionOnReturn() {
  if (connecting || running || checkingConnection || document.hidden) return;
  if (!accessToken || !channel) return restoreConnection();
  if (Date.now() >= tokenExpiry) return expireConnection();
  if (Date.now() - lastYouTubeRequest < 5 * 60 * 1000) return;
  checkingConnection = true;
  try {
    await googleFetch('https://www.googleapis.com/youtube/v3/channels?part=id&mine=true');
  } catch {
    // Temporary network failures leave the current connection available for a retry.
  } finally {
    checkingConnection = false;
  }
}

window.addEventListener('focus', checkConnectionOnReturn);
document.addEventListener('visibilitychange', checkConnectionOnReturn);
async function responseError(response) {
  const body = await response.json().catch(() => ({}));
  const reason = body.error?.errors?.[0]?.reason;
  if (reason === 'uploadLimitExceeded') {
    const now = Date.now();
    const channelId = channel?.id || remembered?.id;
    const uploads = recentChannelUploads(channelId, now);
    const retryAt = (uploads.length ? Math.min(...uploads) : now) + uploadWindow;
    if (channelId) {
      try { localStorage.setItem('shorts-channel-retry:' + channelId, String(retryAt)); } catch {}
    }
    updateUsageReset();
    const basis = uploads.length ? 'Based on the earliest upload Shorts Queue recorded in the past 24 hours.' : 'YouTube recommends waiting 24 hours.';
    return new BatchStop('Your YouTube channel reached its upload limit. Estimated retry: ' + resetDisplay.format(retryAt) + '. ' + basis);
  }
  if (reason === 'dailyLimitExceeded') {
    return new BatchStop('The Google Cloud project reached its daily YouTube API quota. Retry after ' + resetDisplay.format(nextApiReset()) + ' (midnight Pacific).');
  }
  if (reason === 'quotaExceeded') {
    return new BatchStop('The Google Cloud project reached a YouTube API quota. Check YouTube Data API quotas in Google Cloud. The next daily reset is ' + resetDisplay.format(nextApiReset()) + ' (midnight Pacific).');
  }
  if (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded') {
    return new BatchStop('YouTube limited the request rate. Wait a short while, then resume.');
  }
  if (response.status === 401) return new BatchStop('YouTube access expired. Reconnect to resume.');
  const text = body.error?.message || 'YouTube returned HTTP ' + response.status + '.';
  if (response.status === 429 || response.status >= 500 || ['insufficientPermissions', 'forbidden'].includes(reason)) {
    return new BatchStop(text);
  }
  return new Error(text);
}

const youtubeScopes = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
];
const videoEditScope = 'https://www.googleapis.com/auth/youtube.force-ssl';

async function fetchChannel() {
  const response = await googleFetch('https://www.googleapis.com/youtube/v3/channels?part=snippet,contentDetails,statistics&mine=true&maxResults=50');
  if (!response.ok) throw await responseError(response);
  const data = await response.json();
  if (data.items?.length !== 1) throw new Error('Authorize an account with exactly one accessible YouTube channel.');
  return data.items[0];
}

function activateChannel(item, analytics, driveSync, canEditVideos) {
  channel = {
    id: item.id, title: item.snippet.title,
    uploads: item.contentDetails?.relatedPlaylists?.uploads, stats: item.statistics, analytics, driveSync, canEditVideos,
  };
  clearTimeout(expiryTimer);
  expiryTimer = setTimeout(expireConnection, Math.max(0, tokenExpiry - Date.now()));
  deviceSync.schedule();
  ui.channel.textContent = 'Connected to ' + channel.title + ' (' + channel.id + ')';
}

async function restoreConnection() {
  if (connecting || running || channel) return;
  let saved = await storage('readonly', store => store.get(sessionKey)).catch(() => null);
  if (!saved) {
    try { saved = JSON.parse(sessionStorage.getItem(sessionKey)); } catch {}
  }
  if (!saved || connecting || running || channel) return;
  if (!remembered || saved.clientId !== remembered.clientId || saved.channelId !== remembered.id ||
      typeof saved.token !== 'string' || !saved.token || !Number.isFinite(saved.expiresAt) || saved.expiresAt <= Date.now()) {
    forgetSession(saved.token);
    ui.channel.textContent = 'Saved YouTube session ended. Reconnect to continue.';
    ui.dashboardStatus.textContent = ui.channel.textContent;
    return;
  }
  connecting = true;
  accessToken = saved.token;
  tokenExpiry = saved.expiresAt;
  ui.channel.textContent = 'Restoring YouTube connection…';
  render();
  try {
    const item = await fetchChannel();
    if (item.id !== saved.channelId || Date.now() >= tokenExpiry) return expireConnection();
    activateChannel(item, saved.analytics === true, saved.driveSync === true, saved.canEditVideos === true);
  } catch (error) {
    accessToken = null;
    ui.channel.textContent = 'Could not restore the session. Reconnect if this continues.';
    ui.dashboardStatus.textContent = error.message;
  } finally {
    connecting = false;
    render();
    if (channel && !loadingFolder) void exclusive(() => verifySavedUploads()).catch(() => {});
  }
}

async function connect(switching = false, editing = false) {
  if (connecting || running) return;
  const clientId = ui.client.value.trim();
  const analyticsScope = 'https://www.googleapis.com/auth/yt-analytics.readonly';
  const scopes = [...youtubeScopes];
  if (editing || remembered?.canEditVideos) scopes.push(videoEditScope);
  if (ui.analyticsAccess.checked) scopes.push(analyticsScope);
  if (ui.deviceSync.checked) scopes.push(DRIVE_SCOPE);
  if (!clientId.endsWith('.apps.googleusercontent.com')) throw new Error('Enter a Google Web application OAuth client ID.');
  if (!window.google?.accounts?.oauth2) throw new Error('Google sign-in is still loading or blocked by the browser.');
  const previous = !switching && remembered?.clientId === clientId ? remembered : null;
  const hint = ui.loginHint.value.trim();
  const useHint = previous && hint && !chooseAccountOnReconnect;
  const oldSession = editing && channel ? { channel, accessToken, tokenExpiry } : null;
  connecting = true;
  clearTimeout(expiryTimer);
  channel = null;
  accessToken = null;
  ui.channel.textContent = 'Connecting…';
  render();
  try {
    const token = await new Promise((resolve, reject) => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: scopes.join(' '),
        include_granted_scopes: false,
        callback: result => result.error ? reject(new Error(result.error_description || result.error)) : resolve(result),
        error_callback: result => reject(new Error(result.message || result.type)),
      });
      client.requestAccessToken({
        prompt: editing ? (useHint ? 'consent' : 'select_account consent') : (useHint ? '' : 'select_account'),
        ...(useHint ? { login_hint: hint } : {}),
      });
    });
    if (!google.accounts.oauth2.hasGrantedAllScopes(token, ...youtubeScopes)) {
      throw new Error('Allow YouTube channel access and video uploads to connect.');
    }
    const analytics = scopes.includes(analyticsScope) && google.accounts.oauth2.hasGrantedAllScopes(token, analyticsScope);
    const syncEnabled = scopes.includes(DRIVE_SCOPE) && google.accounts.oauth2.hasGrantedAllScopes(token, DRIVE_SCOPE);
    const canEditVideos = scopes.includes(videoEditScope) && google.accounts.oauth2.hasGrantedAllScopes(token, videoEditScope);
    accessToken = token.access_token;
    const ttl = Number(token.expires_in) * 1000;
    if (!Number.isFinite(ttl) || ttl <= 0) throw new Error('Google did not return a valid access-token lifetime.');
    tokenExpiry = Date.now() + ttl;
    const item = await fetchChannel();
    const expectedChannel = oldSession?.channel || previous;
    if (expectedChannel && item.id !== expectedChannel.id) {
      throw new Error('Google returned a different channel. Reconnect again and choose ' + expectedChannel.title + '.');
    }
    activateChannel(item, analytics, syncEnabled, canEditVideos);
    if ((switching && remembered?.id !== channel.id && hint === remembered?.hint) || (previous && chooseAccountOnReconnect)) {
      ui.loginHint.value = '';
    }
    chooseAccountOnReconnect = false;
    remembered = { id: channel.id, title: channel.title, clientId, hint: ui.loginHint.value.trim(), analytics, driveSync: syncEnabled, canEditVideos };
    localStorage.setItem('shorts-client-id', clientId);
    localStorage.setItem('shorts-last-channel', JSON.stringify(remembered));
    const session = {
      token: accessToken, expiresAt: tokenExpiry, channelId: channel.id, clientId, analytics, driveSync: syncEnabled, canEditVideos,
    };
    try { sessionStorage.setItem(sessionKey, JSON.stringify(session)); } catch {}
    try { await storage('readwrite', store => store.put(session, sessionKey)); } catch {}
    showConnectedView();
  } catch (error) {
    if (useHint) chooseAccountOnReconnect = true;
    if (oldSession && oldSession.tokenExpiry > Date.now()) {
      ({ channel, accessToken, tokenExpiry } = oldSession);
      expiryTimer = setTimeout(expireConnection, tokenExpiry - Date.now());
      ui.channel.textContent = 'Connected to ' + channel.title + ' (' + channel.id + ')';
    } else {
      accessToken = null;
      channel = null;
      ui.channel.textContent = error.message;
    }
    ui.dashboardStatus.textContent = error.message;
    throw error;
  } finally {
    connecting = false;
    render();
    if (channel && !loadingFolder) void exclusive(() => verifySavedUploads()).catch(() => {});
  }
}

function clipIssue(clip) {
  if (clip.review === 'missing') return 'Check YouTube Studio before preparing a reupload.';
  if (clip.review === 'uncertain') return 'YouTube may have received this clip. Check Studio before preparing a reupload.';
  if (clip.review === 'schedule') return 'The release time passed. Check Studio, then prepare a new release.';
  if (clip.videoId) return '';
  try { validate(clip); }
  catch (error) { return error.message; }
  return '';
}

async function prepareReupload(key) {
  const clip = clips.find(item => item.key === key);
  if (!clip || (!clip.review && (clip.videoId || !clip.finalSent))) return;
  if (!confirm('Confirm that you checked YouTube Studio and the previous video is absent, or that you intentionally want a new upload. This clears saved upload progress but does not delete any YouTube video. Continue?')) return;
  const nextCompleted = { ...completed };
  delete nextCompleted[key];
  if (batch?.keys.includes(key)) {
    const keys = batch.keys.filter(item => item !== key);
    batch = keys.length ? { ...batch, keys } : undefined;
  }
  Object.assign(clip, { videoId: undefined, uploadedAt: undefined, session: null, offset: 0, finalSent: false,
    review: undefined, note: '' });
  await save(clips, nextCompleted);
  selectedClips.add(key);
  ui.queueFilter.value = 'all';
  message('Clip returned to preparation. Review its settings before uploading.');
}

function validate(clip, sending = false) {
  if (!fileMap.has(clip.key)) throw new Error('Re-select the original file for ' + clip.path + '.');
  if (clip.channelId && channel && clip.channelId !== channel.id) throw new Error('Reconnect the original channel for ' + clip.path + '.');
  if (!clip.title || [...clip.title].length > 100 || /[<>]/.test(clip.title)) {
    throw new Error('Use a title between 1 and 100 characters without angle brackets for ' + clip.path + '.');
  }
  if (new TextEncoder().encode(clip.description).length > 5000) throw new Error('Description exceeds 5,000 bytes.');
  if (typeof clip.kids !== 'boolean') throw new Error('Select an audience and apply settings before uploading.');
  if (clip.release && !Number.isFinite(Date.parse(clip.release))) throw new Error('Choose a valid release for ' + clip.path + '.');
  if ((sending || !clip.session) && clip.release && Date.parse(clip.release) <= Date.now()) {
    if (clip.session && sending) clip.review = 'schedule';
    throw new Error(clip.session ? 'The scheduled time passed during upload. Check YouTube Studio before proceeding with this clip.' : 'Choose a future release for ' + clip.path + '.');
  }
}

async function uploadRequest(url, options) {
  try { return await googleFetch(url, options); }
  catch (error) {
    if (error instanceof BatchStop) throw error;
    if (error.name === 'TimeoutError') throw new BatchStop('YouTube did not respond in time. Resume to check the saved upload position.');
    if (error instanceof TypeError || error.name === 'NetworkError') {
      throw new BatchStop('The upload connection was interrupted. Resume to check the saved upload position.');
    }
    throw error;
  }
}

async function startSession(clip, file) {
  const channelId = channel.id;
  const response = await uploadRequest('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Upload-Content-Length': String(file.size),
      'X-Upload-Content-Type': file.type || 'application/octet-stream',
    },
    body: JSON.stringify(metadataFor(clip)),
  });
  if (!response.ok) throw await responseError(response);
  const location = response.headers.get('Location');
  if (!location) throw new Error('The browser could not read YouTube’s resumable upload URL.');
  const session = new URL(location, 'https://www.googleapis.com');
  if (session.protocol !== 'https:' || !['www.googleapis.com', 'youtube.googleapis.com'].includes(session.hostname)) {
    throw new Error('YouTube returned an unexpected upload host.');
  }
  Object.assign(clip, { session: session.href, channelId, offset: 0 });
  await save();
}

async function uploadResponse(response, clip) {
  if (response.status === 308) {
    const offset = nextOffset(response.headers.get('Range'), clip.size);
    if (offset < (clip.offset || 0)) {
      throw new Error('YouTube did not expose a usable resume position. The queue kept your existing progress.');
    }
    clip.offset = offset;
    clip.finalSent = false;
  } else if (response.ok) {
    const uploaded = await response.json();
    if (!uploaded.id) throw new Error('YouTube did not return a video ID. Check Studio before retrying.');
    const now = Date.now();
    Object.assign(clip, { videoId: uploaded.id, uploadedAt: now, offset: clip.size, session: null, finalSent: false, note: '' });
    const channelId = clip.channelId;
    await save(clips, completed, { ...recentUploads, [channelId]: [...recentChannelUploads(channelId, now), now] });
    return;
  } else {
    throw await responseError(response);
  }
  await save();
}

async function upload(clip) {
  const file = fileMap.get(clip.key);
  if (clip.session) {
    const response = await uploadRequest(clip.session, {
      method: 'PUT',
      headers: { 'Content-Range': 'bytes */' + clip.size },
    });
    if (response.status === 404 || response.status === 410) {
      if (clip.finalSent) {
        clip.review = 'uncertain';
        throw new Error('Upload outcome is uncertain. Check YouTube Studio before taking any further action on this clip.');
      }
      Object.assign(clip, { session: null, offset: 0 });
      await save();
      checkToken();
      validate(clip);
    } else {
      await uploadResponse(response, clip);
    }
  }
  if (paused || clip.videoId) return;
  checkToken();
  if (!clip.session) await startSession(clip, file);

  while (!paused && !clip.videoId) {
    checkToken();
    validate(clip, true);
    const start = clip.offset;
    const end = Math.min(start + CHUNK, file.size);
    if (end === file.size) {
      clip.finalSent = true;
      await save();
    }
    const response = await uploadRequest(clip.session, {
      method: 'PUT',
      headers: { 'Content-Range': 'bytes ' + start + '-' + (end - 1) + '/' + file.size },
      body: file.slice(start, end, file.type || 'application/octet-stream'),
    });
    await uploadResponse(response, clip);
    if (clip.offset <= start) throw new Error('YouTube did not acknowledge the chunk. Start again to resume.');
    renderBatchReview();
    renderDashboard();
  }
}

async function runQueue() {
  if (running || loadingFolder || connecting) return;
  if (batch) {
    if (!channel || channel.id !== batch.channelId) {
      if (channel || remembered?.id !== batch.channelId) await connect(true);
      else await ui.batchConnection.onclick();
      return;
    }
    if (batchStatus().action === 'Find original files') {
      document.querySelector('#batch-title').scrollIntoView({ block: 'center' });
      const picker = savedFolder ? ui.reopenFolder : canRememberFolder ? ui.chooseFolder : ui.files;
      picker.focus();
      message('Open the saved folder or re-select the original files with their original picker.');
      return;
    }
  }
  if (!channel) throw new Error('Connect YouTube before starting an upload.');
  const signature = reviewedBatch;
  const expectedBatch = batch?.id;
  await exclusive(async () => {
    if (batch?.id !== expectedBatch || (batch && channel?.id !== batch.channelId)) {
      render();
      throw new Error('The saved batch changed. Review it before starting.');
    }
    checkToken();
    if (!batch) {
      const review = reviewSelection();
      if (review.signature !== signature || !review.ready.length) {
        render();
        throw new Error('The selection changed. Review the clips before starting.');
      }
      batch = {
        id: crypto.randomUUID(), channelId: channel.id, channelTitle: channel.title,
        keys: review.ready.map(clip => clip.key), finished: false,
      };
    } else {
      batch = { ...batch, stop: '', finished: false };
    }
    await save();
    for (const key of batch.keys) selectedClips.delete(key);
    running = true;
    paused = false;
    message('');
    render();
    ui.batchReviewTitle.focus({ preventScroll: true });
    let checkpoint = true;
    try {
      const byKey = new Map(clips.map(clip => [clip.key, clip]));
      for (const key of batch.keys) {
        if (paused) break;
        checkToken();
        const clip = byKey.get(key);
        if (!clip || clip.videoId || clip.review) continue;
        const issue = clipIssue(clip);
        if (issue) {
          clip.note = issue;
          continue;
        }
        activeClip = clip;
        clip.note = '';
        renderBatchReview();
        renderDashboard();
        try {
          await upload(clip);
        } catch (error) {
          clip.note = error.message;
          if (error instanceof BatchStop) throw error;
          await save();
        }
      }
      batch.finished = !paused || batch.keys.every(key => byKey.get(key)?.videoId);
    } catch (error) {
      if (error instanceof QueueWriteError) {
        checkpoint = false;
        throw error;
      }
      if (!(error instanceof BatchStop)) throw error;
      batch.stop = error.message;
    } finally {
      try {
        if (checkpoint) await save();
        if (checkpoint && batch.finished && channel) await verifySavedUploads().catch(() => {});
      } finally {
        activeClip = null;
        running = false;
        render();
      }
    }
  });
}

ui.folderField.hidden = !canRememberFolder && !('webkitdirectory' in ui.folder);
ui.folderPicker.hidden = canRememberFolder;
ui.rememberedFolderPicker.hidden = !canRememberFolder;
ui.chooseFolder.onclick = () => openBatchFolder(async () => {
  const directory = await window.showDirectoryPicker({ mode: 'read' });
  await storage('readwrite', store => store.put(directory, folderKey));
  savedFolder = directory;
  return directory;
}, true);
ui.reopenFolder.onclick = () => openBatchFolder(async () => {
  if (!savedFolder || await savedFolder.requestPermission({ mode: 'read' }) !== 'granted') {
    throw new Error('Allow read access to open the saved folder.');
  }
  return savedFolder;
}, true);
if (matchMedia('(max-width: 640px)').matches) ui.batchOptions.open = false;
ui.origin.textContent = 'Authorized origin: ' + location.origin;
ui.account.onsubmit = attempt(() => connect());
ui.switchAccount.onclick = attempt(() => connect(true));
ui.disconnectAccount.onclick = () => {
  if (running || connecting) return;
  forgetSession();
  clearTimeout(expiryTimer);
  accessToken = null;
  channel = null;
  ui.channel.textContent = 'YouTube disconnected.';
  render();
};
ui.batchConnection.onclick = ui.dashboardConnect.onclick = ui.reconnectYouTube.onclick = attempt(async () => {
  if (!ui.client.value.trim().endsWith('.apps.googleusercontent.com')) {
    document.querySelector('[data-view="settings-view"]').click();
    return;
  }
  try {
    await connect();
  } catch (error) {
    if (!ui.connectionWarning.hidden) ui.connectionWarningText.textContent = error.message;
    throw error;
  }
});
ui.queueSearch.oninput = renderQueue;
ui.queueFilter.onchange = renderQueue;
ui.reviewSelected.onclick = () => ui.batchReviewTitle.focus();
ui.selectAllClips.onchange = () => {
  const checked = ui.selectAllClips.checked;
  const visible = matchingClips();
  for (const clip of visible) {
    if (checked) selectedClips.add(clip.key);
    else selectedClips.delete(clip.key);
  }
  for (const checkbox of ui.queue.querySelectorAll('input[type="checkbox"]')) checkbox.checked = checked;
  renderQueueSelection(visible);
};
for (const [button, direction] of [[ui.moveSelectedUp, -1], [ui.moveSelectedDown, 1]]) {
  button.onclick = attempt(() => {
    const keys = new Set(selectedClips);
    return exclusive(() => moveClips(keys, direction));
  });
}
for (const button of [ui.deleteSelectedClips, ui.deleteAllClips]) {
  button.onclick = attempt(() => {
    const all = button === ui.deleteAllClips;
    const keys = new Set(selectedClips);
    return exclusive(async () => {
      const entries = all ? clips : clips.filter(clip => keys.has(clip.key));
      if (!entries.length) return;
      const count = entries.length === 1 ? '1 entry' : entries.length + ' entries';
      const target = all && entries.length > 1 ? 'all ' + count : count;
      const progress = entries.some(clip => clip.session && !clip.finalSent && !clip.review && !clip.videoId)
        ? ' Saved progress for unfinished transfers will be lost.' : '';
      if (!confirm('Delete ' + target + ' from this upload queue? Your source files and YouTube videos will stay.' + progress)) return;
      await deleteClips(entries);
      message('Deleted ' + count + ' from the upload queue.');
    });
  });
}
ui.queueOrder.onchange = attempt(async () => {
  const mode = ui.queueOrder.value;
  if (!mode) return;
  ui.queueOrder.value = '';
  await exclusive(async () => {
    const compare = mode === 'filename' ? compareClipPaths
      : mode === 'newest' ? (a, b) => clipDate(b) - clipDate(a) || compareClipPaths(a, b) : compareOldest;
    const order = [...clips].sort(compare);
    await save(alignQueueReleases(order));
    message('Upload order and release dates saved.');
  });
});
ui.reverseQueue.onclick = attempt(() => exclusive(async () => {
  const order = new Map(clips.map((clip, index) => [clip.key, index]));
  await save(alignQueueReleases(reorderPending(clips, (a, b) => order.get(b.key) - order.get(a.key))));
  message('Pending upload order reversed and release dates aligned.');
}));
ui.alignReleases.onclick = attempt(() => exclusive(async () => {
  await save(alignQueueReleases(clips));
  message('Pending release dates aligned with the upload order.');
}));
ui.mode.onchange = () => { ui.schedule.hidden = ui.mode.value !== 'schedule'; };
ui.saveBatch.onclick = () => {
  try {
    const saved = Object.fromEntries(batchFields.map(field => [field.id, field.value]));
    saved.continueDaily = ui.continueDaily.checked;
    localStorage.setItem(batchSettingsKey, JSON.stringify(saved));
    ui.batchStatus.textContent = 'Batch settings saved in this browser.';
  } catch {
    ui.batchStatus.textContent = 'Could not save batch settings in this browser.';
  }
};
for (const picker of [ui.folder, ui.files]) {
  picker.onchange = attempt(async () => {
    const selected = [...picker.files];
    picker.value = '';
    if (!selected.length) return;
    const folder = picker === ui.folder ? (selected[0].webkitRelativePath.split('/')[0] || 'Selected folder') : '';
    await importFiles(selected, folder, [], picker === ui.folder);
  });
}
ui.apply.onclick = attempt(() => exclusive(async () => {
  const config = settings(clips.filter(clip => clip.session || clip.videoId));
  let count = 0;
  const updated = clips.map(clip => {
    if (clip.session || clip.videoId) return clip;
    const copy = { ...clip };
    applySettings(copy, config, count++);
    return copy;
  });
  await save(alignQueueReleases(updated));
  message('Settings applied to ' + count + ' unstarted clip(s).');
}));
ui.verifyUploads.onclick = attempt(() => exclusive(async () => {
  message('Verifying saved uploads with YouTube…');
  const missing = await verifySavedUploads();
  message(missing ? missing + ' upload(s) could not be found. Check YouTube Studio before preparing a reupload.'
    : 'Upload verification finished.');
}));
ui.prune.onclick = attempt(() => exclusive(async () => {
  const uploaded = clips.filter(isUploadVerified);
  if (!uploaded.length) return;
  await deleteClips(uploaded);
  message('Removed ' + uploaded.length + ' uploaded clip(s) from the queue.');
}));
ui.start.onclick = attempt(runQueue);
ui.dismissBatch.onclick = attempt(() => exclusive(async () => {
  if (!batch) return;
  const keys = new Set(batch.keys);
  const remaining = clips.filter(clip => keys.has(clip.key) && !clip.videoId);
  if (remaining.length && !confirm('Close this batch? Its unfinished clips and saved transfer positions will stay in the queue.')) return;
  batch = undefined;
  await save();
  for (const clip of remaining) selectedClips.add(clip.key);
}));
ui.pause.onclick = () => {
  if (!running) return;
  paused = true;
  ui.pause.disabled = true;
  message('Pausing after the current request…');
  renderBatchReview();
  renderDashboard();
};

try {
  const saved = JSON.parse(localStorage.getItem(batchSettingsKey));
  if (typeof saved?.continueDaily === 'boolean') ui.continueDaily.checked = saved.continueDaily;
  for (const field of batchFields) {
    const value = saved?.[field.id];
    if (typeof value !== 'string') continue;
    if (field.options && !Array.from(field.options).some(option => option.value === value)) continue;
    field.value = value;
  }
  ui.mode.onchange();
} catch {
  ui.batchStatus.textContent = 'Could not load saved batch settings.';
}

try {
  ui.client.value = localStorage.getItem('shorts-client-id') || ui.client.defaultValue;
  ui.analyticsAccess.checked = localStorage.getItem('shorts-analytics-access') !== 'off';
  ui.analyticsAccess.onchange = () => {
    localStorage.setItem('shorts-analytics-access', ui.analyticsAccess.checked ? 'on' : 'off');
  };
  try { remembered = JSON.parse(localStorage.getItem('shorts-last-channel')); } catch {}
  if (remembered) {
    ui.loginHint.value = remembered.hint || '';
    ui.deviceSync.checked = Boolean(remembered.driveSync);
  }
  applyStoredQueue(await load());
  render();
} catch (error) {
  message('Could not open browser storage: ' + error.message);
}


void restoreConnection();
if (canRememberFolder) {
  void openBatchFolder(async () => {
    savedFolder = await storage('readonly', store => store.get(folderKey));
    if (!savedFolder) return;
    ui.reopenFolder.hidden = false;
    if (await savedFolder.queryPermission({ mode: 'read' }) === 'granted') return savedFolder;
    ui.folderStatus.textContent = savedFolder.name + ' · Open saved folder to allow access.';
  });
}

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {
    message('Offline startup could not be enabled. Queue changes still save in this browser.');
  });
}



// Keep the copyright year current without a manual release.
const copyrightYear = document.getElementById("copyrightYear");
function refreshCopyrightYear() { if (copyrightYear) copyrightYear.textContent = String(new Date().getFullYear()); }
refreshCopyrightYear();
window.addEventListener("focus", refreshCopyrightYear);
setInterval(refreshCopyrightYear, 60000);
