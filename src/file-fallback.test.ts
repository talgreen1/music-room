import { expect, it } from 'vitest';
import { hostingFallbackUrl } from './file-fallback';

it('only maps immutable files on the configured primary host', () => {
  const primary = 'https://example.workers.dev';
  const path = '/files/user/' + 'a'.repeat(32) + '/123-document.pdf';
  const site = 'music-files-fallback';
  expect(hostingFallbackUrl(primary + path, primary, site)).toBe('https://' + site + '.web.app' + path);
  expect(hostingFallbackUrl(primary + path.replace('document.pdf', '0.jpg'), primary, site)).toContain('/123-0.jpg');
  for (const url of ['/songbooks/book.pdf', primary + '.other.test' + path, primary + path + '?token=123']) {
    expect(hostingFallbackUrl(url, primary, site)).toBeUndefined();
  }
  expect(hostingFallbackUrl(primary + path, primary, '')).toBeUndefined();
});
