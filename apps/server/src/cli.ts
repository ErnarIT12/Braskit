import { parseAllowedOrigin } from './auth/origin.ts'
import { parseArgs } from 'node:util'
import { isLoopbackHost, refuseHost } from './loopback.ts'
export type ServeOptions = {
  host: string
  port: number
  home?: string
  allowOrigins: string[]
  lifeline: 'stdin' | null
  printLogin: string | null
}
export function parseServeArgs(
  argv: readonly string[],
): { ok: true; options: ServeOptions } | { ok: false; error: string } {
  if (argv[0] !== 'serve') return { ok: false, error: 'Expected serve command' }
  try {
    const {
      values: { host, port, home, lifeline, 'allow-origin': origins, 'print-login': printLogin },
    } = parseArgs({
      args: argv.slice(1),
      strict: true,
      options: {
        home: { type: 'string' },
        lifeline: { type: 'string' },
        'allow-origin': { type: 'string', multiple: true },
        'print-login': { type: 'string' },
        host: { type: 'string', default: '127.0.0.1' },
        port: { type: 'string', default: '0' },
      },
    })
    if (!isLoopbackHost(host)) return { ok: false, error: refuseHost(host) }
    if (!/^\d+$/.test(port) || Number(port) > 65535)
      return { ok: false, error: 'Invalid port: ' + port }
    if (home === '') return { ok: false, error: 'Expected a home directory' }
    if (lifeline !== undefined && lifeline !== 'stdin')
      return { ok: false, error: 'Expected stdin lifeline' }
    if (
      printLogin !== undefined &&
      !['http:', 'https:'].includes(URL.parse(printLogin)?.protocol ?? '')
    )
      return { ok: false, error: 'Invalid login URL' }
    const allowOrigins: string[] = []
    for (const value of origins ?? []) {
      const origin = parseAllowedOrigin(value)
      if (!origin) return { ok: false, error: 'Invalid allowed origin' }
      allowOrigins.push(origin)
    }
    return {
      ok: true,
      options: {
        host,
        port: Number(port),
        ...(home ? { home } : {}),
        allowOrigins,
        lifeline: lifeline ?? null,
        printLogin: printLogin ?? null,
      },
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
