import { WS_PATH } from '@braskit/contracts'
export const DEFAULT_SERVER_URL = 'ws://127.0.0.1:47821/ws'
export function resolveServerUrl(input: {
  search: string
  envUrl?: string | undefined
}): { ok: true; url: string } | { ok: false; error: string } {
  const url = new URLSearchParams(input.search).get('server') || input.envUrl || DEFAULT_SERVER_URL
  const parsed = URL.parse(url)
  if (
    parsed?.protocol === 'ws:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) &&
    parsed.pathname === WS_PATH &&
    !parsed.username &&
    !parsed.password &&
    !parsed.href.includes('#')
  )
    return { ok: true, url: parsed.href }
  return { ok: false, error: 'Refusing non-loopback server URL: ' + url }
}
