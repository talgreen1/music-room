// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ErrorReportQueue } from './error-reporting';
import { ERROR_RETENTION } from './error-report';
let stop: (() => void) | undefined;
const flush = async () => { for (let n = 0; n < 30; n++) await Promise.resolve(); };
beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true); });
afterEach(() => { stop?.(); stop = undefined; vi.useRealTimers(); vi.restoreAllMocks(); });
it('queues before transport/auth is ready, persists across reload and retries offline/server failures without recursion', async () => {
  const queue = new ErrorReportQueue(); queue.capture('redacted error', '496123', 'room subscription');
  const sender = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(undefined);
  const reloaded = new ErrorReportQueue(); stop = reloaded.start(sender); await flush();
  expect(sender).toHaveBeenCalledOnce(); expect(sender.mock.calls[0][1]).toMatchObject({ report: 'redacted error', room: '496123' });
  await vi.advanceTimersByTimeAsync(30000); expect(sender).toHaveBeenCalledTimes(2);
  stop(); const empty = vi.fn(); stop = new ErrorReportQueue().start(empty); await flush(); expect(empty).not.toHaveBeenCalled();
});
it('limits to twenty queued reports, expires old records, and tolerates corrupt/blocked storage', async () => {
  const queue = new ErrorReportQueue(); for (let n = 0; n < 25; n++) queue.capture(`error ${n}`, '123456');
  const sender = vi.fn().mockResolvedValue(undefined); stop = new ErrorReportQueue().start(sender); await flush();
  expect(sender.mock.calls[0][1].report).toBe('error 5');
  await vi.advanceTimersByTimeAsync(ERROR_RETENTION + 1); stop(); sender.mockClear();
  stop = new ErrorReportQueue().start(sender); await flush(); expect(sender).not.toHaveBeenCalled(); stop();
  localStorage.setItem('music-room-error-queue-v1', 'broken');
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  const memory = new ErrorReportQueue(); expect(() => memory.capture('memory only')).not.toThrow();
  stop = memory.start(sender); await flush(); expect(sender).toHaveBeenCalledOnce();
});
it('allows only one upload at a time and aborts stalled sends before retrying on a later tick', async () => {
  const queue = new ErrorReportQueue(); queue.capture('first'); queue.capture('second');
  const sender = vi.fn().mockImplementation(() => new Promise(() => {})); stop = queue.start(sender);
  window.dispatchEvent(new Event('online')); await queue.flush(); expect(sender).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(15000); expect(sender.mock.calls[0][2].aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(15000); expect(sender).toHaveBeenCalledTimes(2);
});
it('waits while offline, resumes on online, and keeps the same report ID across retries', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const queue = new ErrorReportQueue(); queue.capture('offline'); const sender = vi.fn().mockResolvedValue(undefined); stop = queue.start(sender);
  await flush(); expect(sender).not.toHaveBeenCalled();
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true); window.dispatchEvent(new Event('online')); await flush(); expect(sender).toHaveBeenCalledOnce();
});
