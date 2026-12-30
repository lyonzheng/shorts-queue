const pacificDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
});
const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const counts = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const playbackMetrics = ['averageViewPercentage', 'averageViewDuration', 'estimatedMinutesWatched', 'engagedViews'];

export function durationSeconds(value) {
  const parts = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(value);
  if (!parts) return null;
  const [, days = 0, hours = 0, minutes = 0, seconds = 0] = parts;
  return Number(days) * 86400 + Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
}

export function formatDuration(seconds) {
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const rest = String(total % 60).padStart(2, '0');
  return hours ? hours + ':' + String(minutes).padStart(2, '0') + ':' + rest : minutes + ':' + rest;
}

function reportingDates(period, publishedAt) {
  const end = new Date(pacificDate.format(Date.now()) + 'T00:00:00Z');
  end.setUTCDate(end.getUTCDate() - 1);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - Number(period === 'published' ? 28 : period) + 1);
  const published = Date.parse(publishedAt);
  return {
    startDate: period === 'published' && Number.isFinite(published)
      ? pacificDate.format(published) : start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
  };
}

function retentionPoints(report) {
  const headers = (report.columnHeaders || []).map(header => header.name);
  const position = headers.indexOf('elapsedVideoTimeRatio');
  const watched = headers.indexOf('audienceWatchRatio');
  return (report.rows || []).map(row => ({ position: row[position], watched: row[watched] }))
    .filter(point => Number.isFinite(point.position) && point.position >= 0 && point.position <= 1
      && Number.isFinite(point.watched) && point.watched >= 0)
    .sort((a, b) => a.position - b.position);
}

function mountChart(ui, points, duration) {
  const canvas = ui.retentionChart;
  const slider = ui.retentionPosition;
  const ctx = canvas.getContext('2d');
  const tickLabel = position => duration >= 4 ? formatDuration(position * duration) : percentage.format(position);
  const peak = Math.max(1, ...points.map(point => point.watched));
  const step = Math.ceil(peak) / 4;
  const top = Math.ceil(peak / step) * step;
  let index = 0;
  let plotLeft = 56;
  let plotWidth = 1;

  function draw() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!ctx || !width || !height) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.scale(dpr, dpr);
    const yTop = 14;
    const yBottom = height - 30;
    plotLeft = 56;
    plotWidth = width - plotLeft - 18;
    const x = position => plotLeft + position * plotWidth;
    const y = ratio => yBottom - (yBottom - yTop) * ratio / top;
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillStyle = '#b6becb';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let value = 0; value <= top; value += step) {
      ctx.strokeStyle = value === 1 ? '#777e8c' : '#383e49';
      ctx.beginPath();
      ctx.moveTo(plotLeft, y(value));
      ctx.lineTo(x(1), y(value));
      ctx.stroke();
      ctx.fillText(percentage.format(value), plotLeft - 8, y(value));
    }
    ctx.textAlign = 'center';
    for (const position of (width < 320 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1])) {
      ctx.fillText(tickLabel(position), x(position), yBottom + 17);
    }
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#a5e4cd';
    ctx.beginPath();
    points.forEach((point, i) => {
      if (i === 0 || point.position - points[i - 1].position > 0.011) ctx.moveTo(x(point.position), y(point.watched));
      else ctx.lineTo(x(point.position), y(point.watched));
    });
    ctx.stroke();
    ctx.fillStyle = '#a5e4cd';
    for (const point of points) ctx.fillRect(x(point.position) - 1, y(point.watched) - 1, 2, 2);
    const point = points[index];
    ctx.strokeStyle = '#818d9e';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x(point.position), yTop);
    ctx.lineTo(x(point.position), yBottom);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x(point.position), y(point.watched), 4, 0, 2 * Math.PI);
    ctx.fill();
  }

  function select(next) {
    index = next;
    const point = points[index];
    const position = percentage.format(point.position);
    const label = duration >= 4 ? tickLabel(point.position) + ' (' + position + ')' : position;
    const readout = label + ' · ' + percentage.format(point.watched) + ' watched';
    slider.value = String(index);
    slider.setAttribute('aria-valuetext', readout);
    ui.retentionReadout.textContent = readout;
    draw();
  }

  slider.max = String(points.length - 1);
  slider.disabled = points.length === 1;
  slider.oninput = () => select(Number(slider.value));
  function selectPointer(event) {
    const position = (event.offsetX - plotLeft) / plotWidth;
    const nearest = points.reduce((best, point, i) =>
      Math.abs(point.position - position) < Math.abs(points[best].position - position) ? i : best, 0);
    if (nearest !== index) select(nearest);
  }
  canvas.onpointerdown = selectPointer;
  canvas.onpointermove = event => { if (event.pointerType !== 'touch') selectPointer(event); };
  const observer = new ResizeObserver(draw);
  observer.observe(canvas);
  select(0);
  return () => {
    observer.disconnect();
    canvas.onpointerdown = canvas.onpointermove = slider.oninput = null;
  };
}

