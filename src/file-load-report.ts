import { roomErrorQueue } from './error-reporting';

export function createFileLoadReporter(room: string) {
  const seen = new Set<string>();
  return (kind: 'PDF' | 'Image', url: string) => {
    let host: string;
    try { host = new URL(url, location.href).hostname; } catch { return; }
    const key = kind + ':' + url;
    if (seen.has(key) || seen.size >= 10) return;
    seen.add(key);
    const report = ['Music Room info', `Time: ${new Date().toISOString()}`, `Room: ${room}`,
      `File type: ${kind}`, `Loaded from host: ${host}`].join('\n');
    console.info(report);
    roomErrorQueue.capture(report, room, 'File load info');
  };
}
