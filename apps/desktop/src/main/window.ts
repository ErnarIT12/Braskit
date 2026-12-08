import { APP_ORIGIN, type Endpoint } from '@braskit/contracts'
import { isAppUrl } from './app-protocol.ts'

export type WebTarget = { kind: 'url'; url: string } | { kind: 'app'; distDir: string }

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

export function rendererUrl(target: WebTarget, endpoint: Endpoint): string {
  const url = new URL(target.kind === 'url' ? target.url : `${APP_ORIGIN}/index.html`)
  url.searchParams.set('server', endpoint.wsUrl)
  url.hash = new URLSearchParams({ token: endpoint.token }).toString()
  return url.href
}

/** Electron quotes the page URL in its load errors, which end up in dialogs. */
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
