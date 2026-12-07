import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'
import { ServerStartError, startServerProcess } from './server-process.ts'

const node = process.execPath
const fixture = (name: string) =>
  fileURLToPath(new URL(`../../test/fixtures/${name}`, import.meta.url))

const temporary: string[] = []
afterEach(async () => {
  for (const dir of temporary.splice(0)) await rm(dir, { recursive: true, force: true })
})
async function temporaryDir(prefix = 'braskit-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  temporary.push(dir)
  return dir
}
async function script(source: string) {
  const path = join(await temporaryDir(), 'server.mjs')
  await writeFile(path, source)
  return path
}
const readyLine =
  'BRASKIT_SERVER_READY {"wsUrl":"ws://127.0.0.1:41234/ws","httpUrl":"http://127.0.0.1:41234","port":41234,"protocol":1}'

test('resolves with the ready info', async () => {
  const proc = await startServerProcess({ nodePath: node, entry: fixture('ready-server.mjs') })
  expect(proc.ready).toEqual({
    wsUrl: 'ws://127.0.0.1:41234/ws',
    httpUrl: 'http://127.0.0.1:41234',
    port: 41234,
    protocol: 1,
  })
  await proc.stop()
})

test('starts a server whose entry path has spaces and Cyrillic', async () => {
  const dir = await temporaryDir('Braskit \u0442\u0435\u0441\u0442 ')
  const entry = join(dir, 'ready server.mjs')
  await copyFile(fixture('ready-server.mjs'), entry)
  const proc = await startServerProcess({ nodePath: node, entry })
  expect(proc.ready.port).toBe(41234)
  await proc.stop()
})

test('passes the serve command, a random port and extra arguments', async () => {
  const entry = await script(`
    if (JSON.stringify(process.argv.slice(2)) === '["serve","--port","0","--host","::1"]') {
      console.log(${JSON.stringify(readyLine)})
    } else {
      console.error(JSON.stringify(process.argv.slice(2)))
      process.exit(1)
    }
    setInterval(() => {}, 1000)
  `)
  const proc = await startServerProcess({ nodePath: node, entry, args: ['--host', '::1'] })
  await proc.stop()
})

test('skips unrelated output and joins a ready line split across writes', async () => {
  const entry = await script(`
    const line = ${JSON.stringify(readyLine)}
    process.stdout.write('starting\\nBRASKIT_SERVER_READY {broken\\n' + line.slice(0, 10))
    setTimeout(() => process.stdout.write(line.slice(10) + '\\n'), 50)
    setInterval(() => {}, 1000)
  `)
  const proc = await startServerProcess({ nodePath: node, entry })
  expect(proc.ready.port).toBe(41234)
  await proc.stop()
})

test('rejects with exit code and stderr when the server dies before ready', async () => {
  const err = await startServerProcess({
    nodePath: node,
    entry: fixture('crash-server.mjs'),
  }).catch((e: unknown) => e)
  expect(err).toBeInstanceOf(ServerStartError)
  expect(err).toMatchObject({ exitCode: 3, stderrTail: expect.stringContaining('boom') })
})

// A grandchild that inherits the pipes keeps them open after the server has died.
test.each([
  ['well before the timeout', 15_000],
  ['just before the timeout', 400],
])(
  'reports a crash %s even while the pipes stay open',
  async (_name, timeoutMs) => {
    const entry = await script(`
    import { spawn } from 'node:child_process'
    spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], {
      stdio: 'inherit',
      detached: true,
      windowsHide: true,
    }).unref()
    process.stderr.write('boom')
    process.exitCode = 3
  `)
    const started = Date.now()
    const err = await startServerProcess({ nodePath: node, entry, timeoutMs }).catch(
      (e: unknown) => e,
    )
    expect(Date.now() - started).toBeLessThan(3000)
    expect(err).toMatchObject({ exitCode: 3, stderrTail: 'boom' })
  },
  10_000,
)

test('keeps only the last 2 KB of stderr', async () => {
  const entry = await script(`
    process.stderr.write('first' + 'x'.repeat(5000) + 'last')
    process.exitCode = 1
  `)
  const err = await startServerProcess({ nodePath: node, entry }).catch((e: unknown) => e)
  expect(err).toBeInstanceOf(ServerStartError)
  expect((err as ServerStartError).stderrTail).toBe('x'.repeat(2044) + 'last')
})

test('rejects when the node executable cannot be started', async () => {
  const err = await startServerProcess({
    nodePath: join(await temporaryDir(), 'missing-node'),
    entry: fixture('ready-server.mjs'),
  }).catch((e: unknown) => e)
  expect(err).toBeInstanceOf(ServerStartError)
  expect(err).toMatchObject({ exitCode: null, message: expect.stringContaining('missing-node') })
})

test('times out on a silent server', async () => {
  const err = await startServerProcess({
    nodePath: node,
    entry: fixture('silent-server.mjs'),
    timeoutMs: 300,
  }).catch((e: unknown) => e)
  expect(err).toBeInstanceOf(ServerStartError)
  expect((err as Error).message).toBe('Server did not report readiness within 300 ms')
})

test('kills the silent server before reporting the timeout', async () => {
  const pidFile = join(await temporaryDir(), 'pid')
  await startServerProcess({
    nodePath: node,
    entry: fixture('silent-server.mjs'),
    args: [pidFile],
    timeoutMs: 2000,
  }).catch(() => {})
  const pid = Number(await readFile(pidFile, 'utf8'))
  expect(pid).toBeGreaterThan(0)
  expect(() => process.kill(pid, 0)).toThrow()
})

test('stop() ends the process', async () => {
  const proc = await startServerProcess({ nodePath: node, entry: fixture('ready-server.mjs') })
  await proc.stop()
  expect(() => process.kill(proc.pid, 0)).toThrow()
})

// Windows terminates on SIGTERM, so the forced kill only matters on other platforms.
test('stop() ends a server that ignores SIGTERM and can be called again', async () => {
  const entry = await script(`
    process.on('SIGTERM', () => {})
    console.log(${JSON.stringify(readyLine)})
    setInterval(() => {}, 1000)
  `)
  const proc = await startServerProcess({ nodePath: node, entry })
  await Promise.all([proc.stop(), proc.stop()])
  expect(() => process.kill(proc.pid, 0)).toThrow()
  await proc.stop()
}, 10_000)

test('stop() resolves when the server has already exited', async () => {
  const entry = await script(`console.log(${JSON.stringify(readyLine)})`)
  const proc = await startServerProcess({ nodePath: node, entry })
  await expect
    .poll(() => {
      try {
        return process.kill(proc.pid, 0)
      } catch {
        return false
      }
    })
    .toBe(false)
  await proc.stop()
})
