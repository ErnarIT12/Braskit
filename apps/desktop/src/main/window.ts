import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export type WebTarget = { kind: 'url'; url: string } | { kind: 'file'; path: string }

export const SECURE_WEB_PREFERENCES = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
} as const

export function resolveWebTarget(env: NodeJS.ProcessEnv, webDistIndex: string): WebTarget {
  const url = env.BRASKIT_WEB_URL
  return url ? { kind: 'url', url } : { kind: 'file', path: webDistIndex }
}

export function rendererLocation(
  target: WebTarget,
  serverWsUrl: string,
): { url: string } | { file: string; query: { server: string } } {
  if (target.kind === 'file') return { file: target.path, query: { server: serverWsUrl } }
  const url = new URL(target.url)
  url.searchParams.set('server', serverWsUrl)
  return { url: url.href }
}

/** The window may only reload or move within the interface it was opened with. */
export function isAllowedNavigation(target: WebTarget, url: string): boolean {
  const next = URL.parse(url)
  if (!next) return false
  if (target.kind === 'url') {
    const { origin } = new URL(target.url)
    // "null" is the opaque origin of file: and data: URLs, so it must never match.
    return origin !== 'null' && next.origin === origin
  }
  try {
    return fileURLToPath(next) === resolve(target.path)
  } catch {
    return false
  }
}
