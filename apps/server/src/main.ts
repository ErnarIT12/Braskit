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
  const server = await startServer({ ...args.options, version: metadata.version })
  let closing: Promise<void> | undefined
  function stop() {
    closing ??= server.close().catch(reportError)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  const { wsUrl, httpUrl, port } = server
  console.log(formatReadyLine({ wsUrl, httpUrl, port, protocol: PROTOCOL_VERSION }))
}
function reportError(error: unknown) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
await main().catch(reportError)
