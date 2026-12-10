import { PROTOCOL_VERSION } from '@braskit/contracts'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'
import { ServerStartError, startServerProcess, type ServerProcess } from './server-process.ts'

const node = process.execPath
const fixture = (name: string) =>
  fileURLToPath(new URL(`../../test/fixtures/${name}`, import.meta.url))

const running: ServerProcess[] = []
const grandchildPidFiles: string[] = []
const temporary: string[] = []
afterEach(async () => {
  await Promise.allSettled(running.splice(0).map((p) => p.stop()))
  for (const pidFile of grandchildPidFiles.splice(0)) {
    try {
      const pid = Number(await readFile(pidFile, 'utf8'))
      // Zero would signal this process's own group.
      if (pid > 0) process.kill(pid)
    } catch {
      // The grandchild never started or is already gone.
    }
  }
  for (const dir of temporary.splice(0)) await rm(dir, { recursive: true, force: true })
})
async function start(options: Parameters<typeof startServerProcess>[0]) {
  const proc = await startServerProcess({
    stopGraceMs: 100,
    ...options,
    env: { ...process.env, BRASKIT_HOME: await temporaryDir(), ...options.env },
  })
  running.push(proc)
  return proc
}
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
const readyLine = `BRASKIT_SERVER_READY {"wsUrl":"ws://127.0.0.1:41234/ws","httpUrl":"http://127.0.0.1:41234","port":41234,"protocol":${PROTOCOL_VERSION},"token":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","pid":1}`

test('resolves with the ready info', async () => {
  const proc = await start({ nodePath: node, entry: fixture('lifeline-server.mjs') })
  expect(proc.ready).toEqual({
    wsUrl: 'ws://127.0.0.1:41234/ws',
    httpUrl: 'http://127.0.0.1:41234',
    token: 'x'.repeat(43),
    pid: proc.pid,
    port: 41234,
    protocol: PROTOCOL_VERSION,
  })
  await proc.stop()
})

test('starts a server whose entry path has spaces and Cyrillic', async () => {
  const dir = await temporaryDir('Braskit \u0442\u0435\u0441\u0442 ')
  const entry = join(dir, 'ready server.mjs')
  await copyFile(fixture('lifeline-server.mjs'), entry)
  const proc = await start({ nodePath: node, entry })
  expect(proc.ready.port).toBe(41234)
  await proc.stop()
})

test('passes the serve command, a random port and extra arguments', async () => {
  const entry = await script(`
    if (JSON.stringify(process.argv.slice(2)) === JSON.stringify(['serve','--port','0','--host','::1','--lifeline','stdin','--home',process.env.BRASKIT_HOME])) {
      console.log(${JSON.stringify(readyLine)})
    } else {
      console.error(JSON.stringify(process.argv.slice(2)))
      process.exit(1)
    }
    setInterval(() => {}, 1000)
  `)
  const proc = await start({ nodePath: node, entry, args: ['--host', '::1'] })
  await proc.stop()
})

test('skips unrelated output and joins a ready line split across writes', async () => {
  const entry = await script(`
    const line = ${JSON.stringify(readyLine)}
    process.stdout.write('starting\\nBRASKIT_SERVER_READY {broken\\n' + line.slice(0, 10))
    setTimeout(() => process.stdout.write(line.slice(10) + '\\n'), 50)
    setInterval(() => {}, 1000)
  `)
  const proc = await start({ nodePath: node, entry })
  expect(proc.ready.port).toBe(41234)
  await proc.stop()
})

test('rejects with exit code and stderr when the server dies before ready', async () => {
  const err = await start({
    nodePath: node,
    entry: fixture('crash-server.mjs'),
  }).catch((e: unknown) => e)
  expect(err).toBeInstanceOf(ServerStartError)
  expect(err).toMatchObject({ exitCode: 3, stderrTail: expect.stringContaining('boom') })
})

// A server that dies while a grandchild still holds its pipes. The grandchild outlives the
// test, and its pid is recorded before the server exits so that afterEach can kill it.
async function crashLeavingPipesOpen() {
  const pidFile = join(await temporaryDir(), 'grandchild.pid')
  grandchildPidFiles.push(pidFile)
  return script(`
    import { spawn } from 'node:child_process'
    import { writeFileSync } from 'node:fs'
    const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], {
      stdio: 'inherit',
      detached: true,
      windowsHide: true,
    })
    writeFileSync(${JSON.stringify(pidFile)}, String(grandchild.pid))
    grandchild.unref()
    process.stderr.write('boom')
    process.exitCode = 3
  `)
}
const crashed = {
  message: 'Server exited before reporting readiness (exit code 3)',
  exitCode: 3,
  stderrTail: 'boom',
}

