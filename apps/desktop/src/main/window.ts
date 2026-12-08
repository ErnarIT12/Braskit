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
