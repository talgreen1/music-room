import { randomInt, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { MAX_ZOOM, MIN_ZOOM, type Room, type Position } from '../src/model';
import { SongLibrary } from './song-library';
import { DiagnosticStore } from './diagnostic-store';
import { ErrorStore } from './error-store';
import type { RoomErrorReport } from '../src/error-report';
import type { DiagnosticReport } from '../src/diagnostic-report';
import { roomUploads } from '../src/song-library';
import { AdminSessions } from './admin-auth';
import { validateSongbook, validatePdfUpload, MAX_PDF_BYTES, type Songbook } from '../src/songbook';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { validateFile, isPdfFile, validateJpeg, MAX_IMAGE_BYTES, type SharedFile } from '../src/sheets';

type Listener = (room: Room | null) => void;
type Entry = { room: Room; token: string; members: Map<string, string>; listeners: Set<Listener> };
export class LocalRoomStore {
  private rooms = new Map<string, Entry>();
  constructor(private now = Date.now, private code = () => String(randomInt(100000, 1000000))) {}
  create(descriptor: Pick<Room, 'masterId' | 'pdfUrl' | 'pdfVersion' | 'pdfTitle' | 'sheet'>) {
    this.prune();
    for (let attempt = 0; attempt < 20; attempt++) {
      const code = this.code();
      if (this.rooms.has(code)) continue;
      const now = this.now();
      const room: Room = { ...descriptor, createdAt: now, expiresAt: now + 86400000, position: { page: 1, offset: 0, zoom: 1, sourceId: descriptor.sheet?.id || 'pdf', sequence: 0, updatedAt: now } };
      const token = randomBytes(32).toString('hex');
      this.rooms.set(code, { room, token, members: new Map(), listeners: new Set() });
      return { code, room: structuredClone(room), token };
    }
    throw new Error('Could not reserve a room code.');
  }
  read(code: string) { const entry = this.rooms.get(code); return entry && entry.room.expiresAt > this.now() ? structuredClone(entry.room) : null; }
  authorized(code: string, token: string) { const entry = this.rooms.get(code); return Boolean(entry && entry.room.expiresAt > this.now() && token && token === entry.token); }
  join(code: string) {
    if (!this.read(code)) return null;
    const token = randomBytes(32).toString('hex'), ownerId = randomBytes(16).toString('hex');
    this.rooms.get(code)!.members.set(token, ownerId);
    return { token, memberId: ownerId };
  }
  canControl(code: string, token: string) { const id = this.uploader(code, token); return Boolean(id && (this.authorized(code, token) || this.read(code)?.controllers?.[id])); }
  control(code: string, token: string, action: 'request' | 'release' | 'approve' | 'deny', id?: string) {
    const member = this.uploader(code, token), entry = this.rooms.get(code);
    if (!member || !entry) throw new Error('Join an active room.');
    if (action === 'approve' || action === 'deny') {
      if (!this.authorized(code, token)) throw new Error('Only the room owner can approve requests.');
      if (!id || !entry.room.controlRequests?.[id]) throw new Error('Request is no longer pending.');
      if (action === 'approve') { this.grantControl(code, id); return; }
      delete entry.room.controlRequests![id];
    } else {
      entry.room.controlRequests ||= {};
      if (action === 'request') entry.room.controlRequests[member] = true;
      else { delete entry.room.controlRequests[member]; delete entry.room.controllers?.[member]; }
    }
    for (const listener of entry.listeners) listener(structuredClone(entry.room));
  }
  grantControl(code: string, id: string) {
    const entry = this.rooms.get(code);
    if (!this.read(code) || !entry || ![...entry.members.values()].includes(id)) throw new Error('Participant is no longer in this room.');
    entry.room.controllers ||= {}; entry.room.controllers[id] = true;
    delete entry.room.controlRequests?.[id];
    for (const listener of entry.listeners) listener(structuredClone(entry.room));
  }
  uploader(code: string, token: string): string | undefined {
    const room = this.read(code); if (!room || !token) return;
    return this.authorized(code, token) ? room.masterId : this.rooms.get(code)!.members.get(token);
  }
  changeSheet(code: string, token: string, value?: SharedFile, location = { page: 1, offset: 0 }): 'ok' | 'missing' | 'forbidden' | 'invalid' {
    if (!this.read(code)) return 'missing';
    if (!this.canControl(code, token)) return 'forbidden';
    const entry = this.rooms.get(code)!;
    let sheet: SharedFile | undefined;
    try { sheet = value !== undefined ? validateFile(value) : undefined; } catch { return 'invalid'; }
    if (!Number.isInteger(location?.page) || location.page < 1 || location.page > 10000 || !Number.isFinite(location.offset) || location.offset < 0 || location.offset > 1) return 'invalid';
    if (sheet) entry.room.sheet = sheet; else delete entry.room.sheet;
    entry.room.position = { page: location.page, offset: location.offset, horizontal: 0, zoom: 1, sourceId: sheet?.id || 'pdf', sequence: (entry.room.position.sequence || 0) + 1, updatedAt: this.now() };
    for (const listener of entry.listeners) listener(structuredClone(entry.room));
    return 'ok';
  }
  publish(code: string, token: string, position: Position): 'ok' | 'missing' | 'forbidden' | 'invalid' {
    const entry = this.rooms.get(code);
    if (!entry || entry.room.expiresAt <= this.now()) return 'missing';
    if (!this.canControl(code, token)) return 'forbidden';
    if ((position.sourceId || 'pdf') !== (entry.room.sheet?.id || 'pdf')) return 'invalid';
    const horizontal = position.horizontal ?? 0;
    if (position.writerId !== undefined && (typeof position.writerId !== 'string' || !/^[a-f0-9]{32}$/.test(position.writerId))) return 'invalid';
    if (!Number.isInteger(position.page) || position.page < 1 || position.page > 10000 || !Number.isFinite(position.offset) || position.offset < 0 || position.offset > 1 || !Number.isFinite(position.zoom) || position.zoom < MIN_ZOOM || position.zoom > MAX_ZOOM || !Number.isFinite(horizontal) || horizontal < 0 || horizontal > 1) return 'invalid';
    entry.room.position = { ...(position.writerId ? { writerId: position.writerId } : {}), page: position.page, offset: position.offset, zoom: position.zoom, horizontal, sourceId: position.sourceId || 'pdf', sequence: (entry.room.position.sequence || 0) + 1, updatedAt: this.now() };
    for (const listener of entry.listeners) listener(structuredClone(entry.room));
    return 'ok';
  }
  subscribe(code: string, listener: Listener) {
    const entry = this.rooms.get(code);
    if (!entry || entry.room.expiresAt <= this.now()) { listener(null); return () => {}; }
    entry.listeners.add(listener); listener(structuredClone(entry.room));
    return () => { entry.listeners.delete(listener); };
  }
  prune() {
    for (const [code, entry] of this.rooms) if (entry.room.expiresAt <= this.now()) {
      for (const listener of entry.listeners) listener(null);
      this.rooms.delete(code);
    }
  }
  list() { this.prune(); return Object.fromEntries([...this.rooms].map(([code, entry]) => [code, structuredClone(entry.room)])); }
  delete(code?: string) {
    for (const [key, entry] of this.rooms) if (!code || code === key) {
      this.rooms.delete(key); for (const listener of entry.listeners) listener(null);
    }
  }
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body));
};
async function body(req: IncomingMessage, limit = 16384): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > limit) throw new Error('Request too large.'); chunks.push(Buffer.from(chunk)); }
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Expected an object.');
  return parsed as Record<string, unknown>;
}

