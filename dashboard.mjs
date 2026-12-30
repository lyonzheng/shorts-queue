import { durationSeconds, formatDuration, videoRetention } from './video-retention.mjs?v=18';

const eastern = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function easternClock(value) {
  return eastern.format(new Date(value)).replace(' ', 'T');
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

export function dashboard(ui, { request, currentClips, currentChannel, uploadState, authorizeVideoEditing, originalVideoFile, isUploadVerified, onMissingVideo }) {
  let month = dateKey(Date.now()).slice(0, 7);
  let selectedDay = dateKey(Date.now());
  let activeView;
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

  function renderCalendar() {
    resetChannel();
    ui.calendarMonth.textContent = new Date(month + '-01T12:00:00Z').toLocaleDateString(undefined, {
      month: 'long', year: 'numeric', timeZone: 'UTC',
    });
    const entries = new Map();
    function add(at, title, state, id) {
      const key = dateKey(at);
      if (!key.startsWith(month)) return;
      if (!entries.has(key)) entries.set(key, []);
      entries.get(key).push({ at, title, state, id });
    }
    for (const video of videos.values()) {
      if (visibility(video) === 'Scheduled' || visibility(video) === 'Public') {
        add(video.status.publishAt || video.snippet.publishedAt, video.snippet.title, visibility(video), video.id);
      }
    }
    for (const clip of currentClips()) {
      if (!clip.release || (clip.videoId && videos.has(clip.videoId))) continue;
      add(clip.release, clip.title, clip.videoId ? 'Upload unverified' : 'Local draft', clip.videoId);
    }
    ui.calendarNote.textContent = videos.size
      ? 'Showing local drafts and loaded YouTube videos.'
      : 'Showing local queue dates. Refresh Content to include YouTube’s current schedule.';
    ui.calendarGrid.replaceChildren(...['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => element('strong', day)));
    const first = new Date(month + '-01T12:00:00Z');
    if (!selectedDay.startsWith(month)) selectedDay = month + '-01';
    function renderAgenda() {
      const heading = element('h3', new Date(selectedDay + 'T12:00:00Z').toLocaleDateString(undefined, {
        weekday: 'short', month: 'long', day: 'numeric', timeZone: 'UTC',
      }));
      const list = element('ul');
      list.className = 'dashboard-list';
      const items = entries.get(selectedDay) || [];
      for (const item of [...items].sort((a, b) => a.at.localeCompare(b.at))) {
        const row = element('li');
        row.append(item.id ? videoPageLink(item.id, item.title) : element('span', item.title));
        row.append(element('small', easternClock(item.at).slice(11) + ' · ' + item.state));
        list.append(row);
      }
      ui.calendarAgenda.replaceChildren(heading, items.length ? list : element('p', 'No releases on this date.'));
    }
    for (let offset = 0; offset < first.getUTCDay(); offset++) ui.calendarGrid.append(element('span'));
    for (const day = new Date(first); day.toISOString().startsWith(month); day.setUTCDate(day.getUTCDate() + 1)) {
      const cell = element('div');
      cell.className = 'day';
      const key = day.toISOString().slice(0, 10);
      cell.append(element('strong', day.getUTCDate()));
      const mobileDay = element('button', String(day.getUTCDate()));
      mobileDay.className = 'mobile-only calendar-day';
      mobileDay.type = 'button';
      const count = entries.get(key)?.length || 0;
      mobileDay.setAttribute('aria-label', key + ', ' + count + ' release(s)');
      mobileDay.setAttribute('aria-pressed', String(key === selectedDay));
      if (count) {
        mobileDay.classList.add('has-releases');
        mobileDay.append(element('small', String(count)));
      }
      mobileDay.onclick = () => {
        selectedDay = key;
        for (const button of ui.calendarGrid.querySelectorAll('.calendar-day')) {
          button.setAttribute('aria-pressed', String(button === mobileDay));
        }
        renderAgenda();
      };
      cell.append(mobileDay);
      const list = element('ul');
      for (const item of (entries.get(day.toISOString().slice(0, 10)) || []).sort((a, b) => a.at.localeCompare(b.at))) {
        const row = element('li');
        row.append(item.id ? videoPageLink(item.id, item.title) : element('span', item.title));
        row.append(element('small', easternClock(item.at).slice(11) + ' · ' + item.state));
        list.append(row);
      }
      if (list.children.length) cell.append(list);
      ui.calendarGrid.append(cell);
    }
    renderAgenda();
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
      const date = status.publishAt || snippet.publishedAt;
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
    const query = ui.contentSearch.value.trim().toLowerCase();
    const filter = ui.contentFilter.value;
    ui.contentRows.replaceChildren();
    for (const video of videos.values()) {
      const state = visibility(video);
      if ((filter && state !== filter) || !video.snippet.title.toLowerCase().includes(query)) continue;
      tableRow(ui.contentRows, [
        videoPageLink(video.id, video.snippet.title, video), state,
        easternClock(video.status.publishAt || video.snippet.publishedAt).replace('T', ' '),
        number(video.statistics?.viewCount), number(video.statistics?.likeCount), number(video.statistics?.commentCount),
      ]);
    }
    ui.moreContent.disabled = Boolean(historyRequest) || !nextContent;
    renderCalendar();
  }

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
        if (refresh || contentChannel !== channel) await loadFirstContent(channel);
        const seen = new Set();
        while (currentChannel() === channel && nextContent) {
          if (seen.has(nextContent)) throw new Error('YouTube returned the same history page twice. Refresh to retry.');
          seen.add(nextContent);
          await loadContent(true);
        }
      } catch (error) {
        if (currentChannel() === channel) ui.contentStatus.textContent = error.message;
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
    const clips = currentClips();
    const { running, paused, activeClip } = uploadState();
    ui.mobileTransfer.hidden = !running;
    ui.mobileTransferText.textContent = (paused ? 'Pausing' : 'Uploading') + ' · ' + clips.filter(isUploadVerified).length + '/' + clips.length;
    ui.mobileTransferProgress.max = Math.max(1, clips.length);
    ui.mobileTransferProgress.value = clips.filter(isUploadVerified).length;
    ui.dashboardPause.hidden = !running;
    ui.dashboardPause.disabled = paused;
    ui.dashboardResume.hidden = running || !paused || !currentChannel() || !clips.some(clip => !clip.videoId);
    if (!clips.length) {
      introduction(ui.dashboardQueue, 'Your upload queue is empty.');
      return;
    }
    const complete = clips.filter(isUploadVerified).length;
    const pending = clips.filter(clip => !clip.videoId);
    const current = activeClip || pending.find(clip => clip.session) || pending[0];
    const progress = element('progress');
    progress.max = clips.length;
    progress.value = complete;
    progress.setAttribute('aria-label', 'Batch progress');
    ui.dashboardQueue.replaceChildren(element('p', complete + ' of ' + clips.length + ' clips uploaded'), progress);
    if (current) {
      const label = activeClip ? paused ? 'Pausing: ' : 'Uploading: ' : 'Next in queue: ';
      ui.dashboardQueue.append(element('p', label + current.title));
      if (activeClip) {
        const clipProgress = element('progress');
        clipProgress.max = current.size;
        clipProgress.value = current.offset || 0;
        clipProgress.setAttribute('aria-label', 'Current video transfer progress');
        ui.dashboardQueue.append(clipProgress);
      }
      if (current.note) ui.dashboardQueue.append(element('p', current.note));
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
    if (view === 'calendar-view') renderCalendar();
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
  ui.contentSearch.oninput = ui.contentFilter.onchange = renderContent;
  ui.loadContent.onclick = () => loadHistory(true);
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


