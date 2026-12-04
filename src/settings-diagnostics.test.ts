import { afterEach, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ reports: {} as any, remove: vi.fn(), database: vi.fn(), transaction: vi.fn().mockResolvedValue({ committed: true }) }));
vi.mock('./rooms', () => ({ cloudConfigured: true, localServerConfigured: false }));
vi.mock('firebase/app', () => ({ getApps: () => [{ name: 'settings' }], initializeApp: vi.fn() }));
vi.mock('firebase/auth', () => ({ getAuth: () => ({}) }));
vi.mock('firebase/database', () => ({ getDatabase: h.database, ref: (_db: unknown, path: string) => path, get: async () => ({ val: () => structuredClone(h.reports) }), remove: h.remove, runTransaction: h.transaction }));
import { SettingsService } from './admin';
afterEach(() => vi.clearAllMocks());
it('reads reports with the separate Settings app, prunes expired sessions and safely normalizes sparse Firebase event arrays', async () => {
  const now = Date.now(), report = { roomCreatedAt: now, createdAt: now, updatedAt: now, expiresAt: now + 86400000, batch: 1, platform: 'ios', browser: 'safari', events: { 0: { event: 'pinch-start', at: now }, 49: { event: 'pinch-final', at: now } } };
  h.reports = { device: { live: report, expired: { ...report, expiresAt: now - 1 } } };
  const service = new SettingsService(), records = await service.diagnosticReports('123456');
  expect(h.database).toHaveBeenCalledWith({ name: 'settings' });
  expect(h.remove).toHaveBeenCalledWith('syncDiagnostics/123456/device/expired');
  expect(records.device.live.events).toHaveLength(2); expect(records.device.expired).toBeUndefined();
  await service.deleteDiagnosticReports('123456'); expect(h.remove).toHaveBeenLastCalledWith('syncDiagnostics/123456');
  await expect(service.diagnosticReports('../bad')).rejects.toThrow('six-digit');
});
it('reads/prunes error reports with Settings authority, including sparse numeric report slots', async () => {
  const now = Date.now(), report = { id: 'a'.repeat(32), room: '496123', stage: 'room subscription', createdAt: now, expiresAt: now + 604800000, receivedAt: now, report: 'redacted failure' };
  const slots: any[] = []; slots[0] = report; slots[19] = { ...report, expiresAt: now - 1 };
  h.reports = { musician: slots };
  const service = new SettingsService(); expect(await service.errorReports()).toHaveLength(1);
  expect(h.transaction).toHaveBeenCalledWith('roomErrors/musician/19', expect.any(Function), { applyLocally: false });
  const prune = h.transaction.mock.calls[0][1]; expect(prune({ expiresAt: now - 1 })).toBeNull(); expect(prune(report)).toBeUndefined();
  expect(h.database).toHaveBeenCalledWith({ name: 'settings' });
  await service.deleteErrorReports(); expect(h.remove).toHaveBeenLastCalledWith('roomErrors');
});
