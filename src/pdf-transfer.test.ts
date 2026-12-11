import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { PdfTransfer } from './pdf-transfer';

it('records stalled body bytes and HTTP status, then downloads a fresh complete response', async () => {
  let requests = 0;
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Length': 5 });
    res.write('%P');
    if (++requests > 1) res.end('DF-');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/file`;
    const stalled = new PdfTransfer(1), controller = new AbortController();
    await expect(stalled.download(url, controller.signal, () => controller.abort())).rejects.toThrow();
    expect(stalled.status).toBe(200);
    expect(stalled.bytes).toBe(2);
    expect(stalled.firstByteMs).toBeGreaterThanOrEqual(0);
    expect(stalled.preparing).toBe(false);
    const retry = new PdfTransfer(2), progress = vi.fn();
    const data = await retry.download(url, new AbortController().signal, progress);
    expect(new TextDecoder().decode(data)).toBe('%PDF-');
    expect(progress).toHaveBeenLastCalledWith(5, 5);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
