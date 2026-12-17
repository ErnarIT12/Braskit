import { homedir } from 'node:os'
import { resolveHome } from '@braskit/server/home'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { parseReadyLine, type ServerReady } from '@braskit/contracts'

const READY_TIMEOUT_MS = 15_000
const STOP_GRACE_MS = 5_000
const STDERR_TAIL_BYTES = 2048
const STDERR_DRAIN_MS = 500

export type ServerProcess = {
  ready: ServerReady
  pid: number
  stop(): Promise<void>
  /** Resolves when the process is gone, whether stop() was called or not. */
  exited: Promise<void>
}

export class ServerStartError extends Error {
  override readonly name = 'ServerStartError'
  readonly exitCode: number | null
  readonly stderrTail: string

  constructor(message: string, details: { exitCode?: number | null; stderrTail?: string } = {}) {
    super(message)
    this.exitCode = details.exitCode ?? null
    this.stderrTail = details.stderrTail ?? ''
  }
}

// No shell: paths with spaces or non-ASCII characters reach the server as they are.
function spawnServer(
  nodePath: string,
  args: string[],
  env: NodeJS.ProcessEnv | undefined,
  cwd: string | undefined,
) {
  return spawn(nodePath, args, {
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env,
    cwd,
  })
}

export function startServerProcess(options: {
  nodePath: string
  entry: string
  args?: readonly string[]
  // Tests can extend the drain beyond the readiness deadline.
  stderrDrainMs?: number
  stopGraceMs?: number
  timeoutMs?: number
  env?: NodeJS.ProcessEnv
  home?: string
  cwd?: string
}): Promise<ServerProcess> {
  const { nodePath, entry, args = [], timeoutMs = READY_TIMEOUT_MS, env } = options
  return new Promise((resolve, reject) => {
    const failToSpawn = (error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error)
      reject(new ServerStartError(`Could not start the server process: ${reason}`))
    }
    let child: ReturnType<typeof spawnServer>
    try {
      const home =
        options.home ??
        resolveHome({ env: env ?? process.env, cwd: process.cwd(), homedir: homedir() })
      child = spawnServer(
        nodePath,
        [entry, 'serve', '--port', '0', ...args, '--lifeline', 'stdin', '--home', home],
        env,
        options.cwd,
      )
    } catch (error) {
      failToSpawn(error)
      return
    }

    let stderr = Buffer.alloc(0)
    const captureStderr = (chunk: Buffer) => {
      stderr = Buffer.concat([stderr, chunk]).subarray(-STDERR_TAIL_BYTES)
    }
    child.stderr.on('data', captureStderr)
    const stderrTail = () => stderr.toString('utf8')

    let settled = false
    const rl = createInterface({ input: child.stdout })
    let drain: NodeJS.Timeout | undefined
    function onExit() {
      drain = setTimeout(failExited, options.stderrDrainMs ?? STDERR_DRAIN_MS)
    }
    function cleanup() {
      settled = true
      clearTimeout(timeout)
      clearTimeout(drain)
      child.off('exit', onExit)
      child.off('close', failExited)
      rl.close()
      child.stderr.off('data', captureStderr)
    }
    function destroyPipes() {
      child.stdin.destroy()
      child.stdout.destroy()
      child.stderr.destroy()
    }
    const hasExited = () => child.exitCode !== null || child.signalCode !== null
    function failExited() {
      if (settled) return
      cleanup()
      destroyPipes()
      const { exitCode, signalCode } = child
      const status = signalCode ? `signal ${signalCode}` : `exit code ${exitCode}`
      const message = `Server exited before reporting readiness (${status})`
      reject(new ServerStartError(message, { exitCode, stderrTail: stderrTail() }))
    }
    const timeout = setTimeout(() => {
      if (hasExited()) {
        failExited()
        return
      }
      cleanup()
      destroyPipes()
      child.once('exit', (exitCode) => {
        const message = `Server did not report readiness within ${timeoutMs} ms`
        reject(new ServerStartError(message, { exitCode, stderrTail: stderrTail() }))
      })
      child.kill('SIGKILL')
    }, timeoutMs)

    // Stays attached so that a late process error can never crash the caller.
    child.on('error', (error) => {
      if (settled) return
      cleanup()
      destroyPipes()
      failToSpawn(error)
    })
    // "close" means stderr has been read to the end. A process started by the server can hold
    // the pipes open and delay it indefinitely, so "exit" only allows a short wait for it.
    child.once('close', failExited)
    child.once('exit', onExit)
    const exited = new Promise<void>((done) => child.once('exit', () => done()))

    let stopping: Promise<void> | undefined
    function stop(): Promise<void> {
      return (stopping ??= new Promise((done) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          destroyPipes()
          done()
          return
        }
        let force: NodeJS.Timeout | undefined
        const grace = options.stopGraceMs ?? STOP_GRACE_MS
        const terminate = setTimeout(() => {
          child.kill()
          force = setTimeout(() => child.kill('SIGKILL'), grace)
        }, grace)
        child.once('exit', () => {
          clearTimeout(terminate)
          clearTimeout(force)
          destroyPipes()
          done()
        })
        child.stdin.end()
      }))
    }

    rl.on('line', (line) => {
      if (settled || child.pid === undefined) return
      const ready = parseReadyLine(line)
      if (!ready) return
      cleanup()
      child.stdout.resume()
      child.stderr.resume()
      resolve({ ready, pid: child.pid, stop, exited })
    })
  })
}
