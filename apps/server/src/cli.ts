import { parseArgs } from 'node:util'
import { isLoopbackHost, refuseHost } from './loopback.ts'
export type ServeOptions = { host: string; port: number }
export function parseServeArgs(
  argv: readonly string[],
): { ok: true; options: ServeOptions } | { ok: false; error: string } {
  if (argv[0] !== 'serve') return { ok: false, error: 'Expected serve command' }
  try {
    const {
      values: { host, port },
    } = parseArgs({
      args: argv.slice(1),
      strict: true,
      options: {
        host: { type: 'string', default: '127.0.0.1' },
        port: { type: 'string', default: '0' },
      },
    })
    if (!isLoopbackHost(host)) return { ok: false, error: refuseHost(host) }
    if (!/^\d+$/.test(port) || Number(port) > 65535)
      return { ok: false, error: 'Invalid port: ' + port }
    return { ok: true, options: { host, port: Number(port) } }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
