// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock('./error-reporting', () => ({ roomErrorQueue: { capture: h.capture } }));
import { createFileLoadReporter } from './file-load-report';
afterEach(() => { h.capture.mockClear(); vi.restoreAllMocks(); });
it('records successful file hosts without leaking paths or flooding repeated tiles', () => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  const record = createFileLoadReporter('123456');
  record('PDF', 'https://fallback.example/files/private.pdf?token=secret');
  record('PDF', 'https://fallback.example/files/private.pdf?token=secret');
  record('Image', 'https://worker.example/files/tile.jpg');
  expect(h.capture).toHaveBeenCalledTimes(2);
  const [message, room, stage] = h.capture.mock.calls[0];
  expect(message).toContain('Loaded from host: fallback.example');
  expect(message).not.toContain('private.pdf');
  expect(message).not.toContain('secret');
  expect(room).toBe('123456');
  expect(stage).toBe('File load info');
  expect(h.capture.mock.calls[1][0]).toContain('File type: Image');
  for (let n = 0; n < 20; n++) record('Image', 'https://worker.example/' + n);
  expect(h.capture).toHaveBeenCalledTimes(10);
});
