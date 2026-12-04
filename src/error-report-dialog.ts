import { copyText } from './clipboard';
import type { RoomErrorReport } from './error-report';
export function showErrorReports(service: { errorReports(): Promise<RoomErrorReport[]>; deleteErrorReports(): Promise<void> }) {
  const dialog = document.createElement('dialog'); dialog.className = 'sheet-dialog'; dialog.setAttribute('aria-label', 'Room error reports');
  dialog.innerHTML = '<button class="dialog-close icon-button" aria-label="Close error reports">×</button><h2>Room error reports</h2><p>Errors upload automatically when the device can authenticate and connect. Reports expire after seven days. 000000 means no room code was available.</p><form><label>Room code (optional)<input name="room" inputmode="numeric" pattern="[0-9]{6}" maxlength="6"></label><button class="primary">Load errors</button></form><button class="danger error-delete">Delete all error reports</button><p class="error-status" role="status"></p><div class="error-reports"></div>';
  document.body.append(dialog); dialog.showModal(); let alive = true, revision = 0;
  const status = dialog.querySelector<HTMLElement>('.error-status')!, list = dialog.querySelector<HTMLElement>('.error-reports')!;
  const close = () => { if (!alive) return; alive = false; revision++; dialog.close(); dialog.remove(); };
  dialog.querySelector<HTMLButtonElement>('.dialog-close')!.onclick = close; dialog.addEventListener('close', close);
  dialog.querySelector<HTMLFormElement>('form')!.onsubmit = async event => {
    event.preventDefault(); const current = ++revision, input = dialog.querySelector<HTMLInputElement>('input')!, code = input.value.trim(); input.blur();
    list.replaceChildren(); status.textContent = 'Loading errors…';
    try {
      const reports = await service.errorReports(); if (!alive || current !== revision) return;
      const filtered = reports.filter(report => !code || report.room === code).sort((a, b) => b.createdAt - a.createdAt);
      for (const report of filtered) {
        const details = document.createElement('details'), title = document.createElement('summary'), text = document.createElement('pre'), copy = document.createElement('button');
        title.textContent = `${report.room} | ${new Date(report.createdAt).toLocaleString()} | ${report.stage}`;
        text.style.whiteSpace = 'pre-wrap'; text.style.overflowWrap = 'anywhere'; text.textContent = report.report;
        copy.className = 'secondary'; copy.textContent = 'Copy error'; copy.onclick = async () => { const copied = await copyText(report.report, dialog, 'Error report'); if (alive) status.textContent = copied ? 'Error copied.' : 'Copy failed. Select the report text.'; };
        details.append(title, text, copy); list.append(details);
      }
      status.textContent = `${filtered.length} error report(s). Load again to refresh.`;
    } catch { if (alive && current === revision) status.textContent = 'Could not load error reports.'; }
  };
  const remove = dialog.querySelector<HTMLButtonElement>('.error-delete')!;
  remove.onclick = async () => {
    if (!confirm('Delete all stored room error reports?')) return;
    const current = ++revision; remove.disabled = true;
    try { await service.deleteErrorReports(); if (alive && current === revision) { list.replaceChildren(); status.textContent = 'Error reports deleted.'; } }
    catch { if (alive && current === revision) status.textContent = 'Could not delete error reports.'; }
    finally { if (alive) remove.disabled = false; }
  };
  return close;
}
