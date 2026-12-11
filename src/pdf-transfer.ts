import { MAX_PDF_BYTES } from './songbook';

export class PdfTransfer {
  status?: number;
  firstByteMs?: number;
  bytes = 0;
  preparing = false;
  private started = Date.now();
  constructor(readonly attempt: number, private fresh = attempt > 1) {}
  describe() {
    return `Attempt ${this.attempt}: HTTP ${this.status ?? 'no response'}, first byte ${this.firstByteMs === undefined ? 'unseen' : this.firstByteMs + ' ms'}, ${this.bytes} bytes received, PDF preparation ${this.preparing ? 'started' : 'not started'}`;
  }
  async download(url: string, signal: AbortSignal, progress: (loaded: number, total?: number) => void) {
    const response = await fetch(url, { signal, cache: this.fresh ? 'reload' : 'default' });
    this.status = response.status;
    if (!response.ok) throw Object.assign(new Error(`PDF download returned HTTP ${response.status}.`), { status: response.status });
    const total = Number(response.headers.get('content-length')) || undefined;
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    // Most room files advertise their size. Fill one buffer on memory-limited phones.
    let buffer = total && Number.isSafeInteger(total) && total > 0 && total <= MAX_PDF_BYTES ? new Uint8Array(total) : undefined;
    const record = (chunk: Uint8Array<ArrayBuffer>) => {
      if (!chunk.length) return;
      this.firstByteMs ??= Date.now() - this.started;
      if (buffer && this.bytes + chunk.length > buffer.length) {
        chunks.push(buffer.subarray(0, this.bytes));
        buffer = undefined;
      }
      if (buffer) buffer.set(chunk, this.bytes);
      else chunks.push(chunk);
      this.bytes += chunk.length;
      progress(this.bytes, total);
    };
    if (response.body) {
      const reader = response.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          record(value);
        }
      } finally { reader.releaseLock(); }
    } else {
      record(new Uint8Array(await response.arrayBuffer()));
    }
    if (buffer) return buffer.subarray(0, this.bytes);
    if (chunks.length === 1) return chunks[0];
    const data = new Uint8Array(this.bytes);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
    return data;
  }
}