export function videoRetention(ui, request) {
  const periodKey = 'shorts-video-retention-period';
  let current;
  let requestVersion = 0;
  let disposeChart;

  function clear() {
    requestVersion++;
    disposeChart?.();
    disposeChart = null;
    ui.retentionPlot.hidden = ui.retentionMetrics.hidden = true;
    ui.retentionSummaryNote.textContent = '';
  }

  function reset() {
    current = null;
    clear();
    ui.retentionStatus.textContent = '';
    ui.retentionPeriod.disabled = ui.retentionRefresh.disabled = true;
    ui.retentionConnect.hidden = true;
  }

  function renderMetrics(report) {
    const row = report.rows?.[0];
    if (!row) return false;
    const metrics = new Map((report.columnHeaders || []).map((header, index) => [header.name, row[index]]));
    for (const [key, node, format] of [
      ['averageViewPercentage', ui.retentionAverage, value => percentage.format(value / 100)],
      ['averageViewDuration', ui.retentionDuration, formatDuration],
      ['estimatedMinutesWatched', ui.retentionWatchTime, value => value < 60
        ? counts.format(value) + ' min' : counts.format(value / 60) + ' h'],
      ['engagedViews', ui.retentionEngagedViews, value => counts.format(value)],
    ]) {
      const value = metrics.get(key);
      node.textContent = Number.isFinite(value) ? format(value) : '—';
    }
    ui.retentionMetrics.hidden = false;
    return true;
  }

  async function load() {
    if (!current) return;
    clear();
    const { video, isCurrent } = current;
    const version = requestVersion;
    const dates = reportingDates(ui.retentionPeriod.value, video.status.publishAt || video.snippet.publishedAt);
    if (dates.startDate > dates.endDate) {
      ui.retentionStatus.textContent = 'No complete reporting days since this video was published.';
      return;
    }
    ui.retentionStatus.textContent = 'Loading retention…';
    const report = params => request('https://youtubeanalytics.googleapis.com/v2/reports?' + new URLSearchParams({
      ids: 'channel==MINE', filters: 'video==' + video.id, ...dates, ...params,
    }));
    const apply = callback => result => {
      if (version === requestVersion && isCurrent()) callback(result);
    };
    void report({ metrics: playbackMetrics.join(',') }).then(apply(summary => {
      if (!renderMetrics(summary)) ui.retentionSummaryNote.textContent = 'No playback totals for this period.';
    }), apply(() => {
      ui.retentionSummaryNote.textContent = 'YouTube couldn’t load playback totals for this period.';
    }));
    try {
      const retention = await report({ dimensions: 'elapsedVideoTimeRatio', metrics: 'audienceWatchRatio' });
      if (version !== requestVersion || !isCurrent()) return;
      const points = retentionPoints(retention);
      if (!points.length) {
        ui.retentionStatus.textContent = 'YouTube hasn’t returned retention data for this period.';
        return;
      }
      ui.retentionStatus.textContent = dates.startDate + ' to ' + dates.endDate + ' (Pacific Time). Recent data may lag.';
      ui.retentionPlot.hidden = false;
      disposeChart = mountChart(ui, points, durationSeconds(video.contentDetails?.duration));
    } catch (error) {
      if (version !== requestVersion || !isCurrent()) return;
      ui.retentionPlot.hidden = true;
      ui.retentionStatus.textContent = error.message;
    }
  }

  try {
    const period = localStorage.getItem(periodKey);
    if (Array.from(ui.retentionPeriod.options).some(option => option.value === period)) ui.retentionPeriod.value = period;
  } catch {}
  ui.retentionPeriod.onchange = () => {
    try { localStorage.setItem(periodKey, ui.retentionPeriod.value); } catch {}
    void load();
  };
  ui.retentionRefresh.onclick = load;
  return {
    reset,
    show(video, channel, isCurrent) {
      if (video.snippet.channelId !== channel.id) {
        ui.retentionStatus.textContent = 'Retention is available for videos owned by the connected channel.';
        return;
      }
      if (!channel.analytics) {
        ui.retentionStatus.textContent = 'Reconnect with YouTube Analytics access to see retention.';
        ui.retentionConnect.hidden = false;
        return;
      }
      current = { video, isCurrent };
      ui.retentionPeriod.disabled = ui.retentionRefresh.disabled = false;
      void load();
    },
  };
}

