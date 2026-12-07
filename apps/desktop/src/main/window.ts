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
