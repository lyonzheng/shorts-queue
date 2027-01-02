import { durationSeconds, formatDuration, videoRetention } from './video-retention.mjs?v=18';

const eastern = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function easternClock(value) {
  const parts = Object.fromEntries(eastern.formatToParts(new Date(value)).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function nextDailyRelease(last, now = Date.now()) {
  const day = 86400000;
  const lastWallTime = Date.parse(easternClock(last) + 'Z');
  const nowWallTime = Date.parse(easternClock(now) + 'Z');
  let wallTime = lastWallTime + Math.max(1, Math.floor((nowWallTime - lastWallTime) / day)) * day;
  for (;;) {
    const slot = new Date(wallTime).toISOString().slice(0, 16);
    if (easternTimestamp(slot) > now) return slot;
    wallTime += day;
  }
}

export function easternTimestamp(value) {
  const wallTime = Date.parse(value + 'Z');
  if (!Number.isFinite(wallTime)) return NaN;
  for (const hours of [4, 5]) {
    const candidate = wallTime + hours * 3600000;
    if (easternClock(candidate) === value) return candidate;
  }
  return NaN;
}

export function releaseAt(first, interval, index) {
  const wallTime = Date.parse(first + 'Z') + index * interval * 3600000;
  const timestamp = easternTimestamp(new Date(wallTime).toISOString().slice(0, 16));
  if (!Number.isFinite(timestamp) || timestamp <= Date.now()) {
    throw new Error('Choose future release slots that exist in Eastern Time. The spring clock change skips 2:00–2:59 a.m.');
  }
  return new Date(timestamp).toISOString();
}

const dateKey = value => easternClock(value).slice(0, 10);

// Shift calendar days, not 24-hour UTC intervals (which change local time at DST).
export function rescheduledRelease(at, days, time = '', now = Date.now()) {
  if (!Number.isSafeInteger(days) || Math.abs(days) > 3650 || (time && !/^\d{2}:\d{2}$/.test(time))) {
    throw new Error('Enter a whole number of days (up to 3,650) and a valid time.');
  }
  const wall = easternClock(at);
  const date = new Date(wall + 'Z');
  date.setUTCDate(date.getUTCDate() + days);
  const slot = date.toISOString().slice(0, 10) + 'T' + (time || wall.slice(11));
  // Preserve the actual instant on an unchanged ambiguous fall-back slot.
  const timestamp = slot === wall ? Date.parse(at) : easternTimestamp(slot);
  if (!Number.isFinite(timestamp) || timestamp <= now) {
    throw new Error('Every new release must be in the future and exist in Eastern Time.');
  }
  return new Date(timestamp).toISOString();
}

// Use the displayed order, never hidden search results, for range selection.
export function selectionRange(items, anchor, target, shift) {
  const end = items.findIndex(item => item.key === target);
  if (end === -1) return [];
  const start = shift ? items.findIndex(item => item.key === anchor) : -1;
  return items.slice(start === -1 ? end : Math.min(start, end), start === -1 ? end + 1 : Math.max(start, end) + 1);
}

// Calendar item and date checkboxes use the same chronological anchor.
// Date endpoints cover every release that day, including an empty last date.
export function calendarSelection(items, anchor, target, shift, checked) {
  function span(endpoint) {
    if (!endpoint) return null;
    if (endpoint.key !== undefined) {
      const index = items.findIndex(item => item.key === endpoint.key);
      return index < 0 ? null : { start: index, end: index + 1 };
    }
    if (!endpoint.day) return null;
    let start = items.findIndex(item => dateKey(item.at) >= endpoint.day);
    if (start < 0) start = items.length;
    let end = items.findIndex((item, index) => index >= start && dateKey(item.at) > endpoint.day);
    if (end < 0) end = items.length;
    return { start, end };
  }
  const to = span(target);
  if (!to) return { items: [], anchor, checked };
  const from = shift ? span(anchor) : null;
  if (!from) return { items: items.slice(to.start, to.end), anchor: target, checked };
  // Shift selects the inclusive range even if the endpoint was already checked.
  // Deselect individual items with a normal click, or use Clear.
  return { items: items.slice(Math.min(from.start, to.start), Math.max(from.end, to.end)), anchor, checked: true };
}

export function buildBulkChanges(items, { titleAppend = '', descriptionAppend = '', days = 0, time = '' }, now = Date.now()) {
  const changes = [];
  let skippedSchedule = 0;
  if (!Number.isSafeInteger(days) || Math.abs(days) > 3650) throw new Error('Enter a whole number of days (up to 3,650).');
  for (const item of items) {
    if (item.editable === false) continue;
    const patch = {};
    if (titleAppend) {
      patch.title = item.title + titleAppend;
      if (!patch.title.trim() || [...patch.title].length > 100 || /[<>]/.test(patch.title)) throw new Error(item.title + ': resulting title must be 1–100 characters without angle brackets.');
    }
    if (descriptionAppend) {
      patch.description = (item.description || '') + descriptionAppend.replace(/\r\n?/g, '\n');
      if (new TextEncoder().encode(patch.description).length > 5000 || /[<>]/.test(patch.description)) throw new Error(item.title + ': resulting description exceeds 5,000 bytes or contains angle brackets.');
    }
    if (days || time) {
      if (!item.scheduleEditable) skippedSchedule++;
      else {
        try {
          const release = rescheduledRelease(item.at, days, time, now);
          if (Date.parse(release) !== Date.parse(item.at)) {
            if (item.id && Date.parse(release) <= now + 60000) throw new Error('Choose YouTube release times at least one minute in the future.');
            patch.release = release;
          }
        } catch (error) { throw new Error(item.title + ': ' + error.message); }
      }
    }
    if (Object.keys(patch).length) changes.push({ ...item, patch });
  }
  return { changes, skippedSchedule };
}

// Build a minimal update preserving unrelated writable fields and reject stale previews.
export function bulkVideoUpdate(item, latest, channelId) {
  if (!latest || latest.id !== item.id || latest.snippet.channelId !== channelId) throw new Error('YouTube could not verify ownership.');
  const { patch } = item;
  const body = { id: item.id };
  if ('title' in patch || 'description' in patch) {
    const snippet = latest.snippet;
    if (('title' in patch && snippet.title !== item.title) || ('description' in patch && (snippet.description || '') !== (item.description || ''))) throw new Error('Title or description changed. Refresh before retrying.');
    const { categoryId, tags, defaultLanguage, defaultAudioLanguage } = snippet;
    body.snippet = { title: patch.title ?? snippet.title, description: patch.description ?? (snippet.description || ''), categoryId, tags, defaultLanguage, defaultAudioLanguage };
  }
  if ('release' in patch) {
    if (visibility(latest) !== 'Scheduled' || Date.parse(latest.status.publishAt) !== Date.parse(item.at)) throw new Error('Schedule changed. Refresh before retrying.');
    const { embeddable, publicStatsViewable, license, selfDeclaredMadeForKids } = latest.status;
    body.status = { privacyStatus: 'private', publishAt: patch.release, embeddable, publicStatsViewable, license, selfDeclaredMadeForKids };
  }
  return body;
}

const videoRelease = video => visibility(video) === 'Scheduled' ? video.status.publishAt : video.snippet.publishedAt;
export function draftEditBlock(clip) {
  if (clip.videoId) return 'Upload exists but has not been verified. Refresh from YouTube or verify it in the queue.';
  if (clip.review === 'missing') return 'Previous upload is unavailable. Check Studio, then use Prepare reupload in the queue if it is absent.';
  if (clip.review === 'uncertain') return 'YouTube may have received the upload. Check Studio, then use Prepare reupload only if it is absent.';
  if (clip.review === 'schedule') return 'The release time passed during upload. Check Studio before preparing a new release in the queue.';
  if (clip.finalSent) return 'The final upload request was sent, but the result is unconfirmed. Check Studio, then use Prepare reupload in the queue only if it is absent.';
  if (clip.review) return 'This upload needs review. Check Studio and the queue before editing.';
  if (clip.session) return 'This draft has a started upload. Finish it or review it in the queue before editing.';
  return '';
}
const remoteKey = id => 'video:' + id;
const draftKey = key => 'draft:' + key;
const analyticsPeriodKey = 'shorts-analytics-period';
const number = value => value == null ? '—' : Number(value).toLocaleString();
const visibility = video => video.status.privacyStatus === 'private' && video.status.publishAt
  ? 'Scheduled' : video.status.privacyStatus.replace(/^./, letter => letter.toUpperCase());

const editVisibility = status => status.privacyStatus === 'private' && status.publishAt ? 'scheduled' : status.privacyStatus;

function videoUpdate(original, current, values) {
  const body = { id: current.id };
  const before = original.snippet;
  const latest = current.snippet;
  const titleChanged = values.title !== before.title;
  const descriptionChanged = values.description !== (before.description || '');
  if (titleChanged || descriptionChanged) {
    if ((titleChanged && before.title !== latest.title) ||
        (descriptionChanged && (before.description || '') !== (latest.description || ''))) {
      throw new Error('The title or description changed on YouTube. Reload the video and try again.');
    }
    const { categoryId, tags, defaultLanguage, defaultAudioLanguage } = latest;
    const title = titleChanged ? values.title : latest.title;
    const description = descriptionChanged ? values.description : (latest.description || '');
    body.snippet = { title, description, categoryId, tags, defaultLanguage, defaultAudioLanguage };
  }
  const wasScheduled = editVisibility(original.status) === 'scheduled';
  const staysScheduled = values.visibility === 'scheduled';
  const dateChanged = wasScheduled && staysScheduled && values.release !== easternClock(original.status.publishAt);
  if (values.visibility !== editVisibility(original.status) || dateChanged) {
    if (!(wasScheduled && staysScheduled) && !['private', 'unlisted', 'public'].includes(values.visibility)) {
      throw new Error('Choose a valid visibility.');
    }
    if (original.status.privacyStatus !== current.status.privacyStatus || original.status.publishAt !== current.status.publishAt) {
      throw new Error('The visibility or schedule changed on YouTube. Reload the video and try again.');
    }
    const { embeddable, publicStatsViewable, license, selfDeclaredMadeForKids } = current.status;
    body.status = {
      privacyStatus: staysScheduled ? 'private' : values.visibility,
      ...(dateChanged ? { publishAt: releaseAt(values.release, 24, 0) } : {}),
      embeddable, publicStatsViewable, license, selfDeclaredMadeForKids,
    };
  }
  return body;
}

function element(tag, content) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  return node;
}

export function localVideoPreview(container, status) {
  let source;
  function clear() {
    container.replaceChildren();
    if (source) URL.revokeObjectURL(source);
    source = undefined;
    status.textContent = '';
  }
  return {
    clear,
    show(file) {
      clear();
      const player = element('video');
      player.controls = true;
      player.playsInline = true;
      player.preload = 'metadata';
      player.setAttribute('aria-label', file.name);
      source = URL.createObjectURL(file);
      const currentSource = source;
      player.addEventListener('error', () => {
        if (source === currentSource) status.textContent = 'This browser couldn’t play the selected file.';
      });
      player.src = source;
      container.append(player);
      status.textContent = 'Original file: ' + file.name;
    },
  };
}

const videoIdPattern = /^[\w-]{11}$/;
const videoPageHash = id => '#video/' + encodeURIComponent(id);

function safeThumbnail(video, className = 'latest-preview') {
  const thumbnails = video?.snippet?.thumbnails;
  const address = thumbnails?.medium?.url || thumbnails?.default?.url;
  if (!address) return;
  let url;
  try { url = new URL(address); } catch { return; }
  if (url.protocol !== 'https:' || !['i.ytimg.com', 'img.youtube.com'].includes(url.hostname)) return;
  const image = element('img');
  image.alt = '';
  image.className = className;
  image.loading = 'lazy';
  image.onerror = () => image.remove();
  image.src = url.href;
  return image;
}

export function videoPageLink(id, title, video) {
  const link = element('a', title);
  link.href = videoPageHash(id);
  const thumbnail = safeThumbnail(video, 'video-row-thumbnail');
  if (thumbnail) {
    link.className = 'video-row-link';
    link.replaceChildren(thumbnail, element('span', title));
  }
  return link;
}

function tableRow(body, values) {
  const row = body.insertRow();
  row.setAttribute('role', 'row');
  for (const [index, value] of values.entries()) {
    const cell = row.insertCell();
    cell.dataset.label = body.closest('table').tHead.rows[0].cells[index].textContent;
    cell.setAttribute('role', 'cell');
    if (value instanceof Node) cell.append(value);
    else cell.textContent = value;
  }
}

function videoId(input) {
  const value = input.trim();
  if (videoIdPattern.test(value)) return value;
  try {
    const url = new URL(value);
    const parts = url.pathname.split('/');
    const id = url.hostname === 'youtu.be' ? parts[1]
      : ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)
        ? url.searchParams.get('v') || (parts[1] === 'shorts' ? parts[2] : '') : '';
    if (videoIdPattern.test(id)) return id;
  } catch {}
  throw new Error('Enter a YouTube video ID, watch link, or Shorts link.');
}

