import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import {
  createAgentSession,
  parseReadyLine,
  parseServerInfo,
  PROTOCOL_VERSION,
} from '@braskit/contracts'
import WebSocket from 'ws'
import { test, expect } from 'vitest'

// Starting a node process can take much longer than the default when the machine is busy.
const PROCESS_TEST_TIMEOUT_MS = 30_000

function serve(home: string) {
  const child = spawn(
    process.execPath,
    ['src/main.ts', 'serve', '--home', home, '--lifeline', 'stdin'],
    { env: { ...process.env, BRASKIT_HOME: home } },
  )
  const output = { stdout: [] as string[], stderr: '' }
  const lines = createInterface({ input: child.stdout })
  const first = once(lines, 'line')
  lines.on('line', (line) => output.stdout.push(line))
  child.stderr.on('data', (chunk) => (output.stderr += String(chunk)))
  // "close" comes after both pipes have been read to the end.
  const exited = once(child, 'close') as Promise<[number | null]>
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exited
    lines.close()
  }
  return {
    child,
    output,
    exited,
    stop,
    ready: async () => parseReadyLine(String((await first)[0])),
  }
}

test(
  'reports readiness and exits when its parent closes stdin',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async ({ onTestFinished }) => {
    const home = await mkdtemp(join(tmpdir(), 'braskit-'))
    const servers: ReturnType<typeof serve>[] = []
    onTestFinished(async () => {
      for (const server of servers) await server.stop()
      await rm(home, { recursive: true, force: true })
    }, PROCESS_TEST_TIMEOUT_MS)
    const server = serve(home)
    servers.push(server)
    const ready = await server.ready()
    expect(ready?.pid).toBe(server.child.pid)
    expect(
      parseServerInfo(await readFile(join(home, 'server.json'), 'utf8'))?.token === ready?.token,
    ).toBe(true)
    const start = Date.now()
    server.child.stdin.end()
    expect((await server.exited)[0]).toBe(0)
    expect(Date.now() - start).toBeLessThan(4000)
    await expect(stat(join(home, 'server.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    // The ready line is the only thing on standard output; the log goes elsewhere.
    expect(server.output.stdout).toHaveLength(1)
    const log = await readFile(join(home, 'logs', 'server.log'), 'utf8')
    expect(log).toContain('[info] Server listening')
    expect(log).toContain('[info] Server stopped')
    expect(server.output.stderr).toContain(log)
    expect(ready && (log + server.output.stderr).includes(ready.token)).toBe(false)
  },
)

test(
  'refuses a data directory in use and leaves its server alone',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async ({ onTestFinished }) => {
    const home = await mkdtemp(join(tmpdir(), 'braskit-'))
    const servers: ReturnType<typeof serve>[] = []
    onTestFinished(async () => {
      for (const server of servers) await server.stop()
      await rm(home, { recursive: true, force: true })
    }, PROCESS_TEST_TIMEOUT_MS)
    const first = serve(home)
    servers.push(first)
    const ready = await first.ready()
    const second = serve(home)
    servers.push(second)
    expect((await second.exited)[0]).toBe(3)
    expect(second.output.stderr).toContain(
      `Another Braskit server is using ${join(home, 'state.sqlite')}`,
    )
    expect(second.output.stdout).toEqual([])
    expect(parseServerInfo(await readFile(join(home, 'server.json'), 'utf8'))?.pid).toBe(ready?.pid)
    expect(await readdir(join(home, 'logs'))).toEqual(['server.log'])
    first.child.stdin.end()
    expect((await first.exited)[0]).toBe(0)
  },
)

test(
  'the production entry point does not enable the Codex provider',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async ({ onTestFinished }) => {
    const home = await mkdtemp(join(tmpdir(), 'braskit-'))
    const server = serve(home)
    let socket: WebSocket | undefined
    onTestFinished(async () => {
      socket?.terminate()
      await server.stop()
      await rm(home, { recursive: true, force: true })
    }, PROCESS_TEST_TIMEOUT_MS)
    const ready = await server.ready()
    if (!ready) throw new Error('Expected a ready server')
    socket = new WebSocket(ready.wsUrl)
    await once(socket, 'open')
    const welcome = once(socket, 'message')
    socket.send(
      JSON.stringify({
        type: 'hello',
        protocol: PROTOCOL_VERSION,
        token: ready.token,
        client: { name: 'test', version: '0' },
      }),
    )
    expect(JSON.parse(String((await welcome)[0]))).toMatchObject({ type: 'welcome' })
    const reply = once(socket, 'message')
    // Provider selection happens before project lookup. An unknown project therefore
    // distinguishes a disabled provider from a provider that was registered at startup.
    socket.send(
      JSON.stringify({
        type: 'call',
        id: 1,
        method: createAgentSession.name,
        params: { commandId: randomUUID(), input: { projectId: randomUUID(), provider: 'codex' } },
      }),
    )
    expect(JSON.parse(String((await reply)[0]))).toMatchObject({
      type: 'result',
      id: 1,
      ok: false,
      error: { code: 'rejected', data: { reason: 'provider_unknown' } },
    })
  },
)
