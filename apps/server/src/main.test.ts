import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { parseReadyLine, parseServerInfo } from '@braskit/contracts'
import { test, expect } from 'vitest'
test('reports readiness and exits when its parent closes stdin', async () => {
  const home = await mkdtemp(join(tmpdir(), 'braskit-'))
  const child = spawn(
    process.execPath,
    ['src/main.ts', 'serve', '--home', home, '--lifeline', 'stdin'],
    { env: { ...process.env, BRASKIT_HOME: home } },
  )
  const exited = once(child, 'exit')
  const lines = createInterface({ input: child.stdout })
  try {
    const first = await lines[Symbol.asyncIterator]().next()
    const ready = parseReadyLine(first.value ?? '')
    expect(ready?.pid).toBe(child.pid)
    expect(
      parseServerInfo(await readFile(join(home, 'server.json'), 'utf8'))?.token === ready?.token,
    ).toBe(true)
    const start = Date.now()
    child.stdin.end()
    expect((await exited)[0]).toBe(0)
    expect(Date.now() - start).toBeLessThan(4000)
    await expect(stat(join(home, 'server.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    lines.close()
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exited
    await rm(home, { recursive: true, force: true })
  }
})