export function dashboard(ui, { request, currentClips, currentChannel, uploadState, authorizeVideoEditing, originalVideoFile, onMissingVideo, saveBulkEdits }) {
  let month = dateKey(Date.now()).slice(0, 7);
  let selectedDay = dateKey(Date.now());
  let activeView;
  const selectionAnchors = new Map();
  const selectedReleases = new Map();
  let bulkJob;
  let bulkOpening = false;
  let calendarLoading = false;
  let calendarLoadError = '';
  let calendarGridSignature;
  let calendarAgendaSignature;
  let calendarPreviewSignature;
  const mobileViewport = matchMedia('(max-width: 640px)');
  const moreButton = ui.mobileMore;
  const nav = moreButton.closest('nav');
  function closeMore() {
    moreButton.setAttribute('aria-expanded', 'false');
    nav.classList.remove('more-open');
  }
  moreButton.onclick = () => {
    const open = !nav.classList.contains('more-open');
    nav.classList.toggle('more-open', open);
    moreButton.setAttribute('aria-expanded', String(open));
  };
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && nav.classList.contains('more-open')) {
      closeMore();
      moreButton.focus();
    }
  });
  document.addEventListener('click', event => {
    if (!nav.contains(event.target)) closeMore();
  });
  mobileViewport.addEventListener('change', closeMore);
  let channelKey;
  let videos = new Map();
  let nextContent;
  let contentChannel;
  let historyRequest;
  let firstContentRequest;
  let nextComments;
  let commentTarget;
  let communityChannel = null;
  let communityRequest = 0;
  let communityBusy = false;
  let communityThreads = [];
  let communityVideos = new Map();
  let communityLoaded = false;
  let dailyReport;
  let analyticsChannel;
  let analyticsRequest;
  let activeVideoId;
  let videoRequest;
  const originalPreview = localVideoPreview(ui.videoPreview, ui.videoPreviewStatus);
  const retention = videoRetention(ui, request);
  const tabs = document.querySelectorAll('[data-view]');
  const viewsByRoute = new Map(Array.from(tabs, tab => [
    tab.dataset.view.replace(/-view$/, ''), tab.dataset.view,
  ]));

  function resetChannel() {
    const id = currentChannel()?.id;
    if (channelKey === id) return;
    channelKey = id;
    videos = new Map();
    selectedReleases.clear();
    selectionAnchors.clear();
    if (!bulkJob?.saving && ui.bulkScheduleDialog.open) ui.bulkScheduleDialog.close();
    nextContent = nextComments = dailyReport = null;
    communityRequest++;
    communityBusy = false;
    ui.loadComments.disabled = false;
    communityThreads = [];
    communityVideos = new Map();
    communityLoaded = false;
    communityChannel = null;
    ui.communityCount.textContent = '';
    ui.communityCommentCount.textContent = ui.communityViews.textContent = '—';
    ui.communityStatsStatus.textContent = '';
    ui.moreComments.hidden = true;
    contentChannel = null;
    for (const area of [ui.contentRows, ui.analyticsTotals, ui.analyticsRows, ui.commentRows]) area.replaceChildren();
    for (const status of [ui.contentStatus, ui.analyticsStatus, ui.commentStatus]) status.textContent = '';
    ui.moreContent.disabled = ui.moreComments.disabled = ui.downloadAnalytics.disabled = true;
  }

  function videoEntry(video) {
    const state = visibility(video);
    return {
      key: remoteKey(video.id), at: videoRelease(video), title: video.snippet.title, state,
      id: video.id, video, description: video.snippet.description || '', editable: video.snippet.channelId === currentChannel()?.id,
      scheduleEditable: state === 'Scheduled' && video.snippet.channelId === currentChannel()?.id,
    };
  }

  function draftEntry(clip) {
    const editBlock = draftEditBlock(clip);
    return { key: draftKey(clip.key), clipKey: clip.key, at: clip.release, title: clip.title,
      state: clip.videoId ? 'Upload unverified' : 'Local draft', id: clip.videoId, description: clip.description || '',
      editable: !editBlock, scheduleEditable: !editBlock, editBlock };
  }

  // Keep selection independent of edit eligibility, even for drafts in other months.
  function refreshSelected() {
    if (!selectedReleases.size) return;
    const current = new Map();
    for (const video of videos.values()) current.set(remoteKey(video.id), videoEntry(video));
    for (const clip of currentClips()) current.set(draftKey(clip.key), draftEntry(clip));
    for (const key of selectedReleases.keys()) {
      if (current.has(key)) selectedReleases.set(key, current.get(key));
      else selectedReleases.delete(key);
    }
  }

  function calendarEntries() {
    const entries = new Map();
    function add(item) {
      if (!Number.isFinite(Date.parse(item.at))) return;
      const key = dateKey(item.at);
      if (!key.startsWith(month)) return;
      if (!entries.has(key)) entries.set(key, []);
      entries.get(key).push(item);
    }
    for (const video of videos.values()) {
      if (['Scheduled', 'Public'].includes(visibility(video))) add(videoEntry(video));
    }
    for (const clip of currentClips()) {
      if (!clip.release || (clip.videoId && videos.has(clip.videoId))) continue;
      add(draftEntry(clip));
    }
    for (const items of entries.values()) items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.key.localeCompare(b.key));
    return entries;
  }

  function filteredContent() {
    const query = ui.contentSearch.value.trim().toLowerCase();
    const filter = ui.contentFilter.value;
    return [...videos.values()].filter(video => (!filter || visibility(video) === filter)
      && video.snippet.title.toLowerCase().includes(query));
  }

  function calendarOrder(entries = calendarEntries()) {
    return [...entries.values()].flat().sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.key.localeCompare(b.key));
  }

  function setSelected(items, checked) {
    for (const item of items) {
      if (checked) selectedReleases.set(item.key, item);
      else selectedReleases.delete(item.key);
    }
    updateSelectionTools(calendarEntries());
  }

  function applyCalendarSelection(target, checked, shift, order = calendarOrder()) {
    const scope = 'calendar:' + month;
    const result = calendarSelection(order, selectionAnchors.get(scope), target, shift, checked);
    selectionAnchors.set(scope, result.anchor);
    setSelected(result.items, result.checked);
  }

  function selectCheckbox(item, scope, order) {
    const box = element('input');
    box.type = 'checkbox';
    box.className = 'schedule-checkbox';
    box.dataset.selectionKey = item.key;
    box.setAttribute('aria-label', 'Select ' + item.title);
    box.checked = selectedReleases.has(item.key);
    const isCalendar = scope.startsWith('calendar:');
    box.disabled = Boolean(bulkJob?.saving || bulkOpening);
    if (!item.editable) box.title = item.editBlock || 'This video cannot be edited on the connected channel.';
    box.onclick = event => {
      if (isCalendar) {
        applyCalendarSelection({ key: item.key }, box.checked, event.shiftKey, order());
        return;
      }
      const range = selectionRange(order(), selectionAnchors.get(scope), item.key, event.shiftKey);
      if (!event.shiftKey || !range.some(entry => entry.key === selectionAnchors.get(scope))) selectionAnchors.set(scope, item.key);
      setSelected(range, box.checked);
    };
    return box;
  }

  function updateSelectionTools(entries) {
    refreshSelected();
    const count = selectedReleases.size;
    const blockedCount = [...selectedReleases.values()].filter(item => !item.editable).length;
    const summary = count + ' selected' + (blockedCount ? ' (' + blockedCount + ' not editable)' : '');
    const locked = Boolean(bulkJob?.saving || bulkOpening);
    for (const box of document.querySelectorAll('[data-selection-key]')) {
      box.checked = selectedReleases.has(box.dataset.selectionKey);
      box.disabled = locked;
    }
    for (const box of ui.calendarGrid.querySelectorAll('[data-selection-day]')) {
      const eligible = entries.get(box.dataset.selectionDay) || [];
      const checked = eligible.filter(item => selectedReleases.has(item.key)).length;
      box.checked = eligible.length > 0 && checked === eligible.length;
      box.indeterminate = checked > 0 && checked < eligible.length;
      const cell = box.closest('.day');
      cell.classList.toggle('day-selected', checked > 0);
      box.disabled = locked || !eligible.length;
    }
    for (const [prefix, visible] of [
      ['calendar', calendarOrder(entries)],
      ['content', filteredContent().map(videoEntry)],
    ]) {
      const eligible = visible;
      const all = eligible.length > 0 && eligible.every(item => selectedReleases.has(item.key));
      const controls = [ui[prefix + 'SelectAll'], ui[prefix + 'Clear'], ui[prefix + 'Reschedule']];
      controls[0].textContent = all ? (prefix === 'calendar' ? 'Deselect month' : 'Deselect visible') : (prefix === 'calendar' ? 'Select month' : 'Select visible');
      controls[0].disabled = locked || !eligible.length;
      controls[0].onclick = () => { selectionAnchors.clear(); setSelected(eligible, !all); };
      controls[1].disabled = locked || !count;
      controls[2].disabled = locked || !count;
      ui[prefix + 'Selected'].textContent = summary + (count && eligible.filter(item => selectedReleases.has(item.key)).length !== count ? ' (includes other dates/views)' : '');
      controls[2].textContent = count ? 'Actions (' + count + ')' : 'Actions';
    }
    ui.calendarPreviewSelected.textContent = summary;
    ui.calendarPreviewActions.textContent = count ? 'Actions (' + count + ')' : 'Actions';
    ui.calendarPreviewActions.disabled = locked || !count;
  }

  function dayHeading(key) {
    return new Date(key + 'T12:00:00Z').toLocaleDateString(undefined, {
      weekday: 'short', month: 'long', day: 'numeric', timeZone: 'UTC',
    });
  }

  function releaseCards(items) {
    const list = element('ul');
    list.className = 'schedule-previews';
    for (const item of items) {
      const row = element('li');
      row.append(selectCheckbox(item, 'calendar:' + month, () => calendarOrder()));
      const link = item.id ? videoPageLink(item.id, item.title, item.video) : element('a', item.title);
      if (!item.id) link.href = '#queue';
      link.classList.add('schedule-preview-link');
      if (!link.querySelector('img')) {
        const placeholder = element('span', '▶');
        placeholder.className = 'schedule-placeholder';
        placeholder.setAttribute('aria-hidden', 'true');
        link.prepend(placeholder);
      }
      if (link.childNodes.length && link.lastChild.nodeType === 3) {
        const title = element('span', link.lastChild.textContent);
        link.lastChild.replaceWith(title);
      }
      const details = element('div');
      details.append(link, element('small', easternClock(item.at).slice(11) + ' ET · ' + item.state + (item.editable ? '' : ' · Locked')));
      link.addEventListener('click', () => { if (ui.calendarPreviewDialog.open) ui.calendarPreviewDialog.close(); });
      row.append(details);
      list.append(row);
    }
    return items.length ? list : element('p', 'No releases on this date.');
  }

  function renderCalendar() {
    resetChannel();
    ui.calendarMonth.textContent = new Date(month + '-01T12:00:00Z').toLocaleDateString(undefined, {
      month: 'long', year: 'numeric', timeZone: 'UTC',
    });
    const entries = calendarEntries();
    ui.calendarNote.textContent = calendarLoading ? 'Loading YouTube schedule…' : videos.size
      ? 'Showing local drafts and loaded YouTube videos. All dates are Eastern Time.'
      : 'Showing local queue dates. Connect YouTube and refresh to include its schedule.';
    if (!calendarLoading && currentChannel() && nextContent) ui.calendarNote.textContent += ' More history is available.';
    if (!calendarLoading && calendarLoadError) ui.calendarNote.textContent += ' Refresh failed: ' + calendarLoadError;
    ui.refreshCalendar.disabled = calendarLoading || !currentChannel() || Boolean(bulkJob?.saving);
    const first = new Date(month + '-01T12:00:00Z');
    if (!selectedDay.startsWith(month)) selectedDay = month + '-01';
    const items = entries.get(selectedDay) || [];
    // Compare only rendered fields. Background queue/API refreshes frequently produce
    // new objects with identical data; replacing those checkboxes can swallow a click.
    const renderedFields = rows => rows.map(item => [
      item.key, item.at, item.title, item.state, item.editable, item.editBlock, item.id,
      item.video?.snippet?.thumbnails,
    ]);
    const agendaSignature = JSON.stringify([selectedDay, renderedFields(items)]);
    if (calendarAgendaSignature !== agendaSignature) {
      calendarAgendaSignature = agendaSignature;
      ui.calendarAgenda.replaceChildren(element('h3', dayHeading(selectedDay)), releaseCards(items));
    }
    if (ui.calendarPreviewDialog.open && calendarPreviewSignature !== agendaSignature) {
      calendarPreviewSignature = agendaSignature;
      ui.calendarPreviewTitle.textContent = dayHeading(selectedDay);
      ui.calendarPreviewItems.replaceChildren(releaseCards(items));
    }
    const gridSignature = JSON.stringify([month, renderedFields(calendarOrder(entries))]);
    if (calendarGridSignature === gridSignature) {
      for (const button of ui.calendarGrid.querySelectorAll('.calendar-day')) {
        button.setAttribute('aria-pressed', String(button.dataset.day === selectedDay));
      }
      updateSelectionTools(entries);
      return;
    }
    calendarGridSignature = gridSignature;
    ui.calendarGrid.replaceChildren(...['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => element('strong', day)));
    for (let offset = 0; offset < first.getUTCDay(); offset++) ui.calendarGrid.append(element('span'));
    for (const day = new Date(first); day.toISOString().startsWith(month); day.setUTCDate(day.getUTCDate() + 1)) {
      const cell = element('div');
      cell.className = 'day';
      const key = day.toISOString().slice(0, 10);
      const releases = entries.get(key) || [];
      const eligible = releases;
      const button = element('button', String(day.getUTCDate()));
      button.className = 'calendar-day';
      button.dataset.day = key;
      button.type = 'button';
      button.setAttribute('aria-label', key + ', ' + releases.length + ' release(s)');
      button.setAttribute('aria-pressed', String(key === selectedDay));
      if (releases.length) {
        button.classList.add('has-releases');
        button.append(element('small', String(releases.length)));
      }
      button.onclick = event => {
        if (event.shiftKey) {
          applyCalendarSelection({ day: key }, true, true);
          return;
        }
        selectedDay = key;
        renderCalendar();
        ui.calendarPreviewTitle.textContent = dayHeading(key);
        ui.calendarPreviewItems.replaceChildren(releaseCards(calendarEntries().get(key) || []));
        calendarPreviewSignature = undefined;
        if (!ui.calendarPreviewDialog.open) ui.calendarPreviewDialog.showModal();
      };
      const dayHeader = element('div');
      dayHeader.className = 'calendar-day-header';
      dayHeader.append(button);
      if (eligible.length) {
        const dayBox = element('input');
        dayBox.type = 'checkbox';
        dayBox.className = 'schedule-checkbox calendar-date-checkbox';
        // Desktop shows each video's checkbox; a single release needs no duplicate day checkbox.
        dayBox.classList.toggle('single-release', eligible.length === 1);
        dayBox.dataset.selectionDay = key;
        dayBox.setAttribute('aria-label', 'Select all releases on ' + key);
        dayBox.onclick = event => {
          applyCalendarSelection({ day: key }, dayBox.checked, event.shiftKey);
        };
        dayHeader.append(dayBox);
      }
      cell.append(dayHeader);
      const list = element('ul');
      for (const item of releases) {
        const row = element('li');
        row.className = 'calendar-release-item';
        const info = element('div');
        const title = item.id ? videoPageLink(item.id, item.title) : element('a', item.title);
        if (!item.id) title.href = '#queue';
        info.append(title, element('small', easternClock(item.at).slice(11) + ' · ' + item.state + (item.editable ? '' : ' · Locked')));
        row.append(selectCheckbox(item, 'calendar:' + month, () => calendarOrder()), info);
        list.append(row);
      }
      if (list.children.length) cell.append(list);
      ui.calendarGrid.append(cell);
    }
    updateSelectionTools(entries);
  }

  function changeMonth(delta) {
    const date = new Date(month + '-01T12:00:00Z');
    date.setUTCMonth(date.getUTCMonth() + delta);
    month = date.toISOString().slice(0, 7);
    renderCalendar();
  }

  async function api(method, params) {
    return request('https://www.googleapis.com/youtube/v3/' + method + '?' + new URLSearchParams(params));
  }

  async function videoDetails(ids, includeDuration = false) {
    if (!ids.length) return [];
    const part = 'snippet,status,statistics' + (includeDuration ? ',contentDetails' : '');
    const data = await api('videos', { part, id: ids.join(',') });
    if (!Array.isArray(data.items)) throw new Error('YouTube returned an incomplete video list.');
    return data.items;
  }

  async function renderVideo(updatedVideo) {
    if (ui['video-view'].hidden) return;
    const id = activeVideoId;
    const channel = currentChannel();
    if (videoRequest && videoRequest.id === id && videoRequest.channel === channel) {
      ui.videoPlayOriginal.hidden = !originalVideoFile(id);
      return;
    }
    const job = { id, channel };
    videoRequest = job;
    retention.reset();
    ui.videoTitle.textContent = 'Video details';
    document.title = 'Video details · Shorts Queue';
    ui.videoDetails.hidden = ui.videoConnect.hidden = ui.videoRetry.hidden = true;
    ui.videoEditor.hidden = true;
    ui.videoEditStatus.textContent = '';
    originalPreview.clear();
    if (!videoIdPattern.test(id)) {
      ui.videoStatus.textContent = 'This link doesn’t contain a valid YouTube video ID.';
      return;
    }
    if (!channel) {
      ui.videoStatus.textContent = 'Connect your YouTube account to see this video’s details.';
      ui.videoConnect.hidden = false;
      return;
    }
    ui.videoStatus.textContent = 'Loading video details…';
    try {
      const video = updatedVideo || (await videoDetails([id], true))[0];
      const isCurrent = () => videoRequest === job && currentChannel() === channel;
      if (!isCurrent()) return;
      if (!video) {
        ui.videoStatus.textContent = 'YouTube couldn’t find this video for the connected account.';
        onMissingVideo(id);
        return;
      }
      const { snippet, status, statistics } = video;
      ui.videoTitle.textContent = snippet.title;
      document.title = snippet.title + ' · Shorts Queue';
      ui.videoVisibility.textContent = visibility(video);
      const date = videoRelease(video);
      const duration = durationSeconds(video.contentDetails?.duration);
      ui.videoDuration.hidden = !duration;
      ui.videoDuration.textContent = duration ? formatDuration(duration) : '';
      ui.videoDate.hidden = !date;
      if (date) {
        ui.videoDate.dateTime = date;
        ui.videoDate.textContent = easternClock(date).replace('T', ' ') + ' ET';
      }
      ui.videoViews.textContent = number(statistics?.viewCount);
      ui.videoLikes.textContent = number(statistics?.likeCount);
      ui.videoComments.textContent = number(statistics?.commentCount);
      ui.videoDescription.textContent = snippet.description || '';
      ui.videoDescriptionBlock.hidden = !snippet.description;
      ui.videoEdit.hidden = snippet.channelId !== channel.id;
      ui.videoEdit.href = 'https://studio.youtube.com/video/' + encodeURIComponent(id) + '/edit';
      if (snippet.channelId === channel.id) {
        job.video = video;
        ui.videoEditor.hidden = false;
        ui.videoAuthorizeEdit.hidden = Boolean(channel.canEditVideos);
        ui.videoEditForm.hidden = !channel.canEditVideos;
        ui.videoEditFields.disabled = false;
        ui.videoEditTitle.value = snippet.title;
        ui.videoEditDescription.value = snippet.description || '';
        ui.videoEditVisibility.value = editVisibility(status);
        ui.videoEditSchedule.hidden = editVisibility(status) !== 'scheduled';
        ui.videoEditRelease.value = status.publishAt ? easternClock(status.publishAt) : '';
        ui.videoEditVisibility.onchange();
      }
      const watchable = ['public', 'unlisted'].includes(status.privacyStatus);
      const embeddable = watchable && status.embeddable;
      ui.videoWatch.hidden = !watchable;
      ui.videoWatch.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(id);
      ui.videoPlayYouTube.hidden = !embeddable;
      ui.videoPlayOriginal.hidden = !originalVideoFile(id);
      if (!embeddable) {
        ui.videoPreviewStatus.textContent = watchable
          ? 'This video can be watched on YouTube or previewed from its original file.'
          : 'Preview the original file here, or open the video in YouTube Studio.';
      }
      const image = safeThumbnail(video);
      if (image) ui.videoPreview.append(image);
      ui.videoPlayYouTube.onclick = () => {
        if (!isCurrent() || !embeddable) return;
        originalPreview.clear();
        const player = element('iframe');
        player.src = 'https://www.youtube.com/embed/' + encodeURIComponent(id);
        player.title = snippet.title;
        player.allowFullscreen = true;
        player.referrerPolicy = 'strict-origin-when-cross-origin';
        ui.videoPreview.append(player);
        player.focus();
      };
      ui.videoDetails.hidden = false;
      ui.videoStatus.textContent = '';
      retention.show(video, channel, isCurrent);
    } catch (error) {
      if (videoRequest !== job || currentChannel() !== channel) return;
      ui.videoStatus.textContent = error.message;
      ui.videoRetry.hidden = false;
    }
  }

  ui.videoPlayOriginal.onclick = () => {
    const file = originalVideoFile(activeVideoId);
    if (file) originalPreview.show(file);
  };
  ui.videoChoosePreview.onclick = () => ui.videoPreviewFile.click();
  ui.videoPreviewFile.onchange = () => {
    const [file] = ui.videoPreviewFile.files;
    ui.videoPreviewFile.value = '';
    if (file && !ui.videoDetails.hidden && !ui['video-view'].hidden) originalPreview.show(file);
  };

  ui.videoAuthorizeEdit.onclick = async () => {
    const id = activeVideoId;
    ui.videoAuthorizeEdit.disabled = true;
    try {
      await authorizeVideoEditing();
    } catch (error) {
      if (!ui['video-view'].hidden && activeVideoId === id) ui.videoEditStatus.textContent = error.message;
    } finally {
      ui.videoAuthorizeEdit.disabled = false;
    }
  };
  ui.videoEditVisibility.onchange = () => {
    const showRelease = ui.videoEditVisibility.value === 'scheduled';
    ui.videoEditReleaseField.hidden = !showRelease;
    ui.videoEditRelease.required = showRelease;
    ui.videoEditScheduleWarning.hidden = ui.videoEditSchedule.hidden || showRelease;
  };
  ui.videoEditForm.onsubmit = async event => {
    event.preventDefault();
    const job = videoRequest;
    if (!job?.video || job.saving || !job.channel.canEditVideos || job.channel !== currentChannel()) return;
    const values = {
      title: ui.videoEditTitle.value.trim(),
      description: ui.videoEditDescription.value.replace(/\r\n?/g, '\n'),
      visibility: ui.videoEditVisibility.value,
      release: ui.videoEditRelease.value,
    };
    job.saving = true;
    ui.videoEditFields.disabled = true;
    const isCurrent = () => videoRequest === job && currentChannel() === job.channel;
    try {
      if (!values.title || [...values.title].length > 100 || /[<>]/.test(values.title)) {
        throw new Error('Use a title of 1 to 100 characters without angle brackets.');
      }
      if (new TextEncoder().encode(values.description).length > 5000 || /[<>]/.test(values.description)) {
        throw new Error('Use a description of up to 5,000 bytes without angle brackets.');
      }
      if (Object.keys(videoUpdate(job.video, job.video, values)).length === 1) {
        ui.videoEditStatus.textContent = 'No changes to save.';
        return;
      }
      ui.videoEditStatus.textContent = 'Saving changes on YouTube…';
      const [latest] = await videoDetails([job.id], true);
      if (!isCurrent()) return;
      if (latest?.snippet.channelId !== job.channel.id) throw new Error('YouTube could not verify ownership of this video.');
      const body = videoUpdate(job.video, latest, values);
      const part = Object.keys(body).filter(key => key !== 'id').join(',');
      const response = await request('https://www.googleapis.com/youtube/v3/videos?' + new URLSearchParams({ part }), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (currentChannel() !== job.channel) return;
      const updated = { ...latest, ...response };
      videos.set(updated.id, updated);
      if (communityVideos.has(updated.id)) communityVideos.set(updated.id, updated);
      renderContent();
      renderUpcoming();
      if (!isCurrent()) return;
      videoRequest = null;
      await renderVideo(updated);
      if (videoRequest?.video === updated) ui.videoEditStatus.textContent = 'Changes saved on YouTube.';
    } catch (error) {
      if (isCurrent()) ui.videoEditStatus.textContent = error.message;
    } finally {
      job.saving = false;
      if (isCurrent()) ui.videoEditFields.disabled = false;
    }
  };

  function renderContent() {
    ui.contentRows.replaceChildren();
    for (const video of filteredContent()) {
      const item = videoEntry(video);
      const title = element('div');
      title.className = 'content-select-row';
      title.append(selectCheckbox(item, 'content', () => filteredContent().map(videoEntry)));
      title.append(videoPageLink(video.id, video.snippet.title, video));
      tableRow(ui.contentRows, [
        title, item.state,
        Number.isFinite(Date.parse(item.at)) ? easternClock(item.at).replace('T', ' ') + ' ET' : '—',
        number(video.statistics?.viewCount), number(video.statistics?.likeCount), number(video.statistics?.commentCount),
      ]);
    }
    ui.moreContent.disabled = Boolean(historyRequest) || !nextContent;
    renderCalendar();
  }

  ui.calendarClear.onclick = ui.contentClear.onclick = () => { selectedReleases.clear(); selectionAnchors.clear(); updateSelectionTools(calendarEntries()); };
  ui.closeCalendarPreview.onclick = () => ui.calendarPreviewDialog.close();
  ui.closeBulkSchedule.onclick = () => { if (!bulkJob?.saving) ui.bulkScheduleDialog.close(); };
  ui.bulkScheduleDialog.addEventListener('cancel', event => { if (bulkJob?.saving) event.preventDefault(); });

  function previewSchedule() {
    if (!bulkJob || bulkJob.saving) return;
    const options = {
      titleAppend: ui.bulkTitleAppend.value,
      descriptionAppend: ui.bulkDescriptionAppend.value,
      days: ui.bulkScheduleDays.disabled ? 0 : ui.bulkScheduleDays.valueAsNumber,
      time: ui.bulkScheduleTime.disabled ? '' : ui.bulkScheduleTime.value,
    };
    ui.bulkSchedulePreview.replaceChildren();
    ui.bulkScheduleApply.disabled = true;
    if (!bulkJob.items.length) {
      bulkJob.changes = [];
      ui.bulkScheduleStatus.textContent = 'None of the selected videos can be edited right now.';
      ui.bulkScheduleApply.textContent = 'Apply changes';
      return;
    }
    try {
      const { changes, skippedSchedule } = buildBulkChanges(bulkJob.items, options);
      for (const item of changes) {
        const row = element('div');
        row.append(element('strong', item.title));
        if ('title' in item.patch) row.append(element('small', 'Title → ' + item.patch.title));
        if ('description' in item.patch) {
          const details = element('details');
          details.append(element('summary', 'Description preview'));
          const before = element('pre', item.description || '(empty)');
          const after = element('pre', item.patch.description);
          details.append(element('small', 'Before'), before, element('small', 'After'), after);
          row.append(details);
        }
        if ('release' in item.patch) row.append(element('small', easternClock(item.at).replace('T', ' ') + ' → ' + easternClock(item.patch.release).replace('T', ' ') + ' ET'));
        ui.bulkSchedulePreview.append(row);
      }
      bulkJob.changes = changes;
      ui.bulkScheduleStatus.textContent = (changes.length ? changes.length + ' video(s) will change. Other settings stay unchanged.' : 'Enter text or shift a schedule to preview changes.') + (skippedSchedule ? ' Schedule changes skipped for ' + skippedSchedule + ' non-scheduled video(s).' : '');
      ui.bulkScheduleApply.disabled = !changes.length;
      ui.bulkScheduleApply.textContent = 'Apply ' + changes.length + ' change(s)';
    } catch (error) {
      bulkJob.changes = [];
      ui.bulkScheduleStatus.textContent = error.message;
    }
  }

  for (const input of [ui.bulkTitleAppend, ui.bulkDescriptionAppend, ui.bulkScheduleDays, ui.bulkScheduleTime]) input.oninput = previewSchedule;
  for (const [button, days] of [[ui.bulkScheduleEarlier, -1], [ui.bulkScheduleLater, 1]]) {
    button.onclick = () => { ui.bulkScheduleDays.value = days; previewSchedule(); };
  }

  async function openBulkSchedule() {
    if (!selectedReleases.size || bulkJob?.saving || bulkOpening || ui.bulkScheduleDialog.open) return;
    refreshSelected();
    const selected = [...selectedReleases.values()];
    const items = selected.filter(item => item.editable);
    const blocked = selected.filter(item => !item.editable);
    const channel = currentChannel();
    if (items.some(item => item.id) && !channel?.canEditVideos) {
      bulkOpening = true;
      updateSelectionTools(calendarEntries());
      try {
        await authorizeVideoEditing();
        if (currentChannel()?.id !== channel?.id) throw new Error('The connected channel changed. Select your videos again.');
      } catch (error) {
        bulkOpening = false;
        updateSelectionTools(calendarEntries());
        ui.calendarSelected.textContent = ui.contentSelected.textContent = ui.calendarPreviewSelected.textContent = error.message;
        return;
      }
      bulkOpening = false;
      updateSelectionTools(calendarEntries());
    }
    bulkJob = { items, channel: currentChannel(), changes: [] };
    const scheduleCount = items.filter(item => item.scheduleEditable).length;
    ui.bulkScheduleTitle.textContent = 'Bulk edit ' + selected.length + ' selected video(s)';
    ui.bulkBlocked.hidden = !blocked.length;
    ui.bulkReviewQueue.hidden = !blocked.some(item => item.clipKey);
    ui.bulkBlocked.replaceChildren(...blocked.map(item =>
      element('li', item.title + ': ' + (item.editBlock || 'This video cannot be edited on the connected channel.'))));
    ui.bulkTitleAppend.value = ui.bulkDescriptionAppend.value = '';
    ui.bulkScheduleDays.value = '0';
    ui.bulkScheduleTime.value = '';
    ui.bulkScheduleFields.disabled = !items.length;
    for (const input of [ui.bulkScheduleDays, ui.bulkScheduleTime, ui.bulkScheduleEarlier, ui.bulkScheduleLater]) input.disabled = !scheduleCount;
    ui.bulkScheduleEligible.textContent = scheduleCount + ' of ' + selected.length + ' selected videos have editable schedules.';
    ui.closeBulkSchedule.disabled = false;
    if (ui.calendarPreviewDialog.open) ui.calendarPreviewDialog.close();
    previewSchedule();
    ui.bulkScheduleDialog.showModal();
  }

  ui.calendarReschedule.onclick = ui.contentReschedule.onclick = ui.calendarPreviewActions.onclick = openBulkSchedule;
  ui.bulkReviewQueue.onclick = () => {
    if (bulkJob?.saving) return;
    ui.bulkScheduleDialog.close();
    navigate('#queue');
  };

  ui.bulkScheduleForm.onsubmit = async event => {
    event.preventDefault();
    const job = bulkJob;
    if (!job || job.saving || !job.changes.length) return;
    if (uploadState().running) {
      ui.bulkScheduleStatus.textContent = 'Pause or finish the current upload before bulk editing.';
      return;
    }
    job.saving = true;
    ui.closeBulkSchedule.disabled = ui.bulkScheduleFields.disabled = ui.bulkScheduleApply.disabled = true;
    const remote = job.changes.filter(item => item.id);
    const drafts = job.changes.filter(item => !item.id);
    const results = [];
    const failures = [];
    try {
      if (historyRequest) await historyRequest.promise;
      const latest = new Map();
      if (remote.length && (!job.channel?.canEditVideos || currentChannel() !== job.channel)) throw new Error('Reconnect the selected YouTube channel before editing.');
      for (let start = 0; start < remote.length; start += 50) {
        for (const video of await videoDetails(remote.slice(start, start + 50).map(item => item.id))) latest.set(video.id, video);
      }
      const bodies = new Map();
      for (const item of remote) {
        try { bodies.set(item.id, bulkVideoUpdate(item, latest.get(item.id), job.channel.id)); }
        catch (error) { throw new Error(item.title + ': ' + error.message); }
      }
      if (job.changes.some(item => item.patch.release && Date.parse(item.patch.release) <= Date.now())) throw new Error('A new release time has passed. Choose future times.');
      for (const item of remote) {
        if (currentChannel() !== job.channel) { failures.push(item.title + ': channel disconnected or changed.'); continue; }
        try {
          if (item.patch.release && Date.parse(item.patch.release) <= Date.now() + 60000) throw new Error('The new release is less than a minute away. Choose a later time to avoid immediate publication.');
          ui.bulkScheduleStatus.textContent = 'Saving ' + (results.length + failures.length + 1) + ' of ' + remote.length + ' on YouTube…';
          const video = latest.get(item.id);
          const body = bodies.get(item.id);
          const part = Object.keys(body).filter(key => key !== 'id').join(',');
          const response = await request('https://www.googleapis.com/youtube/v3/videos?' + new URLSearchParams({ part }), {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
          });
          if (('title' in item.patch && response.snippet?.title !== item.patch.title) ||
              ('description' in item.patch && response.snippet?.description !== item.patch.description) ||
              (item.patch.release && Date.parse(response.status?.publishAt) !== Date.parse(item.patch.release))) {
            throw new Error('YouTube did not confirm every change. Refresh to check before retrying.');
          }
          const updated = { ...video, ...response, snippet: { ...video.snippet, ...response.snippet }, status: { ...video.status, ...response.status } };
          if (currentChannel() === job.channel) {
            videos.set(item.id, updated);
            if (communityVideos.has(item.id)) communityVideos.set(item.id, updated);
          }
          results.push(item);
          selectedReleases.delete(item.key);
        } catch (error) { failures.push(item.title + ': ' + error.message); }
      }
      if (drafts.length || results.length) {
        try {
          await saveBulkEdits(drafts, results, job.channel?.id, currentChannel() === job.channel ? [...videos.values()].filter(video => visibility(video) === 'Scheduled').map(video => video.status.publishAt) : []);
          for (const item of drafts) selectedReleases.delete(item.key);
          results.push(...drafts);
        } catch (error) {
          failures.push('Local queue: ' + error.message + (results.length ? ' YouTube changes already saved.' : ''));
        }
      }
    } catch (error) { failures.push(error.message); }
    finally {
      job.saving = false;
      selectionAnchors.clear();
      ui.closeBulkSchedule.disabled = false;
      ui.bulkSchedulePreview.replaceChildren(...failures.map(message => element('p', message)));
      ui.bulkScheduleStatus.textContent = results.length + ' of ' + job.changes.length + ' video(s) updated.' + (failures.length ? ' Review errors, then close and refresh before retrying.' : ' Changes saved.');
      ui.bulkScheduleApply.textContent = 'Finished';
      ui.bulkScheduleFields.disabled = ui.bulkScheduleApply.disabled = true;
      renderContent();
      renderUpcoming();
    }
  };

  async function loadContent(append) {
    if (!currentChannel()?.uploads) throw new Error('Connect a YouTube channel before loading content.');
    const channel = currentChannel();
    const batch = await api('playlistItems', {
      part: 'contentDetails', playlistId: channel.uploads, maxResults: 50,
      ...(append && nextContent ? { pageToken: nextContent } : {}),
    });
    const uploadIds = new Set((batch.items || []).map(item => item.contentDetails.videoId));
    if (!append) {
      for (const clip of currentClips()) {
        if (clip.videoId && clip.channelId === channel.id) uploadIds.add(clip.videoId);
      }
    }
    const ids = [...uploadIds];
    const items = [];
    for (let start = 0; start < ids.length; start += 50) {
      items.push(...await videoDetails(ids.slice(start, start + 50)));
    }
    if (currentChannel() !== channel) return;
    if (!append) videos.clear();
    const byId = new Map(items.map(item => [item.id, item]));
    for (const id of ids) {
      if (byId.has(id)) videos.set(id, byId.get(id));
    }
    nextContent = batch.nextPageToken;
    contentChannel = channel;
    renderContent();
    ui.contentStatus.textContent = videos.size + ' channel videos loaded' + (nextContent ? '. More available.' : '.');
  }

  function loadFirstContent(channel) {
    if (firstContentRequest?.channel === channel) return firstContentRequest.promise;
    const job = { channel };
    firstContentRequest = job;
    job.promise = loadContent(false).finally(() => {
      if (firstContentRequest === job) firstContentRequest = null;
    });
    return job.promise;
  }

  function loadHistory(refresh = false) {
    const channel = currentChannel();
    if (!channel) {
      ui.contentStatus.textContent = 'Connect YouTube to load this channel’s existing videos and Shorts.';
      return;
    }
    if (historyRequest?.channel === channel) return historyRequest.promise;
    const job = { channel };
    historyRequest = job;
    job.promise = (async () => {
      ui.loadContent.disabled = true;
      ui.moreContent.disabled = true;
      try {
        calendarLoadError = '';
        if (refresh || contentChannel !== channel) await loadFirstContent(channel);
        const seen = new Set();
        while (currentChannel() === channel && nextContent) {
          if (seen.has(nextContent)) throw new Error('YouTube returned the same history page twice. Refresh to retry.');
          seen.add(nextContent);
          await loadContent(true);
        }
      } catch (error) {
        if (currentChannel() === channel) { ui.contentStatus.textContent = error.message; calendarLoadError = error.message; }
      } finally {
        if (historyRequest === job) {
          historyRequest = null;
          ui.loadContent.disabled = false;
          ui.moreContent.disabled = Boolean(historyRequest) || !nextContent;
        }
      }
    })();
    return job.promise;
  }

  const metrics = ['views', 'estimatedMinutesWatched', 'averageViewDuration', 'subscribersGained'];
  async function loadAnalytics(channel) {
    dailyReport = null;
    ui.downloadAnalytics.disabled = true;
    ui.analyticsTotals.replaceChildren();
    ui.analyticsRows.replaceChildren();
    if (!channel) throw new Error('Connect YouTube in Settings to load channel analytics.');
    if (!channel.analytics) throw new Error('Select analytics access in YouTube account and connect again.');
    const today = dateKey(Date.now());
    const end = new Date(today + 'T00:00:00Z');
    end.setUTCDate(end.getUTCDate() - 1);
    const start = new Date(end);
    const custom = ui.analyticsDays.value === 'custom';
    if (!custom) start.setUTCDate(start.getUTCDate() - Number(ui.analyticsDays.value) + 1);
    const firstDate = custom ? ui.analyticsFrom.value : start.toISOString().slice(0, 10);
    const lastDate = custom ? ui.analyticsTo.value : end.toISOString().slice(0, 10);
    if (!firstDate || !lastDate || firstDate > lastDate || lastDate > today) {
      throw new Error('Choose a valid start and end date through today.');
    }
    const params = {
      ids: 'channel==MINE', startDate: firstDate, endDate: lastDate, metrics: metrics.join(','),
    };
    if (ui.analyticsType.value) params.filters = 'creatorContentType==' + ui.analyticsType.value;
    const report = extra => request('https://youtubeanalytics.googleapis.com/v2/reports?' + new URLSearchParams({ ...params, ...extra }));
    const totals = await report({});
    if (currentChannel() !== channel) return;
    const values = totals.rows?.[0];
    if (values) {
      ['Views', 'Watch hours', 'Average view (seconds)', 'Subscribers gained'].forEach((label, index) => {
        const card = element('div');
        card.append(element('span', label), element('strong', number(index === 1 ? Math.round(values[index] / 6) / 10 : values[index])));
        ui.analyticsTotals.append(card);
      });
    }
    const [daily, top] = await Promise.allSettled([
      report({ dimensions: 'day', sort: 'day' }),
      report({ dimensions: 'video', sort: '-views', maxResults: '25' }),
    ]);
    if (currentChannel() !== channel) return;
    if (daily.status === 'fulfilled') {
      dailyReport = daily.value;
      ui.downloadAnalytics.disabled = !dailyReport.rows?.length;
    }
    if (top.status === 'fulfilled' && top.value.rows?.length) {
      const rows = top.value.rows;
      const details = await videoDetails(rows.map(row => row[0]));
      if (currentChannel() !== channel) return;
      const detailsById = new Map(details.map(video => [video.id, video]));
      for (const [id, ...data] of rows) {
        const video = detailsById.get(id);
        tableRow(ui.analyticsRows, [videoPageLink(id, video?.snippet.title || id, video), ...data.map(number)]);
      }
    }
    const unavailable = [daily.status === 'rejected' && 'daily CSV', top.status === 'rejected' && 'top videos'].filter(Boolean);
    ui.analyticsStatus.textContent = (values ? params.startDate + ' to ' + params.endDate + '. Recent data may lag.' : 'No totals for this period.')
      + (unavailable.length ? ' YouTube did not return: ' + unavailable.join(', ') + '.' : '');
  }

  async function refreshAnalytics() {
    const channel = currentChannel();
    if (analyticsRequest && analyticsChannel === channel) return;
    analyticsChannel = channel;
    const controls = [ui.loadAnalytics, ui.analyticsDays, ui.analyticsType, ui.analyticsFrom, ui.analyticsTo];
    for (const control of controls) control.disabled = true;
    ui.analyticsStatus.textContent = 'Loading…';
    const pending = loadAnalytics(channel);
    analyticsRequest = pending;
    try {
      await pending;
    } catch (error) {
      if (currentChannel() === channel) ui.analyticsStatus.textContent = error.message;
    } finally {
      if (analyticsRequest === pending) {
        analyticsRequest = null;
        for (const control of controls) control.disabled = false;
      }
    }
  }

  function relativeDate(value) {
    const elapsed = Date.now() - Date.parse(value);
    if (!Number.isFinite(elapsed)) return '';
    const seconds = Math.max(0, elapsed / 1000);
    for (const [unit, divisor] of [['year',31536000], ['month',2592000], ['week',604800], ['day',86400], ['hour',3600], ['minute',60]]) {
      if (seconds >= divisor) return new Intl.RelativeTimeFormat(undefined, {numeric:'auto'}).format(-Math.floor(seconds / divisor), unit);
    }
    return 'Just now';
  }

  function commentAvatar(comment) {
    const avatar = element('span', (comment.authorDisplayName || '?').trim().charAt(0).toUpperCase() || '?');
    avatar.className = 'community-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    try {
      const url = new URL(comment.authorProfileImageUrl);
      if (url.protocol !== 'https:' || !/(^|\.)(googleusercontent\.com|ggpht\.com|ytimg\.com)$/.test(url.hostname)) return avatar;
      const image = element('img');
      image.alt = '';
      image.loading = 'lazy';
      image.referrerPolicy = 'no-referrer';
      image.onerror = () => image.remove();
      image.src = url.href;
      avatar.append(image);
    } catch {}
    return avatar;
  }

  function discussionLink(id, commentId, label) {
    if (!videoIdPattern.test(id || '')) return;
    const link = element('a', label);
    const url = new URL('https://www.youtube.com/watch');
    url.searchParams.set('v', id);
    if (commentId) url.searchParams.set('lc', commentId);
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'community-reply-link';
    return link;
  }

  function commentBody(comment) {
    const body = element('div');
    body.className = 'community-comment-body';
    body.append(commentAvatar(comment));
    const content = element('div');
    content.className = 'community-comment-text';
    const meta = element('div');
    meta.className = 'community-author';
    meta.append(element('strong', comment.authorDisplayName || 'YouTube viewer'));
    if (comment.publishedAt) {
      const time = element('time', relativeDate(comment.publishedAt));
      time.dateTime = comment.publishedAt;
      time.title = new Date(comment.publishedAt).toLocaleString();
      meta.append(time);
    }
    content.append(meta, element('p', comment.textDisplay || comment.textOriginal || ''));
    body.append(content);
    return { body, content };
  }

  function renderCommunity() {
    const filter = ui.commentFilter.value;
    const threads = communityThreads.filter(item => filter === 'all' || (filter === 'unanswered' ? !item.snippet.totalReplyCount : Boolean(item.snippet.totalReplyCount)));
    ui.commentRows.replaceChildren();
    ui.communityCount.textContent = communityLoaded ? threads.length + ' shown' : '';
    for (const item of threads) {
      const snippet = item.snippet;
      const top = snippet.topLevelComment;
      if (!top?.snippet) continue;
      const id = snippet.videoId || top.snippet.videoId;
      const video = communityVideos.get(id) || videos.get(id);
      const card = element('article');
      card.className = 'community-thread';
      if (videoIdPattern.test(id || '')) {
        const header = videoPageLink(id, video?.snippet?.title || 'View video', video);
        header.classList.add('community-video');
        card.append(header);
      }
      const {body, content} = commentBody(top.snippet);
      const actions = element('div');
      actions.className = 'community-comment-actions';
      actions.append(element('span', number(top.snippet.likeCount ?? 0) + ' likes'));
      const reply = discussionLink(id, top.id, 'Reply on YouTube ↗');
      if (reply) actions.append(reply);
      content.append(actions);
      const count = snippet.totalReplyCount || 0;
      if (count) {
        const details = element('details');
        details.className = 'community-replies';
        details.append(element('summary', number(count) + (count === 1 ? ' reply' : ' replies')));
        const replies = item.replies?.comments || [];
        for (const child of replies) if (child.snippet) details.append(commentBody(child.snippet).body);
        if (replies.length < count) {
          const full = discussionLink(id, top.id, 'View full discussion on YouTube ↗');
          if (full) details.append(full);
          else details.append(element('p', 'Additional replies are available on YouTube.'));
        }
        content.append(details);
      } else {
        const badge = element('span', 'No replies yet');
        badge.className = 'community-unanswered';
        content.append(badge);
      }
      card.append(body);
      ui.commentRows.append(card);
    }
    if (communityLoaded && !threads.length) {
      const empty = element('p', filter === 'all' ? 'No comments found.' : 'No matching comments among the loaded threads.');
      empty.className = 'community-empty';
      ui.commentRows.append(empty);
    }
  }

  async function loadCommunityStats(channel, version) {
    ui.communityCommentCount.textContent = ui.communityViews.textContent = '—';
    ui.communityStatsStatus.textContent = channel?.analytics ? 'Loading channel activity…' : 'Connect with analytics access for 28-day channel activity.';
    if (!channel?.analytics) return;
    const end = new Date(dateKey(Date.now()) + 'T00:00:00Z');
    end.setUTCDate(end.getUTCDate() - 1);
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - 27);
    const params = {ids:'channel==MINE', startDate:start.toISOString().slice(0,10), endDate:end.toISOString().slice(0,10), metrics:'comments,views'};
    try {
      const report = await request('https://youtubeanalytics.googleapis.com/v2/reports?' + new URLSearchParams(params));
      if (version !== communityRequest || currentChannel() !== channel) return;
      const values = report.rows?.[0];
      if (values) {
        ui.communityCommentCount.textContent = number(values[0]);
        ui.communityViews.textContent = number(values[1]);
      }
      ui.communityStatsStatus.textContent = values ? params.startDate + ' – ' + params.endDate + ' · Recent data may lag.' : 'No activity report for this period.';
    } catch (error) {
      if (version === communityRequest && currentChannel() === channel) ui.communityStatsStatus.textContent = error.message;
    }
  }

  async function loadComments(append = false) {
    const channel = currentChannel();
    if (communityBusy && communityChannel === channel) return;
    if (communityChannel !== channel) {
      communityRequest++;
      communityBusy = false;
      communityThreads = [];
      communityVideos = new Map();
      communityLoaded = false;
      nextComments = null;
      ui.commentRows.replaceChildren();
      ui.communityCount.textContent = '';
      ui.loadComments.disabled = ui.commentVideo.disabled = ui.clearCommentVideo.disabled = false;
      ui.commentSearchForm.querySelector('button[type=submit]').disabled = false;
    }
    if (append && !nextComments) return;
    communityChannel = channel;
    ui.communityConnect.hidden = Boolean(channel);
    if (!channel) {
      ui.commentStatus.textContent = 'Connect YouTube to see your channel comments.';
      ui.moreComments.hidden = true;
      ui.communityStatsStatus.textContent = '';
      return;
    }
    const target = append ? commentTarget : ui.commentVideo.value.trim();
    let id;
    try { id = target ? videoId(target) : ''; }
    catch (error) { ui.commentStatus.textContent = error.message; return; }
    const version = append ? communityRequest : ++communityRequest;
    communityBusy = true;
    ui.loadComments.disabled = ui.moreComments.disabled = ui.commentVideo.disabled = ui.clearCommentVideo.disabled = true;
    ui.commentSearchForm.querySelector('button[type=submit]').disabled = true;
    ui.commentStatus.textContent = 'Loading comments…';
    if (!append) void loadCommunityStats(channel, version);
    try {
      const data = await api('commentThreads', {
        part: 'snippet,replies', maxResults: 25, order: 'time', textFormat: 'plainText',
        ...(id ? { videoId: id } : { allThreadsRelatedToChannelId: channel.id }),
        ...(append && nextComments ? { pageToken: nextComments } : {}),
      });
      if (version !== communityRequest || currentChannel() !== channel) return;
      const items = (data.items || []).filter(item => item.snippet?.topLevelComment?.snippet);
      const ids = [...new Set(items.map(item => item.snippet.videoId || item.snippet.topLevelComment.snippet.videoId).filter(id => videoIdPattern.test(id || '')))];
      const details = await videoDetails(ids.filter(id => !videos.has(id) && !communityVideos.has(id))).catch(() => []);
      if (version !== communityRequest || currentChannel() !== channel) return;
      if (!append) communityThreads = [];
      for (const video of details) communityVideos.set(video.id, video);
      const existing = new Set(communityThreads.map(item => item.id));
      communityThreads.push(...items.filter(item => !existing.has(item.id)));
      commentTarget = target;
      nextComments = data.nextPageToken;
      communityLoaded = true;
      renderCommunity();
      ui.commentStatus.textContent = communityThreads.length + ' comment threads loaded' + (nextComments ? ' · More available' : '') + '.';
    } catch (error) {
      if (version === communityRequest && currentChannel() === channel) ui.commentStatus.textContent = error.message;
    } finally {
      if (version === communityRequest && currentChannel() === channel) {
        communityBusy = false;
        ui.loadComments.disabled = ui.commentVideo.disabled = ui.clearCommentVideo.disabled = false;
        ui.commentSearchForm.querySelector('button[type=submit]').disabled = false;
        ui.moreComments.disabled = !nextComments;
        ui.moreComments.hidden = !nextComments;
      }
    }
  }

  let overviewChannel;
  let refreshVersion = 0;
  const dashboardNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

  function introduction(container, message) {
    const text = element('p', message);
    text.className = 'muted';
    container.replaceChildren(text);
  }

  function renderUpcoming() {
    const upcoming = Array.from(videos.values())
      .filter(video => visibility(video) === 'Scheduled' && Date.parse(video.status.publishAt) > Date.now())
      .map(video => ({ id: video.id, title: video.snippet.title, release: video.status.publishAt }));
    const drafts = currentClips().filter(clip => clip.release && !clip.videoId);
    const unverified = currentClips().filter(clip => clip.release && clip.videoId && !videos.has(clip.videoId));
    ui.dashboardUpcoming.replaceChildren();
    for (const [label, rows] of [['Scheduled on YouTube', upcoming], ['Local drafts', drafts], ['Awaiting YouTube confirmation', unverified]]) {
      if (!rows.length) continue;
      ui.dashboardUpcoming.append(element('h3', label));
      const list = element('ul');
      list.className = 'dashboard-list';
      for (const item of [...rows].sort((a, b) => a.release.localeCompare(b.release)).slice(0, 5)) {
        const row = element('li');
        const id = item.videoId || item.id;
        row.append(id ? videoPageLink(id, item.title) : element('span', item.title));
        row.append(element('small', easternClock(item.release).replace('T', ' ')));
        list.append(row);
      }
      ui.dashboardUpcoming.append(list);
    }
    if (!ui.dashboardUpcoming.children.length) {
      introduction(ui.dashboardUpcoming, 'No dated drafts or upcoming releases in the loaded videos.');
    }
  }

  function renderBatch() {
    const { total, accepted, action, label, summary, running, paused, activeClip } = uploadState();
    ui.mobileTransfer.hidden = !total;
    ui.mobileTransferText.textContent = total ? label + ' · ' + accepted + '/' + total : '';
    ui.mobileTransferProgress.max = Math.max(1, total || 0);
    ui.mobileTransferProgress.value = accepted || 0;
    ui.dashboardPause.hidden = !running;
    ui.dashboardPause.disabled = paused;
    ui.dashboardResume.hidden = !action;
    ui.dashboardResume.textContent = action || '';
    if (!total) {
      introduction(ui.dashboardQueue, 'No confirmed upload batch.');
      return;
    }
    const progress = element('progress');
    progress.max = total;
    progress.value = accepted;
    progress.setAttribute('aria-label', 'Clips sent to YouTube');
    ui.dashboardQueue.replaceChildren(element('p', label + ' · ' + summary), progress);
    if (activeClip) {
      const clipProgress = element('progress');
      clipProgress.max = activeClip.size;
      clipProgress.value = activeClip.offset || 0;
      clipProgress.setAttribute('aria-label', 'Current clip transfer progress');
      ui.dashboardQueue.append(element('p', activeClip.title), clipProgress);
    }
  }

  function renderLatest() {
    const channel = currentChannel();
    if (!channel) return introduction(ui.latestUpload, 'Connect YouTube to see your latest upload.');
    const latest = videos.values().next().value;
    if (!latest) return introduction(ui.latestUpload, 'No uploads have been loaded.');
    const image = safeThumbnail(latest);
    ui.latestUpload.replaceChildren();
    if (image) ui.latestUpload.append(image);
    const status = latest.status.uploadStatus;
    const state = status && status !== 'processed' ? visibility(latest) + ' · ' + status : visibility(latest);
    ui.latestUpload.append(videoPageLink(latest.id, latest.snippet.title), element('p', state));
    const counters = element('div');
    counters.className = 'dashboard-metrics';
    for (const [label, key] of [['Views', 'viewCount'], ['Likes', 'likeCount'], ['Comments', 'commentCount']]) {
      const metric = element('div');
      metric.append(element('strong', number(latest.statistics?.[key])), element('small', label));
      counters.append(metric);
    }
    ui.latestUpload.append(counters);
  }

  async function loadOverviewAnalytics(channel, version) {
    if (!channel.analytics) {
      const stats = element('div');
      stats.className = 'dashboard-metrics';
      for (const [label, value] of [
        ['Channel views', channel.stats?.viewCount],
        ['Public videos', channel.stats?.videoCount],
        ['Subscribers', channel.stats?.hiddenSubscriberCount ? null : channel.stats?.subscriberCount],
      ]) {
        const item = element('div');
        item.append(element('strong', number(value)), element('small', label));
        stats.append(item);
      }
      ui.overviewPeriod.textContent = 'Lifetime totals';
      ui.dashboardMetrics.replaceChildren(stats, element('small', 'Connect with analytics access for date-range reports.'));
      return;
    }
    ui.overviewPeriod.textContent = 'Last 28 days';
    const date = days => dateKey(Date.now() - days * 86400000);
    const report = await request('https://youtubeanalytics.googleapis.com/v2/reports?' + new URLSearchParams({
      ids: 'channel==MINE', startDate: date(56), endDate: date(1), dimensions: 'day', sort: 'day',
      metrics: 'views,estimatedMinutesWatched,subscribersGained,subscribersLost',
    }));
    if (currentChannel() !== channel || version !== refreshVersion) return;
    const rows = report.rows || [];
    if (!rows.length) return introduction(ui.dashboardMetrics, 'YouTube has no analytics for this period yet.');
    const currentRows = rows.filter(row => row[0] >= date(28));
    const previousRows = rows.filter(row => row[0] < date(28));
    if (!currentRows.length) return introduction(ui.dashboardMetrics, 'YouTube has no analytics for the last 28 days yet.');
    const sums = list => list.reduce(([views, hours, subscribers], row) => [
      views + row[1], hours + row[2] / 60, subscribers + row[3] - row[4],
    ], [0, 0, 0]);
    const previous = sums(previousRows);
    const stats = element('div');
    stats.className = 'dashboard-metrics';
    sums(currentRows).forEach((value, index) => {
      const item = element('div');
      item.append(element('strong', dashboardNumber.format(value)), element('small', ['Views', 'Watch hours', 'Net subscribers'][index]));
      if (previousRows.length) {
        const delta = value - previous[index];
        item.append(element('small', (delta > 0 ? '+' : '') + dashboardNumber.format(delta) + ' vs. prior period'));
      }
      stats.append(item);
    });
    const trend = element('div');
    trend.className = 'trend';
    trend.setAttribute('role', 'img');
    trend.setAttribute('aria-label', 'Daily views, ' + currentRows[0][0] + ' to ' + currentRows.at(-1)[0]);
    const max = Math.max(1, ...currentRows.map(row => row[1]));
    for (const [day, views] of currentRows) {
      const bar = element('span');
      bar.style.height = views / max * 100 + '%';
      bar.title = day + ' · ' + number(views) + ' views';
      trend.append(bar);
    }
    const caption = element('small', 'Daily views through ' + currentRows.at(-1)[0]);
    caption.className = 'muted';
    ui.dashboardMetrics.replaceChildren(stats, trend, caption);
  }

  async function loadOverviewComments(channel, version) {
    const data = await api('commentThreads', {
      part: 'snippet', allThreadsRelatedToChannelId: channel.id, maxResults: 3, order: 'time', textFormat: 'plainText',
    });
    const items = data.items || [];
    const ids = [...new Set(items.map(item => item.snippet.videoId).filter(Boolean))];
    const details = await videoDetails(ids.filter(id => !videos.has(id))).catch(() => []);
    if (currentChannel() !== channel || version !== refreshVersion) return;
    if (!items.length) return introduction(ui.dashboardComments, 'No recent comments.');
    const titles = new Map(details.map(video => [video.id, video.snippet.title]));
    const list = element('ul');
    list.className = 'dashboard-list';
    for (const item of items) {
      const comment = item.snippet.topLevelComment.snippet;
      const id = item.snippet.videoId;
      const row = element('li');
      row.append(element('strong', comment.authorDisplayName), element('p', comment.textDisplay));
      if (id) row.append(videoPageLink(id, videos.get(id)?.snippet.title || titles.get(id) || 'View video details'));
      list.append(row);
    }
    ui.dashboardComments.replaceChildren(list);
  }

  async function refreshOverview() {
    const channel = currentChannel();
    if (!channel) return;
    const version = ++refreshVersion;
    ui.dashboardRefresh.disabled = true;
    ui.dashboardStatus.textContent = 'Refreshing from YouTube…';
    const results = await Promise.allSettled([
      (historyRequest?.channel === channel ? historyRequest.promise : loadFirstContent(channel)).then(renderLatest),
      loadOverviewAnalytics(channel, version),
      loadOverviewComments(channel, version),
    ]);
    if (currentChannel() !== channel || version !== refreshVersion) return;
    const containers = [ui.latestUpload, ui.dashboardMetrics, ui.dashboardComments];
    results.forEach((result, index) => {
      if (result.status === 'rejected') introduction(containers[index], result.reason.message);
    });
    renderUpcoming();
    ui.dashboardStatus.textContent = (results.some(result => result.status === 'fulfilled') ? 'Updated ' : 'Refresh attempted ')
      + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    ui.dashboardRefresh.disabled = false;
  }

  function renderOverview() {
    const channel = currentChannel();
    ui.railChannel.textContent = channel?.title || 'YouTube channel';
    ui.mobileChannel.textContent = channel?.title || 'Not connected';
    ui.dashboardConnect.hidden = Boolean(channel);
    renderUpcoming();
    renderBatch();
    if (overviewChannel === channel) return;
    overviewChannel = channel;
    if (channel) {
      void refreshOverview();
    } else {
      refreshVersion++;
      ui.dashboardRefresh.disabled = true;
      ui.dashboardStatus.textContent = '';
      renderLatest();
      introduction(ui.dashboardMetrics, 'Connect with analytics access to see channel trends.');
      introduction(ui.dashboardComments, 'Connect YouTube to load recent comments.');
    }
  }

  function showView(view, id) {
    const wasVideo = !ui['video-view'].hidden;
    const isVideo = view === 'video-view';
    if (wasVideo && !isVideo) {
      videoRequest = null;
      retention.reset();
      originalPreview.clear();
      document.title = 'Shorts Queue';
    }
    closeMore();
    if (activeView !== view && mobileViewport.matches) window.scrollTo(0, 0);
    activeView = view;
    moreButton.classList.toggle('selected', Boolean([...tabs].find(tab => tab.dataset.view === view && tab.hasAttribute('data-mobile-more'))));
    for (const tab of tabs) {
      const selected = tab.dataset.view === view;
      if (selected || (isVideo && tab.dataset.view === 'content-view')) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
      ui[tab.dataset.view].hidden = !selected;
    }
    ui['video-view'].hidden = !isVideo;
    if (isVideo) {
      activeVideoId = id;
      void renderVideo();
      ui.videoTitle.focus();
    }
    if (view === 'calendar-view') { renderCalendar(); void refreshCalendar(); }
    if (view === 'content-view') void loadHistory();
    if (view === 'analytics-view') void refreshAnalytics();
    if (view === 'community-view' && (!communityLoaded || communityChannel !== currentChannel())) void loadComments();
    if (view === 'dashboard-view') renderOverview();
  }

  function showRoute() {
    const [route] = location.hash.slice(1).split('?');
    if (route.startsWith('video/')) showView('video-view', route.slice('video/'.length));
    else showView(viewsByRoute.get(route === 'comments' ? 'community' : route) || 'dashboard-view');
  }

  function navigate(hash) {
    if (location.hash !== hash) history.pushState(null, '', hash);
    showRoute();
  }

  for (const button of tabs) button.onclick = () => navigate('#' + button.dataset.view.replace(/-view$/, ''));
  for (const button of document.querySelectorAll('[data-go]')) {
    button.onclick = () => navigate('#' + button.dataset.go.replace(/-view$/, ''));
  }
  window.addEventListener('hashchange', showRoute);
  ui.videoConnect.onclick = ui.retentionConnect.onclick = () => navigate('#settings?video=' + activeVideoId);
  ui.videoRetry.onclick = () => {
    videoRequest = null;
    return renderVideo();
  };
  ui.dashboardRefresh.onclick = refreshOverview;
  ui.dashboardPause.onclick = () => ui.pause.click();
  ui.dashboardResume.onclick = () => {
    navigate('#queue');
    ui.start.click();
  };
  ui.prevMonth.onclick = () => changeMonth(-1);
  ui.nextMonth.onclick = () => changeMonth(1);
  ui.todayMonth.onclick = () => { selectedDay = dateKey(Date.now()); month = selectedDay.slice(0, 7); renderCalendar(); };
  async function refreshCalendar(force = false) {
    if (!currentChannel() || calendarLoading || bulkJob?.saving) return;
    if (!force && contentChannel === currentChannel() && !nextContent) return;
    calendarLoading = true;
    calendarLoadError = '';
    if (force) { selectedReleases.clear(); selectionAnchors.clear(); }
    renderCalendar();
    try { await loadHistory(force); }
    finally { calendarLoading = false; renderCalendar(); }
  }
  ui.refreshCalendar.onclick = () => refreshCalendar(true);
  ui.contentSearch.oninput = ui.contentFilter.onchange = () => { selectionAnchors.delete('content'); renderContent(); };
  ui.loadContent.onclick = () => { selectedReleases.clear(); selectionAnchors.clear(); renderContent(); return loadHistory(true); };
  ui.moreContent.onclick = () => loadHistory();
  function syncAnalyticsDateFields() {
    ui.analyticsFromField.hidden = ui.analyticsToField.hidden = ui.analyticsDays.value !== 'custom';
  }
  try {
    const saved = JSON.parse(localStorage.getItem(analyticsPeriodKey));
    if (saved && Array.from(ui.analyticsDays.options).some(option => option.value === saved.period)) {
      ui.analyticsDays.value = saved.period;
      ui.analyticsFrom.value = saved.from || '';
      ui.analyticsTo.value = saved.to || '';
    }
  } catch {}
  syncAnalyticsDateFields();
  ui.analyticsDays.onchange = ui.analyticsFrom.onchange = ui.analyticsTo.onchange = () => {
    syncAnalyticsDateFields();
    localStorage.setItem(analyticsPeriodKey, JSON.stringify({
      period: ui.analyticsDays.value, from: ui.analyticsFrom.value, to: ui.analyticsTo.value,
    }));
  };
  ui.loadAnalytics.onclick = refreshAnalytics;
  ui.communityConnect.onclick = () => navigate('#settings?return=community');
  ui.loadComments.onclick = () => loadComments();
  ui.moreComments.onclick = () => loadComments(true);
  ui.commentFilter.onchange = renderCommunity;
  ui.commentSearchForm.onsubmit = event => { event.preventDefault(); void loadComments(); };
  ui.clearCommentVideo.onclick = () => { ui.commentVideo.value = ''; void loadComments(); };
  ui.downloadAnalytics.onclick = () => {
    if (!dailyReport?.rows?.length) return;
    const csv = [dailyReport.columnHeaders.map(item => item.name), ...dailyReport.rows].map(row => row.join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const link = element('a');
    link.href = url;
    link.download = 'youtube-daily-analytics.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  showRoute();
  return {
    render() {
      renderCalendar();
      if (activeView === 'calendar-view' && !calendarLoading && contentChannel !== currentChannel()) void refreshCalendar();
      renderOverview();
      if (!ui['analytics-view'].hidden && analyticsChannel !== currentChannel()) void refreshAnalytics();
      if (!ui['community-view'].hidden && communityChannel !== currentChannel()) void loadComments();
      void renderVideo();
    },
    afterConnect() {
      const [route, query] = location.hash.slice(1).split('?');
      const params = new URLSearchParams(query);
      const id = params.get('video');
      if (route === 'settings' && params.get('return') === 'community') return navigate('#community');
      navigate(route === 'settings' && id && videoIdPattern.test(id) ? videoPageHash(id) : route && route !== 'settings' ? location.hash : '#dashboard');
    },
  };
}


