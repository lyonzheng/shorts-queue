export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

export function queueSnapshot(clips, device, channel, updatedAt = new Date().toISOString()) {
  return {
    version: 1, device, channel, updatedAt,
    clips: clips.map(clip => ({
      title: clip.title,
      release: clip.release || null,
      size: clip.size,
      offset: clip.offset || 0,
      state: clip.videoId ? 'Uploaded' : clip.session ? 'Started' : 'Pending',
    })),
  };
}

export function driveQueueSync({ request, currentChannel, readQueue, status, show, device }) {
  const drive = 'https://www.googleapis.com/drive/v3/files';
  const uploads = 'https://www.googleapis.com/upload/drive/v3/files';
  let timer;
  let generation = 0;

  async function list(channel, own = false) {
    const properties = { kind: 'shorts-queue-device-v1', channel, ...(own ? { device } : {}) };
    const clauses = Object.entries(properties).map(([key, value]) => "appProperties has { key='" + key + "' and value='" + value + "' }");
    const files = [];
    let pageToken;
    do {
      const params = { spaces: 'appDataFolder', q: clauses.join(' and '), fields: 'nextPageToken,files(id,modifiedTime,appProperties)', pageSize: 100, orderBy: 'modifiedTime desc' };
      if (pageToken) params.pageToken = pageToken;
      const page = await request(drive + '?' + new URLSearchParams(params));
      files.push(...(page.files || []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return files;
  }

  async function publish() {
    const channel = currentChannel();
    if (!channel?.driveSync) return;
    const lockName = 'shorts-drive-publish-' + channel.id;
    await navigator.locks.request(lockName, async () => {
      if (currentChannel() !== channel) return;
      const [file] = await list(channel.id, true);
      const snapshot = queueSnapshot(await readQueue(), device, channel.id);
      if (currentChannel() !== channel) return;
      if (file) {
        await request(uploads + '/' + encodeURIComponent(file.id) + '?uploadType=media', {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(snapshot),
        });
      } else {
        const boundary = 'shorts_' + crypto.randomUUID();
        const metadata = { name: 'Shorts Queue ' + device, parents: ['appDataFolder'],
          appProperties: { kind: 'shorts-queue-device-v1', channel: channel.id, device } };
        await request(uploads + '?uploadType=multipart', {
          method: 'POST',
          headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
          body: '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(metadata)
            + '\r\n--' + boundary + '\r\nContent-Type: application/json\r\n\r\n' + JSON.stringify(snapshot)
            + '\r\n--' + boundary + '--\r\n',
        });
      }
    });
  }

  function schedule() {
    if (!currentChannel()?.driveSync || timer !== undefined) return;
    timer = setTimeout(async () => {
      timer = undefined;
      try { await publish(); }
      catch (error) { status('Device sync: ' + error.message); }
    }, 5000);
  }

  async function refresh() {
    const version = ++generation;
    const channel = currentChannel();
    if (!channel?.driveSync) {
      show([]);
      status('Enable device sync in Settings and reconnect to see queues from other devices.');
      return;
    }
    status('Checking Google Drive…');
    try {
      const files = await list(channel.id);
      const latest = new Map();
      for (const file of files) {
        const source = file.appProperties?.device;
        if (source && source !== device && !latest.has(source)) latest.set(source, file.id);
      }
      const snapshots = await Promise.allSettled([...latest.values()].map(id =>
        request(drive + '/' + encodeURIComponent(id) + '?alt=media')));
      if (version !== generation || currentChannel() !== channel) return;
      const queues = snapshots.filter(result => result.status === 'fulfilled')
        .map(result => result.value)
        .filter(snapshot => snapshot?.version === 1 && snapshot.channel === channel.id && Array.isArray(snapshot.clips));
      show(queues);
      status(snapshots.some(result => result.status === 'rejected')
        ? 'Some device queues could not be read. Refresh to try again.'
        : queues.length ? 'Updated from Google Drive.' : 'No other devices have synced this channel yet.');
    } catch (error) {
      if (version === generation && currentChannel() === channel) status('Device sync: ' + error.message);
    }
  }

  async function syncNow() {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    try {
      if (currentChannel()?.driveSync) {
        status('Saving this device’s queue…');
        await publish();
      }
      await refresh();
    } catch (error) {
      status('Device sync: ' + error.message);
    }
  }

  return { schedule, refresh, syncNow };
}
