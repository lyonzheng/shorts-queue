export const CHUNK = 8 * 1024 * 1024;

export function clipKey(file) {
  return JSON.stringify([file.webkitRelativePath || file.name, file.size, file.lastModified]);
}

export function titleFor(template, name, index) {
  return template.replaceAll('{filename}', () => name.replace(/\.[^.]+$/, ''))
    .replaceAll('{number}', String(index + 1)).trim();
}

export function nextOffset(range, size) {
  if (!range) return 0;
  const match = /^bytes=0-(\d+)$/.exec(range);
  const offset = match && Number(match[1]) + 1;
  if (!offset || offset >= size) throw new Error('YouTube returned an unexpected upload range.');
  return offset;
}

export function metadataFor(clip) {
  const status = { privacyStatus: 'private', selfDeclaredMadeForKids: clip.kids };
  if (clip.release) status.publishAt = clip.release;
  return { snippet: { title: clip.title, description: clip.description, categoryId: '20' }, status };
}

export const canReorder = clip => !clip.videoId && !clip.session;

export function reorderPending(clips, compare) {
  const pending = clips.filter(canReorder).sort(compare);
  let index = 0;
  return clips.map(clip => canReorder(clip) ? pending[index++] : clip);
}

// Read MP4/MOV box headers without loading the media payload.
export async function fileDate(file) {
  const fallback = { at: file.lastModified, source: 'Modified' };
  if (!/\.(mp4|m4v|mov)$/i.test(file.name)) return fallback;
  async function findBox(start, limit, wanted) {
    let offset = start;
    for (let count = 0; count < 256 && offset + 8 <= limit; count++) {
      const data = new DataView(await file.slice(offset, Math.min(offset + 16, limit)).arrayBuffer());
      let size = data.getUint32(0);
      const type = String.fromCharCode(...[4, 5, 6, 7].map(index => data.getUint8(index)));
      const header = size === 1 ? 16 : 8;
      if (size === 1) size = Number(data.getBigUint64(8));
      if (size === 0) size = limit - offset;
      if (!Number.isSafeInteger(size) || size < header || offset + size > limit) return;
      if (type === wanted) return { start: offset + header, end: offset + size };
      offset += size;
    }
  }
  try {
    const movie = await findBox(0, file.size, 'moov');
    if (!movie) return fallback;
    const header = await findBox(movie.start, movie.end, 'mvhd');
    if (!header) return fallback;
    const data = new DataView(await file.slice(header.start, Math.min(header.start + 12, header.end)).arrayBuffer());
    const version = data.getUint8(0);
    if (version !== 0 && version !== 1) return fallback;
    const seconds = version === 0 ? data.getUint32(4) : Number(data.getBigUint64(4));
    const at = Date.UTC(1904, 0, 1) + seconds * 1000;
    return at > 0 && at < Date.now() + 86400000 ? { at, source: 'Media creation' } : fallback;
  } catch {
    return fallback;
  }
}
