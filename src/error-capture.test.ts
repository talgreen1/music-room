// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
const capture = vi.hoisted(() => vi.fn());
vi.mock('./error-details', () => ({ captureErrorDetails: capture }));
import { startErrorCapture } from './error-capture';
it('captures runtime errors with current room context, redaction delegated centrally, without breaking the app or retaining listeners', () => {
  history.replaceState({}, '', '/?room=496123'); const stop = startErrorCapture();
  const error = new Error('runtime failure'), event = new ErrorEvent('error', { error, cancelable: true });
  window.dispatchEvent(event); expect(event.defaultPrevented).toBe(false);
  expect(capture).toHaveBeenLastCalledWith(error, expect.objectContaining({ room: '496123', stage: 'unhandled runtime error' }));
  capture.mockImplementationOnce(() => { throw new Error('logging failed'); }); expect(() => window.dispatchEvent(event)).not.toThrow();
  stop(); const count = capture.mock.calls.length; window.dispatchEvent(event); expect(capture).toHaveBeenCalledTimes(count);
});
