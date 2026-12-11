// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import type { Room } from './model';
const h = vi.hoisted(() => ({ receive: undefined as any, status: undefined as any, recovery: undefined as any, viewer: undefined as any,
  controlling: true, load: vi.fn(), publish: vi.fn().mockResolvedValue(undefined), copy: vi.fn().mockResolvedValue(true) }));
vi.mock('./rooms', () => ({ cloudConfigured: true, localServerConfigured: false, songbook: { pdfTitle: 'Book', pdfVersion: '1' }, RoomService: class { retryAsFollower() {}
  async init() {} leave() {} roomCode() { return '123456'; }
  watch(_code: string, receive: any, status: any, _error: any, recovery: any) { Object.assign(h, { receive, status, recovery }); status('Connected'); }
  isMaster() { return false; } canControl() { return h.controlling; } participantId() { return 'controller'; } shouldFollow() { return true; }
  publish = h.publish;
} }));
vi.mock('./clipboard', () => ({ copyText: h.copy, copyRoomUrl: vi.fn() }));
vi.mock('./viewer', () => ({ SongbookViewer: class {
  constructor() { h.viewer = this; }
  count = 145; load = h.load; follow() {} cancelFollow() {} cancelGesture() {} cancelLoad() {} destroy() {}
  position() { return { page: 1, offset: 0, zoom: 1 }; }
} }));
const flush = async () => { for (let n = 0; n < 40; n++) await Promise.resolve(); };
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); document.body.replaceChildren(); });
it('retains a loaded or loading document, suspends controls, restores publishing and bounds stalled post-entry recovery', async () => {
  vi.useFakeTimers(); h.load.mockResolvedValue(undefined);
  document.body.innerHTML = '<div id="app"></div>'; history.replaceState({}, '', '/?room=123456');
  await import('./main'); await flush();
  const room: Room = { masterId: 'master', createdAt: Date.now(), expiresAt: Date.now() + 86400000, pdfUrl: '/book.pdf', pdfTitle: 'Book', pdfVersion: '1', position: { page: 1, offset: 0, zoom: 1, sequence: 1 } };
  h.receive(room); await flush(); expect(document.querySelector('#role')!.textContent).toBe('Controller');
  h.controlling = false; h.recovery('authentication refresh', { afterSnapshot: true, elapsedMs: 4000 }); h.status('Connected');
  expect(document.querySelector<HTMLElement>('.pdf-frame')!.hidden).toBe(false);
  expect(document.querySelector('#connection')!.textContent).toContain('Reconnecting');
  expect(document.querySelector('.room-loading')!.textContent).toContain('Refreshing room access');
  expect(document.querySelector('#pdf')!.classList.contains('locked')).toBe(true);
  expect(document.querySelector<HTMLInputElement>('.sync-control input')!.disabled).toBe(true);
  h.viewer.onPosition({ page: 2, offset: 0, zoom: 1 }, false); await vi.advanceTimersByTimeAsync(100);
  expect(h.publish).not.toHaveBeenCalled();
  h.recovery('room subscription retry', { afterSnapshot: true, elapsedMs: 4250 });
  h.controlling = true; h.receive(room); await flush();
  expect(document.querySelector<HTMLElement>('.room-loading')!.hidden).toBe(true);
  expect(document.querySelector('#pdf')!.classList.contains('locked')).toBe(false);
  expect(h.load).toHaveBeenCalledOnce();
  h.viewer.onPosition({ page: 2, offset: 0, zoom: 1 }, false); await vi.advanceTimersByTimeAsync(100);
  expect(h.publish).toHaveBeenCalledOnce();
  expect(window.musicRoomStartupDiagnostics!.some(entry => entry.stage.includes('room subscription restored'))).toBe(true);
  // Also reproduce denial during document loading, then completion before the subscription recovers.
  let finish!: () => void; h.load.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  h.receive({ ...room, sheet: { id: 'a'.repeat(32), title: 'Other', pdfUrl: '/other.pdf' }, position: { ...room.position, sequence: 2 } }); await flush();
  h.controlling = false; h.recovery('authentication refresh', { afterSnapshot: true, elapsedMs: 5000 });
  h.recovery('room subscription retry', { afterSnapshot: true, elapsedMs: 5250 }); finish(); await flush();
  expect(document.querySelector<HTMLElement>('.pdf-frame')!.hidden).toBe(false);
  expect(document.querySelector('#pdf')!.classList.contains('locked')).toBe(true);
  expect(document.querySelector('.room-loading')!.textContent).toContain('Retrying room connection');
  await vi.advanceTimersByTimeAsync(30000);
  expect(document.querySelector('.room-recovery')!.textContent).toContain('room/connection-timeout');
  (document.querySelector('.copy-error') as HTMLButtonElement).click(); await flush();
  expect(h.copy.mock.lastCall![0]).toContain('room subscription recovery failed');
  expect(h.copy.mock.lastCall![0]).toContain('after room data');
  const obsolete = h.recovery; history.replaceState({}, '', '/'); window.dispatchEvent(new PopStateEvent('popstate')); await flush();
  obsolete('authentication refresh', { afterSnapshot: true, elapsedMs: 60000 });
  expect(document.querySelector('.room-loading')).toBeNull();
});
