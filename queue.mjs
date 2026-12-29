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
