import { ERROR_RETENTION, validateRoomError, type RoomErrorReport } from './error-report';
type Entry = { slot: number; value: RoomErrorReport };
const KEY = 'music-room-error-queue-v1';
/** No SDK/storage dependency is allowed to break the startup fallback. */
export class ErrorReportQueue {
  private entries: Entry[] = [];
  private next = 0;
  private busy = false;
  private lastAttempt = -Infinity;
  private sender?: (slot: number, value: RoomErrorReport, signal: AbortSignal) => Promise<void>;
  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
      this.next = Number.isInteger(saved.next) && saved.next >= 0 && saved.next < 20 ? saved.next : 0;
      this.entries = (Array.isArray(saved.entries) ? saved.entries.slice(-20) : []).flatMap((entry: Entry) => {
        try { const value = validateRoomError(entry.value); return Number.isInteger(entry.slot) && entry.slot >= 0 && entry.slot < 20 && value.expiresAt > Date.now() ? [{ slot: entry.slot, value }] : []; } catch { return []; }
      });
    } catch { /* Storage may be blocked or full; memory queue still works. */ }
  }
  private persist() { try { localStorage.setItem(KEY, JSON.stringify({ next: this.next, entries: this.entries })); } catch {} }
  capture(report: string, room?: string, stage = 'room error') {
    try {
      this.entries = this.entries.filter(entry => entry.value.expiresAt > Date.now());
      if (this.entries.some(entry => entry.value.room === (room || '000000') && entry.value.stage === stage.slice(0, 120) && entry.value.report === report)) return;
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
      const createdAt = Date.now(), value = validateRoomError({ id, room: /^\d{6}$/.test(room || '') ? room! : '000000', stage: stage.slice(0, 120) || 'room error', createdAt, expiresAt: createdAt + ERROR_RETENTION, report: report.slice(0, 12000) });
      this.entries.push({ slot: this.next, value }); this.next = (this.next + 1) % 20;
      this.entries = this.entries.slice(-20); this.persist(); void this.flush();
    } catch { /* Reporting is best effort, including when crypto/storage is unavailable. */ }
  }
  async flush() {
    if (this.busy || !this.sender || !navigator.onLine || Date.now() - this.lastAttempt < 5000) return;
    this.busy = true;
    try {
      this.entries = this.entries.filter(entry => entry.value.expiresAt > Date.now()); this.persist();
      // One bounded attempt per tick; upload failures never create more reports.
      const entry = this.entries[0]; if (!entry) return;
      this.lastAttempt = Date.now();
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([this.sender(entry.slot, entry.value, controller.signal), new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('Report upload timeout.')); }, 15000); })]);
        this.entries = this.entries.filter(value => value.value.id !== entry.value.id); this.persist();
      } finally { clearTimeout(timer); }
    } catch { /* Retain until a later tick, online event or next app launch. */ }
    finally { this.busy = false; }
  }
  start(sender: NonNullable<ErrorReportQueue['sender']>) {
    this.sender = sender;
    const flush = () => { void this.flush(); };
    const visible = () => { if (document.visibilityState === 'visible') flush(); };
    const timer = setInterval(flush, 30000);
    window.addEventListener('online', flush); document.addEventListener('visibilitychange', visible); flush();
    return () => { clearInterval(timer); window.removeEventListener('online', flush); document.removeEventListener('visibilitychange', visible); this.sender = undefined; };
  }
}
export const roomErrorQueue = new ErrorReportQueue();