// The readiness timeout is longer than the test's own, so only the drain delay can end it.
test('reports a crash even while the pipes stay open', async () => {
  const entry = await crashLeavingPipesOpen()
  const err = await start({ nodePath: node, entry, timeoutMs: 60_000 }).catch((e: unknown) => e)
  expect(err).toMatchObject(crashed)
}, 20_000)

test('reports the crash when the timeout fires while stderr is still draining', async () => {
  const entry = await crashLeavingPipesOpen()
  const err = await start({
    nodePath: node,
    entry,
    timeoutMs: 3000,
    stderrDrainMs: 60_000,
  }).catch((e: unknown) => e)
  expect(err).toMatchObject(crashed)
}, 20_000)

test('keeps only the last 2 KB of stderr', async () => {
  const entry = await script(`
    process.stderr.write('first' + 'x'.repeat(5000) + 'last')
    process.exitCode = 1
  `)
  const err = await start({ nodePath: node, entry }).catch((e: unknown) => e)
  expect(err).toBeInstanceOf(ServerStartError)
  expect((err as ServerStartError).stderrTail).toBe('x'.repeat(2044) + 'last')
})

test('rejects when the node executable cannot be started', async () => {
  const err = await start({
    nodePath: join(await temporaryDir(), 'missing-node'),
    entry: fixture('lifeline-server.mjs'),
  }).catch((e: unknown) => e)
  expect(err).toBeInstanceOf(ServerStartError)
  expect(err).toMatchObject({ exitCode: null, message: expect.stringContaining('missing-node') })
})

test('times out on a silent server', async () => {
  const err = await start({
    nodePath: node,
    entry: await script('setInterval(()=>{},1000)'),
    timeoutMs: 300,
  }).catch((e: unknown) => e)
  expect(err).toBeInstanceOf(ServerStartError)
  expect((err as Error).message).toBe('Server did not report readiness within 300 ms')
})

test('kills the silent server before reporting the timeout', async () => {
  const pidFile = join(await temporaryDir(), 'pid')
  await start({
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
  const proc = await start({ nodePath: node, entry: fixture('lifeline-server.mjs') })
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
  const proc = await start({ nodePath: node, entry })
  await Promise.all([proc.stop(), proc.stop()])
  expect(() => process.kill(proc.pid, 0)).toThrow()
  await proc.stop()
}, 10_000)

test('stop() resolves when the server has already exited', async () => {
  const entry = await script(`console.log(${JSON.stringify(readyLine)})`)
  const proc = await start({ nodePath: node, entry })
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

test('accepts a CRLF readiness line', async () => {
  const entry = await script(`process.stdout.write(${JSON.stringify(readyLine + '\r\n')})`)
  expect((await start({ nodePath: node, entry })).ready.port).toBe(41234)
})

test('drains stdout and stderr after readiness', async () => {
  const marker = join(await temporaryDir(), 'written')
  const entry = await script(`
    import { writeFileSync } from 'node:fs'
    console.log(${JSON.stringify(readyLine)})
    const data = Buffer.alloc(4 * 1024 * 1024, 120)
    for (const stream of [process.stdout, process.stderr]) {
      await new Promise((resolve, reject) => stream.write(data, error => error ? reject(error) : resolve()))
    }
    writeFileSync(${JSON.stringify(marker)}, 'done')
    setInterval(() => {}, 1000)
  `)
  const proc = await start({ nodePath: node, entry })
  await expect.poll(() => readFile(marker, 'utf8'), { timeout: 10_000 }).toBe('done')
  await proc.stop()
}, 20_000)
test('reports when the server exits on its own', async () => {
  const entry = await script(`console.log(${JSON.stringify(readyLine)})`)
  const proc = await start({ nodePath: node, entry })
  await proc.exited
  expect(() => process.kill(proc.pid, 0)).toThrow()
})

test('reports the exit that stop() causes', async () => {
  const proc = await start({ nodePath: node, entry: fixture('lifeline-server.mjs') })
  let exited = false
  void proc.exited.then(() => {
    exited = true
  })
  await proc.stop()
  await proc.exited
  expect(exited).toBe(true)
})

test('allows the child to finish on EOF', async () => {
  const marker = join(await temporaryDir(), 'exit')
  const proc = await start({
    entry: fixture('lifeline-server.mjs'),
    nodePath: node,
    env: { EXIT_MARKER: marker },
  })
  await proc.stop()
  expect(await readFile(marker, 'utf8')).toBe('0')
})
