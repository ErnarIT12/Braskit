import { homedir } from 'node:os'
import { resolveHome, ensurePrivateDir } from './home.ts'
import { formatReadyLine, PROTOCOL_VERSION } from '@braskit/contracts'
import metadata from '../package.json' with { type: 'json' }
import { parseServeArgs } from './cli.ts'
import { startServer } from './server.ts'

async function main(): Promise<void> {
  const args = parseServeArgs(process.argv.slice(2))
  if (!args.ok) {
    console.error(args.error)
    process.exitCode = 2
    return
  }
  const options = args.options
  const home = resolveHome({
    ...(options.home && { flag: options.home }),
    env: process.env,
    homedir: homedir(),
    cwd: process.cwd(),
  })
  await ensurePrivateDir(home)
  const server = await startServer({
    host: options.host,
    port: options.port,
    home,
    allowedOrigins: options.allowOrigins,
    version: metadata.version,
  })
  let closing: Promise<void> | undefined
  function stop() {
    if (closing) return
    const deadline = setTimeout(() => process.exit(1), 4000)
    closing = server
      .close()
      .then(() => {
        process.exitCode = 0
      }, reportError)
      .finally(() => {
        clearTimeout(deadline)
        if (options.lifeline) process.stdin.destroy()
      })
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  if (options.lifeline === 'stdin') {
    process.stdin.once('end', stop)
    process.stdin.once('close', stop)
    process.stdin.resume()
  }
  if (options.printLogin) {
    const login = new URL(options.printLogin)
    login.searchParams.set('server', server.wsUrl)
    login.hash = new URLSearchParams({ token: server.token }).toString()
    console.error('Open ' + login.href)
  }
  const { wsUrl, httpUrl, port, token } = server
  console.log(
    formatReadyLine({ token, pid: process.pid, wsUrl, httpUrl, port, protocol: PROTOCOL_VERSION }),
  )
}
function reportError(error: unknown) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
await main().catch(reportError)
