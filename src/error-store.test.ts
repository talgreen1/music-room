import { expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve } from 'node:path';
import { ErrorStore } from '../server/error-store';
import { ERROR_RETENTION } from './error-report';
it('persists bounded slots, supports identical retries, rejects malformed/rapid overwrites, prunes and deletes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'music-room-errors-')); let now = Date.now();
  const store = new ErrorStore(directory, () => now), uid = 'a'.repeat(32);
  const value = { id: 'b'.repeat(32), room: '496123', stage: 'room subscription', createdAt: now, expiresAt: now + ERROR_RETENTION, report: 'redacted error' };
  try {
    await store.save(uid, '0', value); await store.save(uid, '0', value);
    expect((await new ErrorStore(directory, () => now).read())[uid]['0'].report).toBe(value.report);
    await expect(store.save(uid, '20', value)).rejects.toThrow();
    await expect(store.save(uid, '1', { ...value, password: 'reject' } as any)).rejects.toThrow();
    await expect(store.save(uid, '0', { ...value, id: 'c'.repeat(32) })).rejects.toThrow('rate');
    await expect(store.save(uid, '0', { ...value, report: 'modified' })).rejects.toThrow('immutable');
    now += 60001; await store.save(uid, '0', { ...value, id: 'c'.repeat(32) });
    now += ERROR_RETENTION; expect(await store.read()).toEqual({});
    now = value.createdAt; await store.save(uid, '0', value); await store.clear(); expect(await store.read()).toEqual({});
  } finally {
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('music-room-errors-')) throw new Error('Unexpected cleanup path.');
    await rm(directory, { recursive: true, force: true });
  }
});
