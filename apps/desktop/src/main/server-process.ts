import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { parseReadyLine, type ServerReady } from '@braskit/contracts'

const READY_TIMEOUT_MS = 15_000
const STOP_GRACE_MS = 3_000
const STDERR_TAIL_BYTES = 2048
const STDERR_DRAIN_MS = 500

export type ServerProcess = { ready: ServerReady; pid: number; stop(): Promise<void> }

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
function spawnServer(nodePath: string, args: string[], env: NodeJS.ProcessEnv | undefined) {
  return spawn(nodePath, args, {
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  })
}

export function startServerProcess(options: {
  nodePath: string
  entry: string
  args?: readonly string[]
  timeoutMs?: number
  env?: NodeJS.ProcessEnv
}): Promise<ServerProcess> {
  const { nodePath, entry, args = [], timeoutMs = READY_TIMEOUT_MS, env } = options
  return new Promise((resolve, reject) => {
    const failToSpawn = (error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error)
      reject(new ServerStartError(`Could not start the server process: ${reason}`))
    }
    let child: ReturnType<typeof spawnServer>
    try {
      child = spawnServer(nodePath, [entry, 'serve', '--port', '0', ...args], env)
    } catch (error) {
      failToSpawn(error)
      return
    }

    let stderr = Buffer.alloc(0)
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = Buffer.concat([stderr, chunk]).subarray(-STDERR_TAIL_BYTES)
    })
    const stderrTail = () => stderr.toString('utf8')

    let settled = false
    let timedOut = false
    const hasExited = () => child.exitCode !== null || child.signalCode !== null
    const failExited = () => {
      if (settled || timedOut) return
      settled = true
      clearTimeout(timeout)
      const { exitCode, signalCode } = child
      const status = signalCode ? `signal ${signalCode}` : `exit code ${exitCode}`
      const message = `Server exited before reporting readiness (${status})`
      reject(new ServerStartError(message, { exitCode, stderrTail: stderrTail() }))
      child.stdout.destroy()
      child.stderr.destroy()
    }
    const timeout = setTimeout(() => {
      if (hasExited()) {
        failExited()
        return
      }
      timedOut = true
      child.once('exit', (exitCode) => {
        const message = `Server did not report readiness within ${timeoutMs} ms`
        reject(new ServerStartError(message, { exitCode, stderrTail: stderrTail() }))
      })
      child.kill('SIGKILL')
    }, timeoutMs)

    // Stays attached so that a late process error can never crash the caller.
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      failToSpawn(error)
    })
    // "close" means stderr has been read to the end. A process started by the server can hold
    // the pipes open and delay it indefinitely, so "exit" only allows a short wait for it.
    child.once('close', failExited)
    child.once('exit', () => {
      if (!settled) setTimeout(failExited, STDERR_DRAIN_MS)
    })

    let stopping: Promise<void> | undefined
    function stop(): Promise<void> {
      return (stopping ??= new Promise((done) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          done()
          return
        }
        const force = setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS)
        child.once('exit', () => {
          clearTimeout(force)
          done()
        })
        child.kill('SIGTERM')
      }))
    }

    // Keeps reading after readiness, so the server never blocks on a full pipe.
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (settled || timedOut || child.pid === undefined) return
      const ready = parseReadyLine(line)
      if (!ready) return
      settled = true
      clearTimeout(timeout)
      resolve({ ready, pid: child.pid, stop })
    })
  })
}
