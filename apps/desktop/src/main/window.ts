import { APP_ORIGIN } from '@braskit/contracts'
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

export function rendererLocation(target: WebTarget, serverWsUrl: string): string {
  const url = new URL(target.kind === 'url' ? target.url : `${APP_ORIGIN}/index.html`)
  url.searchParams.set('server', serverWsUrl)
  return url.href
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
