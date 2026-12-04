// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ send: undefined as any, user: undefined as any, ready: vi.fn(), getAuth: vi.fn(), fetch: vi.fn(), start: vi.fn() }));
vi.mock('./error-reporting', () => ({ roomErrorQueue: { start: (send: any) => { h.send = send; return h.start; } } }));
vi.mock('firebase/app', () => ({ getApps: () => [{ name: 'settings' }, { name: '[DEFAULT]' }], initializeApp: vi.fn() }));
vi.mock('firebase/auth', () => ({ getAuth: h.getAuth, signInAnonymously: vi.fn(() => { throw new Error('Must reuse restored musician.'); }) }));
beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks();
  for (const key of ['VITE_FIREBASE_API_KEY','VITE_FIREBASE_DATABASE_URL','VITE_FIREBASE_PROJECT_ID','VITE_FIREBASE_AUTH_DOMAIN']) vi.stubEnv(key, key === 'VITE_FIREBASE_DATABASE_URL' ? 'https://database.example' : 'test');
  vi.stubEnv('VITE_USE_FIREBASE_EMULATORS', 'false'); h.ready.mockResolvedValue(undefined);
  h.user = { uid: 'musician', getIdToken: vi.fn().mockResolvedValue('test-credential') };
  h.getAuth.mockImplementation(() => ({ authStateReady: h.ready, get currentUser() { return h.user; } }));
  h.fetch.mockResolvedValue({ ok: true }); vi.stubGlobal('fetch', h.fetch);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const report = { room: '496123', report: 'redacted failure' };
it('writes independent of room access using only the default musician identity and an abortable request', async () => {
  (await import('./error-reporting-transport')).startErrorReporting(); const signal = new AbortController().signal;
  await h.send(3, report, signal);
  expect(h.getAuth).toHaveBeenCalledExactlyOnceWith({ name: '[DEFAULT]' });
  expect(h.fetch.mock.calls[0][0]).toBe('https://database.example/roomErrors/musician/3.json?auth=test-credential');
  expect(h.fetch.mock.calls[0][1]).toMatchObject({ method: 'PUT', signal });
  expect(JSON.parse(h.fetch.mock.calls[0][1].body)).toEqual({ ...report, receivedAt: { '.sv': 'timestamp' } });
});
it('does not send after cancellation or identity replacement and propagates failures only to the queue', async () => {
  (await import('./error-reporting-transport')).startErrorReporting();
  const controller = new AbortController(); controller.abort(); await expect(h.send(0, report, controller.signal)).rejects.toThrow();
  expect(h.fetch).not.toHaveBeenCalled();
  h.user.getIdToken.mockImplementation(async () => { h.user = { uid: 'changed' }; return 'test'; });
  await expect(h.send(0, report, new AbortController().signal)).rejects.toThrow('Session changed'); expect(h.fetch).not.toHaveBeenCalled();
});
it('uses a separate local reporting cookie session without requiring room or Settings authentication', async () => {
  for (const key of ['VITE_FIREBASE_API_KEY','VITE_FIREBASE_DATABASE_URL','VITE_FIREBASE_PROJECT_ID','VITE_FIREBASE_AUTH_DOMAIN']) vi.stubEnv(key, '');
  vi.stubEnv('DEV', true); (await import('./error-reporting-transport')).startErrorReporting();
  await h.send(0, report, new AbortController().signal); await h.send(1, report, new AbortController().signal);
  expect(h.fetch.mock.calls.map(call => call[0])).toEqual(['/api/local-rooms/error-session', '/api/local-rooms/errors/0', '/api/local-rooms/errors/1']);
  expect(h.getAuth).not.toHaveBeenCalled();
});
