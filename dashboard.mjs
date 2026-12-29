const eastern = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function easternClock(value) {
  return eastern.format(new Date(value)).replace(' ', 'T');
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
const number = value => value == null ? '—' : Number(value).toLocaleString();
const visibility = video => video.status.privacyStatus === 'private' && video.status.publishAt
  ? 'Scheduled' : video.status.privacyStatus.replace(/^./, letter => letter.toUpperCase());

function element(tag, content) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  return node;
}

function studioLink(id, title) {
  const link = element('a', title);
  link.href = 'https://studio.youtube.com/video/' + encodeURIComponent(id) + '/edit';
  link.target = '_blank';
  link.rel = 'noopener';
  return link;
}

function tableRow(body, values) {
  const row = body.insertRow();
  for (const value of values) {
    const cell = row.insertCell();
    if (value instanceof Node) cell.append(value);
    else cell.textContent = value;
  }
}

function videoId(input) {
  const value = input.trim();
  if (/^[\w-]{11}$/.test(value)) return value;
  try {
    const url = new URL(value);
    const parts = url.pathname.split('/');
    const id = url.hostname === 'youtu.be' ? parts[1]
      : ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)
        ? url.searchParams.get('v') || (parts[1] === 'shorts' ? parts[2] : '') : '';
    if (/^[\w-]{11}$/.test(id)) return id;
  } catch {}
  throw new Error('Enter a YouTube video ID, watch link, or Shorts link.');
}

