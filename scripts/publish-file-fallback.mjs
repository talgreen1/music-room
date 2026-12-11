import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

const assetPath = /^\/files\/[A-Za-z0-9_-]{1,128}\/[a-f0-9]{32}\/[0-9]+-(document\.pdf|[0-9]\.jpg|[1-3][0-9]\.jpg)$/;
const hostingApi = 'https://firebasehosting.googleapis.com/v1beta1/';

export function wantedFiles(origin, { songs, songbook, rooms }, now = Date.now()) {
  const files = new Set();
  function include(url) {
    if (typeof url !== 'string' || !url.startsWith(origin + '/')) return;
    const path = url.slice(origin.length);
    if (assetPath.test(path)) files.add(path);
  }
  function includeSource(source) {
    include(source?.pdfUrl);
    for (const tile of Object.values(source?.segments || {})) include(tile?.url);
  }
  includeSource(songbook);
  for (const song of Object.values(songs || {})) if (song && !song.deletedAt) includeSource(song);
  for (const room of Object.values(rooms || {})) {
    if (!(room?.expiresAt > now)) continue;
    includeSource(room);
    includeSource(room.sheet);
  }
  return [...files].sort();
}

export async function publishMirror({ site, primary, token, snapshot, send = fetch }) {
  if (!/^[a-z][a-z0-9-]{0,20}-fallback$/.test(site)) throw new Error('Use a dedicated Firebase Hosting site ending in -fallback.');
  if (!/^https:\/\/[a-z0-9.-]+\.workers\.dev$/.test(primary)) throw new Error('Configure the canonical Worker origin.');
  const parent = 'sites/' + site;
  const auth = { Authorization: 'Bearer ' + token };
  async function request(url, options = {}) {
    const response = await send(url, { redirect: 'error', signal: AbortSignal.timeout(60_000), ...options });
    if (!response.ok) throw new Error('Mirror request failed with HTTP ' + response.status);
    return response;
  }
  async function api(path, method = 'GET', body) {
    const response = await request(hostingApi + path, {
      method,
      headers: { ...auth, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    return method === 'DELETE' ? undefined : response.json();
  }
  const channel = parent + '/channels/live';
  const current = (await api(channel)).release?.version?.name;
  const previous = new Map();
  if (current) {
    let token;
    do {
      const query = new URLSearchParams({ status: 'ACTIVE', ...(token ? { pageToken: token } : {}) });
      const page = await api(current + '/files?' + query);
      for (const file of page.files || []) {
        // Firebase generates these entries for every finalized version.
        if (file.path === '/__/firebase/init.js' || file.path === '/__/firebase/init.json') continue;
        if (!assetPath.test(file.path) || !/^[a-f0-9]{64}$/.test(file.hash)) throw new Error('Unexpected file on the dedicated mirror site.');
        previous.set(file.path, file.hash);
      }
      token = page.nextPageToken;
    } while (token);
  }
  const desired = wantedFiles(primary, await snapshot());
  if (desired.length === previous.size && desired.every(path => previous.has(path))) return { published: false, files: desired.length };

  const draft = await api(parent + '/versions', 'POST', { config: {
    headers: [{ glob: '**', headers: {
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=3600',
      'X-Robots-Tag': 'noindex, nofollow'
    } }]
  } });
  if (!draft.name?.startsWith(parent + '/versions/')) throw new Error('Unexpected Hosting version.');
  let releasing = false;
  try {
    const retained = desired.filter(path => previous.has(path));
    for (let offset = 0; offset < retained.length; offset += 1000) {
      const files = Object.fromEntries(retained.slice(offset, offset + 1000).map(path => [path, previous.get(path)]));
      const result = await api(draft.name + ':populateFiles', 'POST', { files });
      if (result.uploadRequiredHashes?.length) throw new Error('Previously published content is missing.');
    }
    for (const path of desired.filter(path => !previous.has(path))) {
      const source = await request(primary + path);
      const pdf = path.endsWith('.pdf');
      if (source.headers.get('content-type')?.split(';')[0] !== (pdf ? 'application/pdf' : 'image/jpeg')) throw new Error('Unexpected source content type.');
      const data = Buffer.from(await source.arrayBuffer());
      const valid = pdf ? data.subarray(0, 1024).includes('%PDF-') :
        data[0] === 255 && data[1] === 216 && data.at(-2) === 255 && data.at(-1) === 217;
      if (!valid || data.length > (pdf ? 30 : 3) * 1024 * 1024) throw new Error('Invalid source file.');
      const compressed = gzipSync(data);
      const hash = createHash('sha256').update(compressed).digest('hex');
      const { uploadUrl, uploadRequiredHashes = [] } = await api(draft.name + ':populateFiles', 'POST', { files: { [path]: hash } });
      if (uploadRequiredHashes.includes(hash)) {
        if (!uploadUrl || new URL(uploadUrl).origin !== 'https://upload-firebasehosting.googleapis.com') throw new Error('Unexpected Hosting upload origin.');
        await request(uploadUrl + '/' + hash, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/octet-stream' }, body: compressed });
      }
    }
    // Recheck releases and retention before exposing the new paths.
    const latest = wantedFiles(primary, await snapshot());
    if (JSON.stringify(latest) !== JSON.stringify(desired) || (await api(channel)).release?.version?.name !== current) {
      throw new Error('File references or Hosting release changed during publication. Retry reconciliation.');
    }
    const finalized = await api(draft.name + '?update_mask=status', 'PATCH', { status: 'FINALIZED' });
    const bytes = Number(finalized.versionBytes || 0);
    if (finalized.status !== 'FINALIZED' || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > 2 * 1024 ** 3) {
      throw new Error('The finalized file copy exceeds the mirror storage budget or could not be verified.');
    }
    releasing = true;
    await api(channel + '/releases?versionName=' + encodeURIComponent(draft.name), 'POST', {});
    return { published: true, files: desired.length };
  } catch (error) {
    if (!releasing) await api(draft.name, 'DELETE').catch(() => {});
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { MIRROR_DATABASE_URL, MIRROR_PRIMARY_ORIGIN, MIRROR_HOSTING_SITE, MIRROR_ACCESS_TOKEN } = process.env;
  if (!/^https:\/\/[a-z0-9.-]+\.(firebasedatabase\.app|firebaseio\.com)$/.test(MIRROR_DATABASE_URL || '') || !MIRROR_ACCESS_TOKEN) {
    throw new Error('Configure the publisher database URL and short-lived Google access token.');
  }
  // Read rooms last so that a file pinned during catalog changes is retained.
  async function snapshot() {
    const result = {};
    for (const key of ['songbook', 'songs', 'rooms']) {
      const response = await fetch(MIRROR_DATABASE_URL + '/' + key + '.json', {
        headers: { Authorization: 'Bearer ' + MIRROR_ACCESS_TOKEN },
        signal: AbortSignal.timeout(30_000),
        redirect: 'error'
      });
      if (!response.ok) throw new Error('Could not read ' + key + ' (HTTP ' + response.status + ').');
      result[key] = await response.json();
    }
    return result;
  }
  console.log(await publishMirror({ site: MIRROR_HOSTING_SITE, primary: MIRROR_PRIMARY_ORIGIN, token: MIRROR_ACCESS_TOKEN, snapshot }));
}
