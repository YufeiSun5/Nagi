export function extensionNewTabPath(manifest: unknown): string | undefined {
  const overrides = (manifest as { chrome_url_overrides?: { newtab?: unknown } } | undefined)?.chrome_url_overrides
  const raw = overrides?.newtab
  if (typeof raw !== 'string') return
  const path = raw.trim().replace(/^\//, '')
  if (!path || !path.split('/').every(segment => /^[\w.-]+$/.test(segment) && segment !== '.' && segment !== '..')) return
  return path
}
