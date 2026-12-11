export function hostingFallbackUrl(
  value: string,
  primary = import.meta.env.VITE_GITHUB_STORAGE_URL,
  mirror = import.meta.env.VITE_FILE_FALLBACK_SITE
): string | undefined {
  if (!primary || !mirror || !/^[a-z][a-z0-9-]{0,28}[a-z0-9]$/.test(mirror)) return;
  const origin = primary.replace(/\/$/, '');
  if (!value.startsWith(origin + '/')) return;
  const path = value.slice(origin.length);
  if (!/^\/files\/[A-Za-z0-9_-]{1,128}\/[a-f0-9]{32}\/[0-9]+-(document\.pdf|[0-9]\.jpg|[1-3][0-9]\.jpg)$/.test(path)) return;
  return `https://${mirror}.web.app${path}`;
}
