import { WS_PATH, type BraskitBridge, type Endpoint } from '@braskit/contracts'

const TOKEN_KEY = 'braskit.token'
const DEFAULT_SERVER_URL = 'ws://127.0.0.1:47821/ws'

export type EndpointEnv = {
  /** Present only in the desktop app, where the preload script defines it. */
  bridge?: BraskitBridge | undefined
  location: { search: string; hash: string }
  sessionStorage?: Pick<Storage, 'getItem' | 'setItem'> | undefined
  /** Removes the fragment from the address bar and the history. */
  replaceHash?: (() => void) | undefined
  envUrl?: string | undefined
}

/** Only a server on this machine gets a token, whoever suggested it. */
function checkServerUrl(url: string): string {
  const parsed = URL.parse(url)
  if (
    parsed?.protocol === 'ws:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) &&
    parsed.pathname === WS_PATH &&
    !parsed.username &&
    !parsed.password &&
    !parsed.href.includes('#')
  )
    return parsed.href
  throw new Error('Refusing non-loopback server URL: ' + url)
}

/**
 * Finds where the server is. The desktop bridge decides in the desktop app, and `refresh` makes
 * it look again, so a server that restarted is found. A browser takes the address from the query
 * and the token from the fragment, then from the session storage.
 */
export function createEndpointResolver(
  env: EndpointEnv,
): (request: { attempt: number; refresh: boolean }) => Promise<Endpoint> {
  let memoryToken: string | undefined
  return async ({ refresh }) => {
    const { bridge } = env
    // In the desktop app the page URL has no say, and the token is not kept in the page.
    if (bridge) {
      let endpoint: Endpoint
      try {
        endpoint = await bridge.connection({ refresh })
      } catch {
        throw new Error('The desktop app could not provide a Braskit server')
      }
      return { wsUrl: checkServerUrl(endpoint.wsUrl), token: endpoint.token }
    }
    const given = new URLSearchParams(env.location.hash.slice(1)).get('token')
    // The token must not stay in the address bar or the history.
    if (given !== null) env.replaceHash?.()
    // The address is checked first: a token is only ever read or kept for a loopback server.
    const wsUrl = checkServerUrl(
      new URLSearchParams(env.location.search).get('server') || env.envUrl || DEFAULT_SERVER_URL,
    )
    if (given) {
      memoryToken = given
      try {
        env.sessionStorage?.setItem(TOKEN_KEY, given)
      } catch {
        // A full or forbidden storage must not cost the token: the copy in memory serves.
      }
    }
    let stored: string | null | undefined
    try {
      stored = env.sessionStorage?.getItem(TOKEN_KEY)
    } catch {
      stored = undefined
    }
    const token = given || stored || memoryToken
    if (!token)
      throw new Error(
        'Missing access token: open Braskit from the desktop app or the link printed by the server',
      )
    return { wsUrl, token }
  }
}
