// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { showErrorReports } from './error-report-dialog';
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });
const flush = async () => { for (let n = 0; n < 15; n++) await Promise.resolve(); };
it('filters/sorts safely rendered errors and ignores results after closing', async () => {
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) { this.open = true; });
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement) { this.open = false; });
  const report = { id: 'a'.repeat(32), room: '496123', stage: 'subscription', createdAt: Date.now(), expiresAt: Date.now() + 1000, report: '<script>bad()</script>' };
  const service = { errorReports: vi.fn().mockResolvedValue([report, { ...report, room: '123456' }]), deleteErrorReports: vi.fn().mockResolvedValue(undefined) };
  const close = showErrorReports(service); const form = document.querySelector('form')!;
  document.querySelector('input')!.value = '496123'; form.dispatchEvent(new Event('submit', { cancelable: true })); await flush();
  expect(document.querySelector('.error-status')!.textContent).toContain('1 error'); expect(document.querySelector('script')).toBeNull();
  expect(document.querySelector('pre')!.textContent).toBe(report.report);
  let finish!: (value: any) => void; service.errorReports.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  form.dispatchEvent(new Event('submit', { cancelable: true })); close(); finish([report]); await flush(); expect(document.querySelector('dialog')).toBeNull();
});