async function uploadScreenshot(req: IncomingMessage) {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > MAX_IMAGE_BYTES) throw new Error('Screenshot segment is too large.'); chunks.push(Buffer.from(chunk)); }
  const bytes = Buffer.concat(chunks); validateJpeg(bytes);
  const filename = `${randomBytes(16).toString('hex')}.jpg`;
  await mkdir('.local-data/sheets', { recursive: true }); await writeFile(`.local-data/sheets/${filename}`, bytes, { flag: 'wx' });
  return { url: `/api/sheets/${filename}` };
}
async function localSong(input: unknown) {
  const song = validateFile(input as SharedFile);
  if (isPdfFile(song)) {
    const name = /^\/api\/songbooks\/([a-f0-9]{32}\.pdf)$/.exec(song.pdfUrl)?.[1];
    if (!name) throw new Error('Invalid local PDF URL.');
    await readFile(`.local-data/songbooks/${name}`);
  } else {
    for (const segment of song.segments) { const name = /^\/api\/sheets\/([a-f0-9]{32}\.jpg)$/.exec(segment.url)?.[1]; if (!name) throw new Error('Invalid local screenshot URL.'); await readFile(`.local-data/sheets/${name}`); }
  }
  return song;
}

async function uploadPdf(req: IncomingMessage) {
  if (Number(req.headers['content-length']) > MAX_PDF_BYTES) throw new Error('Choose a PDF file up to 30 MB.');
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > MAX_PDF_BYTES) throw new Error('Choose a PDF file up to 30 MB.'); chunks.push(Buffer.from(chunk)); }
  const bytes = Buffer.concat(chunks); validatePdfUpload(size, bytes);
  const filename = `${randomBytes(16).toString('hex')}.pdf`;
  await mkdir('.local-data/songbooks', { recursive: true }); await writeFile(`.local-data/songbooks/${filename}`, bytes, { flag: 'wx' });
  return { pdfUrl: `/api/songbooks/${filename}` };
}

