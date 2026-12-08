import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { parseReadyLine, parseServerInfo } from '@braskit/contracts'
import { test, expect } from 'vitest'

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

test('reports readiness and exits when its parent closes stdin', async () => {
  const home = await mkdtemp(join(tmpdir(), 'braskit-'))
  const server = serve(home)
  try {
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
  } finally {
    await server.stop()
    await rm(home, { recursive: true, force: true })
  }
})

test('refuses a data directory in use and leaves its server alone', async () => {
  const home = await mkdtemp(join(tmpdir(), 'braskit-'))
  const first = serve(home)
  let second: ReturnType<typeof serve> | undefined
  try {
    const ready = await first.ready()
    second = serve(home)
    expect((await second.exited)[0]).toBe(3)
    expect(second.output.stderr).toContain(
      `Another Braskit server is using ${join(home, 'state.sqlite')}`,
    )
    expect(second.output.stdout).toEqual([])
    expect(parseServerInfo(await readFile(join(home, 'server.json'), 'utf8'))?.pid).toBe(ready?.pid)
    expect(await readdir(join(home, 'logs'))).toEqual(['server.log'])
    first.child.stdin.end()
    expect((await first.exited)[0]).toBe(0)
  } finally {
    await second?.stop()
    await first.stop()
    await rm(home, { recursive: true, force: true })
  }
})
