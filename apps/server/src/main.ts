import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveHome, ensurePrivateDir } from './home.ts'
import { formatReadyLine, PROTOCOL_VERSION } from '@braskit/contracts'
import metadata from '../package.json' with { type: 'json' }
import { parseServeArgs } from './cli.ts'
import { createLaunchToken } from './auth/token.ts'
import { createLogger, redactToken } from './logger.ts'
import { startServer, type RunningServer } from './server.ts'
import { createOpenAIReviewProvider } from './agents/openai-review-provider.ts'
import { createOpenAIDraftCodingProvider } from './agents/draft-coding-provider.ts'
import { StateLockedError } from './storage/database.ts'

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
  // The desktop app keeps only the end of standard error, so the log also goes to a file.
  const logger = createLogger({ file: join(home, 'logs', 'server.log') })
  // The token exists before the server does, so that no entry can carry it, even one about a
  // failed start.
  const token = createLaunchToken()
  const log = redactToken(logger, token)
  let server: RunningServer
  try {
    const agentProvider = createOpenAIReviewProvider(process.env)
    const draftCodingProvider = createOpenAIDraftCodingProvider(process.env)
    const parallelA =
      draftCodingProvider && process.env.BRASKIT_DRAFT_CODING_PARALLEL_ENABLE === '1'
        ? createOpenAIDraftCodingProvider(process.env)
        : undefined
    const parallelB = parallelA ? createOpenAIDraftCodingProvider(process.env) : undefined
    const extraA =
      parallelA && parallelB && process.env.BRASKIT_DRAFT_CODING_CROSS_PROJECT_ENABLE === '1'
        ? createOpenAIDraftCodingProvider(process.env)
        : undefined
    const extraB = extraA ? createOpenAIDraftCodingProvider(process.env) : undefined
    server = await startServer({
      ...(agentProvider && { agentProvider }),
      ...(draftCodingProvider && { draftCodingProvider }),
      ...(parallelA &&
        parallelB && { parallelDraftCodingProviders: [parallelA, parallelB] as const }),
      ...(extraA && extraB && { secondParallelDraftCodingProviders: [extraA, extraB] as const }),
      host: options.host,
      port: options.port,
      home,
      allowedOrigins: options.allowOrigins,
      version: metadata.version,
      token,
      logger: log,
    })
  } catch (error) {
    // Nothing is logged for a directory in use: the log file belongs to the other server.
    if (error instanceof StateLockedError) {
      console.error(error.message)
      process.exitCode = 3
    } else {
      log.error('Server failed to start', { error })
      process.exitCode = 1
    }
    await logger.close()
    return
  }
  log.info('Server listening', { version: metadata.version, port: server.port, home })
  let closing: Promise<void> | undefined
  function stop() {
    if (closing) return
    const deadline = setTimeout(() => {
      log.error('Shutdown timed out')
      process.exit(1)
    }, 4000)
    closing = server
      .close()
      .then(
        () => {
          log.info('Server stopped')
          process.exitCode = 0
        },
        (error: unknown) => {
          log.error('Shutdown failed', { error })
          process.exitCode = 1
        },
      )
      .finally(() => {
        clearTimeout(deadline)
        if (options.lifeline) process.stdin.destroy()
        return logger.close()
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
    // Not through the logger: the link carries the token and must not reach the log file.
    console.error('Open ' + login.href)
  }
  const { wsUrl, httpUrl, port } = server
  console.log(
    formatReadyLine({ token, pid: process.pid, wsUrl, httpUrl, port, protocol: PROTOCOL_VERSION }),
  )
}
function reportError(error: unknown) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
await main().catch(reportError)