/** Development-only shared backend. No cloud accounts or extra packages needed. */
export function localRoomsPlugin(env: Record<string, string> = {}): Plugin {
  const store = new LocalRoomStore();
  const library = new SongLibrary();
  const diagnostics = new DiagnosticStore();
  const errors = new ErrorStore();
  const errorSessions = new Map<string, number>();
  const activeSongIds = () => new Set(Object.values(store.list()).flatMap(room => room.sheet ? [room.sheet.id] : []));
  const auth = env.MUSIC_ADMIN_PASSWORD ? new AdminSessions(env.MUSIC_ADMIN_PASSWORD) : undefined;
  let current: Songbook = { pdfUrl: env.VITE_PDF_URL || '/songbooks/songbook-2026-10.pdf', pdfVersion: env.VITE_PDF_VERSION || '2026-10', pdfTitle: env.VITE_PDF_TITLE || 'חוברת שירים' };
  const loaded = readFile('.local-data/songbook.json', 'utf8').then(text => { current = validateSongbook(JSON.parse(text)); }).catch(error => { if (error.code !== 'ENOENT') console.error('Could not read saved songbook configuration', error); });
  return {
    name: 'music-room-local-backend',
    configureServer(server) {
      const expiry = setInterval(() => store.prune(), 10000); expiry.unref();
      server.httpServer?.once('close', () => clearInterval(expiry));
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url || '/', 'http://localhost');
        if (!url.pathname.startsWith('/api/local-rooms') && !url.pathname.startsWith('/api/admin') && !url.pathname.startsWith('/api/sheets/') && !url.pathname.startsWith('/api/songbooks/') && url.pathname !== '/api/songbook' && url.pathname !== '/api/songs' && url.pathname !== '/api/default-file') { next(); return; }
        void (async () => {
          // Prevent other websites from creating/modifying local rooms through the browser.
          if (req.method !== 'GET' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) { json(res, 403, { error: 'Origin not allowed.' }); return; }
          await loaded;
          if (url.pathname === '/api/local-rooms/error-session' && req.method === 'POST') {
            for (const [id, expires] of errorSessions) if (expires <= Date.now()) errorSessions.delete(id);
            const existing = /(?:^|;\s*)music_errors=([a-f0-9]{32})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
            if (existing && errorSessions.has(existing)) { json(res, 200, { ok: true }); return; }
            if (errorSessions.size >= 200) { json(res, 429, { error: 'Report session limit.' }); return; }
            const id = randomBytes(16).toString('hex'); errorSessions.set(id, Date.now() + 86400000);
            res.setHeader('Set-Cookie', `music_errors=${id}; HttpOnly; SameSite=Strict; Path=/api/local-rooms; Max-Age=86400`);
            json(res, 200, { ok: true }); return;
          }
          const errorRoute = /^\/api\/local-rooms\/errors\/(\d+)$/.exec(url.pathname);
          if (errorRoute && req.method === 'POST') {
            const id = /(?:^|;\s*)music_errors=([a-f0-9]{32})(?:;|$)/.exec(req.headers.cookie || '')?.[1] || '';
            if ((errorSessions.get(id) || 0) <= Date.now()) { json(res, 401, { error: 'Report session required.' }); return; }
            await errors.save(id, errorRoute[1], await body(req, 65536) as unknown as RoomErrorReport); json(res, 200, { ok: true }); return;
          }
          if (url.pathname === '/api/default-file' && req.method === 'GET') { json(res, 200, { id: await library.defaultFile() }); return; }
          if (url.pathname === '/api/songs' && req.method === 'GET') { json(res, 200, await library.list()); return; }
          if (url.pathname.startsWith('/api/sheets/') && req.method === 'GET') {
            const filename = /^\/api\/sheets\/([a-f0-9]{32}\.jpg)$/.exec(url.pathname)?.[1];
            if (!filename) { json(res, 404, { error: 'Image not found.' }); return; }
            try { const bytes = await readFile(`.local-data/sheets/${filename}`); res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': bytes.length, 'Cache-Control': 'public,max-age=31536000,immutable', 'X-Content-Type-Options': 'nosniff' }); res.end(bytes); }
            catch { json(res, 404, { error: 'Image not found.' }); } return;
          }
          const joinRoute = /^\/api\/local-rooms\/(\d{6})\/members$/.exec(url.pathname);
          if (joinRoute && req.method === 'POST') {
            const member = store.join(joinRoute[1]);
            json(res, member ? 201 : 404, member || { error: 'Room unavailable.' }); return;
          }
          const controlRoute = /^\/api\/local-rooms\/(\d{6})\/control$/.exec(url.pathname);
          const diagnosticRoute = /^\/api\/local-rooms\/(\d{6})\/diagnostics\/([a-f0-9]{32})$/.exec(url.pathname);
          if (diagnosticRoute && req.method === 'POST') {
            const code = diagnosticRoute[1], token = req.headers.authorization?.replace(/^Bearer /, '') || '';
            const owner = store.uploader(code, token), room = store.read(code);
            if (!owner || !room) { json(res, 403, { error: 'Join an active room before sending diagnostics.' }); return; }
            const report = await body(req) as unknown as DiagnosticReport;
            if (store.uploader(code, token) !== owner) { json(res, 403, { error: 'Room session ended.' }); return; }
            await diagnostics.save(code, owner, diagnosticRoute[2], report, room.createdAt); json(res, 200, { ok: true }); return;
          }
          if (controlRoute && req.method === 'POST') {
            const input = await body(req), token = req.headers.authorization?.replace(/^Bearer /, '') || '';
            if (!['request', 'release', 'approve', 'deny'].includes(String(input.action))) throw new Error('Invalid control action.');
            try { store.control(controlRoute[1], token, input.action as 'request' | 'release' | 'approve' | 'deny', typeof input.memberId === 'string' ? input.memberId : undefined); json(res, 200, { ok: true }); }
            catch (error) { json(res, 403, { error: (error as Error).message }); } return;
          }
          const sheetRoute = /^\/api\/local-rooms\/(\d{6})\/(sheet|images|songs|pdfs)$/.exec(url.pathname);
          if (sheetRoute) {
            const code = sheetRoute[1], token = req.headers.authorization?.replace(/^Bearer /, '') || '';
            if (!store.read(code)) { json(res, 404, { error: 'Room unavailable.' }); return; }
            const ownerId = store.uploader(code, token);
            if (!ownerId || (sheetRoute[2] === 'sheet' && !store.canControl(code, token))) { json(res, 403, { error: sheetRoute[2] === 'sheet' ? 'Only the Master may change the shared file.' : 'Join the room before uploading files.' }); return; }
            if (sheetRoute[2] === 'songs' && req.method === 'POST') {
              const song = await localSong(await body(req));
              if (store.uploader(code, token) !== ownerId) { json(res, 403, { error: 'Room session expired.' }); return; }
              const saved = await library.save(song, ownerId, code); json(res, 201, saved); return;
            }
            if (sheetRoute[2] === 'sheet' && req.method === 'PUT') {
              const input = await body(req); if (!Object.hasOwn(input, 'sheet')) throw new Error('Missing sheet.');
              let sheet: SharedFile | undefined;
              if (input.sheet !== null) { const requested = validateFile(input.sheet as SharedFile); const saved = await library.get(requested.id); if (!saved) throw new Error('This song is no longer in the library.'); sheet = validateFile(saved); }
              const result = store.changeSheet(code, token, sheet, input.location === undefined ? undefined : input.location as { page: number; offset: number });
              json(res, result === 'ok' ? 200 : 400, result === 'ok' ? { ok: true } : { error: result }); return;
            }
            if (sheetRoute[2] === 'pdfs' && req.method === 'POST') { json(res, 201, await uploadPdf(req)); return; }
            if (sheetRoute[2] === 'images' && req.method === 'POST') {
              json(res, 201, await uploadScreenshot(req)); return;
            }
            json(res, 405, { error: 'Method not allowed.' }); return;
          }
          if (url.pathname.startsWith('/api/songbooks/') && req.method === 'GET') {
            const filename = /^\/api\/songbooks\/([a-f0-9]{32}\.pdf)$/.exec(url.pathname)?.[1];
            if (!filename) { json(res, 404, { error: 'PDF not found.' }); return; }
            try {
              const bytes = await readFile(`.local-data/songbooks/${filename}`);
              res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': bytes.length, 'Cache-Control': 'public,max-age=31536000,immutable', 'X-Content-Type-Options': 'nosniff' }); res.end(bytes);
            } catch { json(res, 404, { error: 'PDF not found.' }); } return;
          }
          if (url.pathname === '/api/songbook' && req.method === 'GET') { json(res, 200, current); return; }
          if (url.pathname.startsWith('/api/admin')) {
            if (!auth) { json(res, 503, { error: 'Set MUSIC_ADMIN_PASSWORD in the server environment.' }); return; }
            if (url.pathname === '/api/admin/login' && req.method === 'POST') {
              try {
                const token = auth.login((await body(req)).password, req.socket.remoteAddress || 'unknown');
                res.setHeader('Set-Cookie', `music_admin=${token}; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=3600`);
                json(res, 200, { ok: true });
              } catch (error) { json(res, 401, { error: (error as Error).message }); } return;
            }
            if (!auth.authorized(req.headers.cookie)) { json(res, 401, { error: 'Sign in to Settings.' }); return; }
            if (url.pathname === '/api/admin/errors' && req.method === 'GET') { json(res, 200, await errors.read()); return; }
            if (url.pathname === '/api/admin/errors' && req.method === 'DELETE') { await errors.clear(); json(res, 200, { ok: true }); return; }
            const diagnosticAdmin = /^\/api\/admin\/diagnostics\/(\d{6})$/.exec(url.pathname);
            if (diagnosticAdmin && req.method === 'GET') { json(res, 200, await diagnostics.read(diagnosticAdmin[1])); return; }
            if (diagnosticAdmin && req.method === 'DELETE') { await diagnostics.clear(diagnosticAdmin[1]); json(res, 200, { ok: true }); return; }
            if (url.pathname === '/api/admin/default-file' && req.method === 'PUT') { const input = await body(req); if (typeof input.id !== 'string') throw new Error('Choose a default file.'); await library.setDefault(input.id); json(res, 200, { ok: true }); return; }
            if (url.pathname === '/api/admin/images' && req.method === 'POST') { json(res, 201, await uploadScreenshot(req)); return; }
            if (url.pathname === '/api/admin/songs' && req.method === 'POST') { const song = await localSong(await body(req)); json(res, 201, await library.save(song, 'settings-admin')); return; }
            if (url.pathname === '/api/admin/songs' && req.method === 'GET') { await library.cleanup(activeSongIds()); json(res, 200, await library.list()); return; }
            const songTarget = /^\/api\/admin\/songs\/([a-f0-9]{32})$/.exec(url.pathname);
            if (songTarget && req.method === 'DELETE') { await library.delete(songTarget[1]); await library.cleanup(activeSongIds()); json(res, 200, { ok: true }); return; }
            if (url.pathname === '/api/admin/upload' && req.method === 'POST') {
              json(res, 201, await uploadPdf(req)); return;
            }
            if (url.pathname === '/api/admin/logout' && req.method === 'POST') {
              auth.logout(req.headers.cookie); res.setHeader('Set-Cookie', 'music_admin=; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=0'); json(res, 200, { ok: true }); return;
            }
            const grantRoute = /^\/api\/admin\/rooms\/(\d{6})\/control$/.exec(url.pathname);
            if (grantRoute && req.method === 'POST') {
              const input = await body(req); if (typeof input.memberId !== 'string') throw new Error('Missing participant.');
              store.grantControl(grantRoute[1], input.memberId); json(res, 200, { ok: true }); return;
            }
            if (url.pathname === '/api/admin/rooms' && req.method === 'GET') { json(res, 200, store.list()); return; }
            const target = /^\/api\/admin\/rooms(?:\/(\d{6}))?$/.exec(url.pathname);
            if (target && req.method === 'DELETE') {
              const input = Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'] ? await body(req) : {};
              if (input.deleteFiles !== undefined && typeof input.deleteFiles !== 'boolean') throw new Error('Invalid file deletion choice.');
              const rooms = store.list(), code = target[1];
              const selected = code ? (rooms[code] ? { [code]: rooms[code] } : {}) : rooms;
              if (input.deleteFiles === true) await library.deleteMany(roomUploads(await library.list(), selected).map(song => song.id));
              store.delete(code); await library.cleanup(activeSongIds()); json(res, 200, { ok: true }); return;
            }
            if (url.pathname === '/api/admin/songbook' && req.method === 'PUT') {
              const value = validateSongbook(await body(req) as unknown as Songbook);
              await mkdir('.local-data', { recursive: true }); await writeFile('.local-data/songbook.json', JSON.stringify(value)); current = value;
              json(res, 200, current); return;
            }
            json(res, 404, { error: 'Settings operation not found.' }); return;
          }
          if (url.pathname === '/api/local-rooms' && req.method === 'POST') {
            const input = await body(req);
            for (const key of ['masterId', 'pdfUrl', 'pdfVersion', 'pdfTitle']) if (typeof input[key] !== 'string' || !(input[key] as string).length || (input[key] as string).length > 2048) { json(res, 400, { error: 'Invalid room configuration.' }); return; }
            const defaultId = await library.defaultFile();
            const selected = defaultId === 'pdf' ? undefined : await library.get(defaultId);
            if (defaultId !== 'pdf' && !selected) throw new Error('Default file is unavailable.');
            json(res, 201, store.create({ masterId: input.masterId as string, ...current, ...(selected ? { sheet: validateFile(selected) } : {}) })); return;
          }
          const match = /^\/api\/local-rooms\/(\d{6})(\/events)?$/.exec(url.pathname);
          if (!match) { json(res, 404, { error: 'Room not found.' }); return; }
          const code = match[1];
          if (req.method === 'GET' && match[2]) {
            if (!store.read(code)) { json(res, 404, { error: 'Room not found or expired.' }); return; }
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
            res.flushHeaders();
            const unsubscribe = store.subscribe(code, room => { res.write(`data: ${JSON.stringify({ room, serverTime: Date.now() })}\n\n`); if (!room) res.end(); });
            const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15000); heartbeat.unref();
            res.once('close', () => { clearInterval(heartbeat); unsubscribe(); }); return;
          }
          if (req.method === 'GET') { const room = store.read(code); json(res, room ? 200 : 404, { room, serverTime: Date.now() }); return; }
          if (req.method === 'PATCH' && !match[2]) {
            const input = await body(req);
            const result = store.publish(code, req.headers.authorization?.replace(/^Bearer /, '') || '', input as unknown as Position);
            json(res, { ok: 200, missing: 404, forbidden: 403, invalid: 400 }[result], result === 'ok' ? { ok: true } : { error: result === 'forbidden' ? 'Only the owner or an approved controller may control this room.' : result }); return;
          }
          json(res, 405, { error: 'Method not allowed.' });
        })().catch(error => { if (!res.headersSent) json(res, 400, { error: error instanceof Error ? error.message : 'Invalid request.' }); else res.end(); });
      });
    }
  };
}
