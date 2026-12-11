import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { publishMirror, wantedFiles } from './publish-file-fallback.mjs';

const primary = 'https://example.workers.dev';
const site = 'music-files-fallback';
const path = id => '/files/u/' + 'a'.repeat(32) + '/' + id + '-document.pdf';
const source = id => ({ pdfUrl: primary + path(id) });
const hash = 'a'.repeat(64);

it('keeps active room originals and selections, and omits expired rooms and deleted library records', () => {
  const tile = '/files/u/' + 'a'.repeat(32) + '/5-0.jpg';
  expect(wantedFiles(primary, {
    songbook: source(1),
    songs: { a: source(2), b: { ...source(3), deletedAt: 1 }, image: { segments: [{ url: primary + tile }] } },
    rooms: { active: { ...source(3), sheet: source(4), expiresAt: 2 }, expired: { ...source(6), expiresAt: 1 } }
  }, 1)).toEqual([path(1), path(2), path(3), path(4), tile]);
});

function fixture(changeDuringPublish = false) {
  const calls = [];
  const files = {};
  const old = 'sites/' + site + '/versions/old';
  const next = 'sites/' + site + '/versions/new';
  let reads = 0;
  const snapshot = async () => ({ songs: {
    existing: source(1), added: source(2), concurrent: ++reads > 1 && changeDuringPublish ? source(4) : null
  } });
  const send = async (url, init) => {
    const { pathname, hostname } = new URL(url);
    calls.push([init.method || 'GET', pathname]);
    if (hostname === 'example.workers.dev') {
      expect(init.headers?.Authorization).toBeUndefined();
      return new Response('%PDF-original', { headers: { 'Content-Type': 'application/pdf' } });
    }
    if (hostname === 'upload-firebasehosting.googleapis.com') {
      expect(gunzipSync(init.body).toString()).toBe('%PDF-original');
      expect(pathname.endsWith(createHash('sha256').update(init.body).digest('hex'))).toBe(true);
      return new Response();
    }
    if (pathname.endsWith('/channels/live')) return Response.json({ release: { version: { name: old } } });
    if (pathname.endsWith('/old/files')) return Response.json({ files: [{ path: '/__/firebase/init.js', hash }, { path: '/__/firebase/init.json', hash }, { path: path(1), hash }, { path: path(3), hash }] });
    if (pathname.endsWith('/versions')) return Response.json({ name: next });
    if (pathname.endsWith(':populateFiles')) {
      const incoming = JSON.parse(init.body).files;
      Object.assign(files, incoming);
      return Response.json({ uploadRequiredHashes: Object.values(incoming).filter(value => value !== hash), uploadUrl: 'https://upload-firebasehosting.googleapis.com/upload' });
    }
    return Response.json({ status: 'FINALIZED', versionBytes: '100' });
  };
  return { options: { site, primary, token: 'fake', snapshot, send }, calls, files };
}

it('publishes the new compressed bytes, retains old hashes and removes unreferenced paths', async () => {
  const { options, calls, files } = fixture();
  expect(await publishMirror(options)).toEqual({ published: true, files: 2 });
  expect(Object.keys(files)).toEqual([path(1), path(2)]);
  expect(files[path(1)]).toBe(hash);
  expect(calls.at(-1)).toEqual(['POST', '/v1beta1/sites/' + site + '/channels/live/releases']);
});

it('abandons a draft when a concurrent upload changes the desired files', async () => {
  const { options, calls } = fixture(true);
  await expect(publishMirror(options)).rejects.toThrow('changed during publication');
  expect(calls.at(-1)).toEqual(['DELETE', '/v1beta1/sites/' + site + '/versions/new']);
  expect(calls.some(([, path]) => path.endsWith('/releases'))).toBe(false);
});
