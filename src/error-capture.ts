import { captureErrorDetails } from './error-details';
/** App-lifetime capture records runtime failures without taking over the UI or suppressing browser errors. */
export function startErrorCapture() {
  const capture = (error: unknown, stage: string) => {
    try {
      const room = /(?:^\?|&)room=(\d{6})(?:&|$)/.exec(location.search)?.[1];
      captureErrorDetails(error, { room, stage, startup: window.musicRoomStartupDiagnostics });
    } catch { /* Logging must never throw into the browser's global error handler. */ }
  };
  const error = (event: ErrorEvent) => { if (event.error || event.message) capture(event.error || event.message, 'unhandled runtime error'); };
  const rejection = (event: PromiseRejectionEvent) => capture(event.reason, 'unhandled promise rejection');
  window.addEventListener('error', error); window.addEventListener('unhandledrejection', rejection);
  return () => { window.removeEventListener('error', error); window.removeEventListener('unhandledrejection', rejection); };
}