export function dashboard(ui, { request, currentClips, currentChannel }) {
  let month = dateKey(Date.now()).slice(0, 7);
  let channelKey;
  let videos = new Map();
  let nextContent;
  let nextComments;
  let commentTarget;
  let dailyReport;
  const tabs = document.querySelectorAll('[data-view]');

  function resetChannel() {
    const id = currentChannel()?.id;
    if (channelKey === id) return;
    channelKey = id;
    videos = new Map();
    nextContent = nextComments = dailyReport = null;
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
      add(clip.release, clip.title, clip.videoId ? 'Uploaded · schedule unverified' : 'Local draft', clip.videoId);
    }
    ui.calendarNote.textContent = videos.size
      ? 'Showing local drafts and loaded YouTube videos.'
      : 'Showing local queue dates. Refresh Content to include YouTube’s current schedule.';
    ui.calendarGrid.replaceChildren(...['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => element('strong', day)));
    const first = new Date(month + '-01T12:00:00Z');
    for (let offset = 0; offset < first.getUTCDay(); offset++) ui.calendarGrid.append(element('span'));
    for (const day = new Date(first); day.toISOString().startsWith(month); day.setUTCDate(day.getUTCDate() + 1)) {
      const cell = element('div');
      cell.className = 'day';
      cell.append(element('strong', day.getUTCDate()));
      const list = element('ul');
      for (const item of (entries.get(day.toISOString().slice(0, 10)) || []).sort((a, b) => a.at.localeCompare(b.at))) {
        const row = element('li');
        row.append(item.id ? studioLink(item.id, item.title) : element('span', item.title));
        row.append(element('small', easternClock(item.at).slice(11) + ' · ' + item.state));
        list.append(row);
      }
      if (list.children.length) cell.append(list);
      ui.calendarGrid.append(cell);
    }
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

  async function videoDetails(ids) {
    if (!ids.length) return [];
    const data = await api('videos', { part: 'snippet,status,statistics', id: ids.join(',') });
    return data.items || [];
  }

  function renderContent() {
    const query = ui.contentSearch.value.trim().toLowerCase();
    const filter = ui.contentFilter.value;
    ui.contentRows.replaceChildren();
    for (const video of videos.values()) {
      const state = visibility(video);
      if ((filter && state !== filter) || !video.snippet.title.toLowerCase().includes(query)) continue;
      tableRow(ui.contentRows, [
        studioLink(video.id, video.snippet.title), state,
        easternClock(video.status.publishAt || video.snippet.publishedAt).replace('T', ' '),
        number(video.statistics?.viewCount), number(video.statistics?.likeCount), number(video.statistics?.commentCount),
      ]);
    }
    ui.moreContent.disabled = !nextContent;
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
    for (const item of items) videos.set(item.id, item);
    nextContent = batch.nextPageToken;
    renderContent();
    ui.contentStatus.textContent = videos.size + ' videos loaded' + (nextContent ? '. More available.' : '.');
  }

  const metrics = ['views', 'estimatedMinutesWatched', 'averageViewDuration', 'subscribersGained'];
  async function loadAnalytics() {
    const channel = currentChannel();
    if (!channel?.analytics) throw new Error('Select analytics access in YouTube account and connect again.');
    dailyReport = null;
    ui.downloadAnalytics.disabled = true;
    ui.analyticsTotals.replaceChildren();
    ui.analyticsRows.replaceChildren();
    const end = new Date();
    end.setUTCDate(end.getUTCDate() - 1);
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - Number(ui.analyticsDays.value) + 1);
    const params = {
      ids: 'channel==MINE', startDate: dateKey(start), endDate: dateKey(end), metrics: metrics.join(','),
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
      const titles = new Map(details.map(video => [video.id, video.snippet.title]));
      for (const [id, ...data] of rows) tableRow(ui.analyticsRows, [studioLink(id, titles.get(id) || id), ...data.map(number)]);
    }
    const unavailable = [daily.status === 'rejected' && 'daily CSV', top.status === 'rejected' && 'top videos'].filter(Boolean);
    ui.analyticsStatus.textContent = (values ? params.startDate + ' to ' + params.endDate + '. Recent data may lag.' : 'No totals for this period.')
      + (unavailable.length ? ' YouTube did not return: ' + unavailable.join(', ') + '.' : '');
  }

  async function loadComments(append) {
    const channel = currentChannel();
    if (!channel) throw new Error('Connect YouTube before loading comments.');
    const target = append ? commentTarget : ui.commentVideo.value.trim();
    const id = target ? videoId(target) : '';
    const data = await api('commentThreads', {
      part: 'snippet', maxResults: 25, order: 'time', textFormat: 'plainText',
      ...(id ? { videoId: id } : { allThreadsRelatedToChannelId: channel.id }),
      ...(append && nextComments ? { pageToken: nextComments } : {}),
    });
    if (currentChannel() !== channel) return;
    if (!append) ui.commentRows.replaceChildren();
    for (const item of data.items || []) {
      const comment = item.snippet.topLevelComment.snippet;
      const card = element('article');
      card.className = 'comment';
      card.append(element('strong', comment.authorDisplayName), element('p', comment.textDisplay));
      if (item.snippet.videoId) card.append(studioLink(item.snippet.videoId, 'Open video in Studio'));
      ui.commentRows.append(card);
    }
    commentTarget = target;
    nextComments = data.nextPageToken;
    ui.commentStatus.textContent = ui.commentRows.children.length + ' comments loaded.';
  }

  function bind(button, status, action, more) {
    button.onclick = async () => {
      button.disabled = true;
      if (more) more.disabled = true;
      status.textContent = 'Loading…';
      try { await action(); }
      catch (error) { status.textContent = error.message; }
      finally {
        button.disabled = false;
        if (more) more.disabled = false;
        ui.moreContent.disabled = !nextContent;
        ui.moreComments.disabled = !nextComments;
      }
    };
  }

  for (const button of tabs) {
    button.onclick = () => {
      for (const tab of tabs) {
        const selected = tab === button;
        tab.setAttribute('aria-pressed', String(selected));
        ui[tab.dataset.view].hidden = !selected;
      }
      renderCalendar();
    };
  }
  ui.prevMonth.onclick = () => changeMonth(-1);
  ui.nextMonth.onclick = () => changeMonth(1);
  ui.todayMonth.onclick = () => { month = dateKey(Date.now()).slice(0, 7); renderCalendar(); };
  ui.contentSearch.oninput = ui.contentFilter.onchange = renderContent;
  bind(ui.loadContent, ui.contentStatus, () => loadContent(false), ui.moreContent);
  bind(ui.moreContent, ui.contentStatus, () => loadContent(true), ui.loadContent);
  bind(ui.loadAnalytics, ui.analyticsStatus, loadAnalytics);
  bind(ui.loadComments, ui.commentStatus, () => loadComments(false), ui.moreComments);
  bind(ui.moreComments, ui.commentStatus, () => loadComments(true), ui.loadComments);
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

  return renderCalendar;
}
