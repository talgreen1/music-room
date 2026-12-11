import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { validateRoomError, type RoomErrorReport } from '../src/error-report';
export type StoredRoomError = RoomErrorReport & { receivedAt: number };
export class ErrorStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private directory = '.local-data/errors', private now = Date.now) {}
  private mutate<T>(action: (reports: Record<string, Record<string, StoredRoomError>>) => T) {
    const next = this.queue.then(async () => {
      const file = join(this.directory, 'reports.json');
      let records: Record<string, Record<string, StoredRoomError>>;
      try { records = JSON.parse(await readFile(file, 'utf8')); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; records = {}; }
      for (const [uid, slots] of Object.entries(records)) {
        for (const [slot, report] of Object.entries(slots)) if (report.expiresAt <= this.now()) delete slots[slot];
        if (!Object.keys(slots).length) delete records[uid];
      }
      const result = action(records);
      await mkdir(this.directory, { recursive: true }); await writeFile(`${file}.tmp`, JSON.stringify(records)); await rename(`${file}.tmp`, file);
      return result;
    });
    this.queue = next.catch(() => {}); return next;
  }
  async save(uid: string, slot: string, input: RoomErrorReport) {
    if (!/^[a-f0-9]{32}$/.test(uid) || !/^(?:[0-9]|1[0-9])$/.test(slot)) throw new Error('Invalid report slot.');
    const value = validateRoomError(input);
    return this.mutate(records => {
      if (value.expiresAt <= this.now() || value.createdAt > this.now() + 60000) throw new Error('Report expired or clock invalid.');
      const old = records[uid]?.[slot];
      if (old && old.id !== value.id && old.receivedAt > this.now() - 60000) throw new Error('Report slot rate limit.');
      if (old?.id === value.id && ['room','stage','createdAt','expiresAt','report'].some(key => old[key as keyof RoomErrorReport] !== value[key as keyof RoomErrorReport])) throw new Error('Report identity is immutable.');
      records[uid] ||= {}; records[uid][slot] = { ...value, receivedAt: this.now() };
    });
  }
  read() { return this.mutate(records => structuredClone(records)); }
  clear() { return this.mutate(records => { for (const uid of Object.keys(records)) delete records[uid]; }); }
}
