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

const TOKEN_KEY = 'braskit.token'
export type ServerEndpoint = { url: string; token: string }
export function resolveEndpoint(input: {
  search: string
  hash: string
  envUrl?: string | undefined
  storage: Pick<Storage, 'getItem' | 'setItem'>
}): ({ ok: true } & ServerEndpoint) | { ok: false; error: string } {
  // The address is checked first: a token is only ever read or kept for a loopback server.
  const server = resolveServerUrl(input)
  if (!server.ok) return server
  const given = new URLSearchParams(input.hash.slice(1)).get('token')
  if (given) input.storage.setItem(TOKEN_KEY, given)
  const token = given || input.storage.getItem(TOKEN_KEY)
  if (!token)
    return {
      ok: false,
      error:
        'Missing access token: open Braskit from the desktop app or the link printed by the server',
    }
  return { ok: true, url: server.url, token }
}
