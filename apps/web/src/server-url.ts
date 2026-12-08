import { WS_PATH, type BraskitBridge } from '@braskit/contracts'
export const DEFAULT_SERVER_URL = 'ws://127.0.0.1:47821/ws'
type ServerUrl = { ok: true; url: string } | { ok: false; error: string }
export function resolveServerUrl(input: {
  search: string
  envUrl?: string | undefined
}): ServerUrl {
  return checkServerUrl(
    new URLSearchParams(input.search).get('server') || input.envUrl || DEFAULT_SERVER_URL,
  )
}
function checkServerUrl(url: string): ServerUrl {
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
export async function resolveEndpoint(input: {
  search: string
  hash: string
  envUrl?: string | undefined
  storage: Pick<Storage, 'getItem' | 'setItem'>
  bridge?: Pick<BraskitBridge, 'connection'> | undefined
}): Promise<({ ok: true } & ServerEndpoint) | { ok: false; error: string }> {
  // In the desktop app the page URL has no say, and the token is not kept in the page.
  if (input.bridge) return bridgeEndpoint(input.bridge)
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
async function bridgeEndpoint(
  bridge: Pick<BraskitBridge, 'connection'>,
): Promise<({ ok: true } & ServerEndpoint) | { ok: false; error: string }> {
  try {
    const { wsUrl, token } = await bridge.connection()
    const server = checkServerUrl(wsUrl)
    return server.ok ? { ok: true, url: server.url, token } : server
  } catch {
    return { ok: false, error: 'The desktop app could not provide a Braskit server' }
  }
}
