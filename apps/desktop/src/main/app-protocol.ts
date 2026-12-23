import { posix, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import { APP_ORIGIN } from '@braskit/contracts'
// Types only: outside Electron, importing the package at run time does not work.
import type { Net, Protocol } from 'electron'

export const APP_SCHEME = 'braskit'
const APP_HOST = new URL(APP_ORIGIN).host

/** Compares the parts, because URL.origin is the string "null" for this scheme. */
export function isAppUrl(url: URL): boolean {
  return (
    url.protocol === `${APP_SCHEME}:` &&
    url.hostname.toLowerCase() === APP_HOST &&
    !url.port &&
    !url.username &&
    !url.password
  )
}

/** Must run before the app is ready. */
export function registerAppScheme(
  protocol: Pick<Protocol, 'registerSchemesAsPrivileged'>,
  terminalScheme?: string,
): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
    ...(terminalScheme
      ? [{ scheme: terminalScheme, privileges: { standard: true, secure: true } }]
      : []),
  ])
}

/** Maps a request to a path inside distDir, or null when it must not be served. */
export function resolveAppFile(
  distDir: string,
  requestUrl: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const url = URL.parse(requestUrl)
  if (!url || !isAppUrl(url)) return null
  let pathname: string
  try {
    pathname = decodeURIComponent(url.pathname)
  } catch {
    return null
  }
  // A backslash separates paths on Windows, and a colon names a drive or a file stream.
  if (/[\0\\:]/.test(pathname)) return null
  const segments = pathname.split('/').filter(Boolean)
  // The URL parser has already collapsed plain dot segments. These came from encoded slashes.
  if (segments.some((segment) => segment === '.' || segment === '..')) return null
  // Windows drops trailing dots and spaces, which would give one file several names.
  if (platform === 'win32' && segments.some((segment) => /[. ]$/.test(segment))) return null
  const paths = platform === 'win32' ? win32 : posix
  const file = paths.resolve(distDir, ...(segments.length ? segments : ['index.html']))
  // A string prefix would also accept a sibling such as "dist-evil".
  const inside = paths.relative(distDir, file)
  if (!inside || inside.split(paths.sep)[0] === '..' || paths.isAbsolute(inside)) return null
  return file
}

export function handleAppProtocol(
  deps: { protocol: Pick<Protocol, 'handle'>; net: Pick<Net, 'fetch'> },
  distDir: string,
): void {
  deps.protocol.handle(APP_SCHEME, async (request) => {
    const file = resolveAppFile(distDir, request.url)
    if (file) {
      try {
        return await deps.net.fetch(pathToFileURL(file).href)
      } catch {
        // A missing or unreadable file is reported like any other unknown path.
      }
    }
    return new Response(null, { status: 404 })
  })
}
