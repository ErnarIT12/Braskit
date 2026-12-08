import { APP_ORIGIN } from '@braskit/contracts'
import type { Session, WebContents } from 'electron'
import { isAppUrl } from './app-protocol.ts'

export type WebTarget = { kind: 'url'; url: string } | { kind: 'app'; distDir: string }

// The last two cover Local Network Access, should Chromium ask for it before the interface
// opens its WebSocket to the loopback address.
const ALLOWED_PERMISSIONS: readonly string[] = [
  'clipboard-sanitized-write',
  'loopback-network',
  'local-network-access',
]

export const SECURE_WEB_PREFERENCES = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
} as const

export function resolveWebTarget(env: NodeJS.ProcessEnv, distDir: string): WebTarget {
  const url = env.BRASKIT_WEB_URL
  return url ? { kind: 'url', url } : { kind: 'app', distDir }
}

export function rendererUrl(target: WebTarget): string {
  return new URL(target.kind === 'url' ? target.url : `${APP_ORIGIN}/index.html`).href
}

/** Keeps a token out of dialogs, which quote page URLs and server output. */
export function redactToken(text: string): string {
  return text.replace(/#token=[^\s'"]*/g, '#token=[redacted]')
}

/** The server accepts the app scheme by itself, but not the origin of a dev server. */
export function serverArgs(target: WebTarget): string[] {
  if (target.kind !== 'url') return []
  const origin = URL.parse(target.url)?.origin
  return origin && origin !== 'null' ? ['--allow-origin', origin] : []
}

/** The window may only reload or move within the interface it was opened with. */
export function isAllowedNavigation(target: WebTarget, url: string): boolean {
  const next = URL.parse(url)
  if (!next) return false
  if (target.kind === 'app') return isAppUrl(next)
  const origin = URL.parse(target.url)?.origin
  // "null" is the opaque origin of file: and data: URLs, so it must never match.
  return origin !== 'null' && next.origin === origin
}

export function isPermissionAllowed(
  permission: string,
  requestingUrl: string,
  target: WebTarget,
): boolean {
  return ALLOWED_PERMISSIONS.includes(permission) && isAllowedNavigation(target, requestingUrl)
}

export function attachPermissionHandlers(
  session: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>,
  target: WebTarget,
  log: (line: string) => void,
): void {
  function decide(permission: string, requestingUrl: string | undefined): boolean {
    const allowed = isPermissionAllowed(permission, requestingUrl ?? '', target)
    // Only the name: URLs can carry things that do not belong in a log.
    if (!allowed) log(`Denied permission: ${permission}`)
    return allowed
  }
  session.setPermissionRequestHandler((_contents, permission, callback, details) =>
    callback(decide(permission, details.requestingUrl)),
  )
  session.setPermissionCheckHandler((_contents, permission, _origin, details) =>
    decide(permission, details.requestingUrl),
  )
}

/**
 * The one page the main window may open in a window of its own, exactly as it is: the popout
 * takes nothing from the query or the fragment, so neither is let through, not even an empty one.
 */
export function isPopoutUrl(target: WebTarget, url: string): boolean {
  const next = URL.parse(url)
  return (
    !!next &&
    isAllowedNavigation(target, url) &&
    next.pathname === '/popout.html' &&
    // The URL object hides an empty query or fragment, the string does not.
    !next.href.includes('?') &&
    !next.href.includes('#')
  )
}

/** The defaults for every web contents the app ever creates. */
export function hardenWebContents(
  contents: Pick<WebContents, 'on' | 'setWindowOpenHandler'>,
  target: WebTarget,
): void {
  contents.on('will-navigate', (event) => {
    if (!isAllowedNavigation(target, event.url)) event.preventDefault()
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
}
