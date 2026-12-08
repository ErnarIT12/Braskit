import { mkdtemp, rm, stat, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect } from 'vitest'
import { SERVER_INFO_FILE, parseServerInfo } from '@braskit/contracts'
import { startServer } from './server.ts'
import { removeServerInfo } from './server-info.ts'
test('publishes only the current instance until shutdown', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'braskit-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const server = await startServer({ home, version: '0' })
  try {
    await removeServerInfo(home, 'another')
    const names = await readdir(home)
    expect(names).toContain(SERVER_INFO_FILE)
    expect(names.filter((name) => name.endsWith('.tmp'))).toEqual([])
    const file = join(home, SERVER_INFO_FILE)
    expect(parseServerInfo(await readFile(file, 'utf8'))).toMatchObject({
      token: server.token,
      port: server.port,
      instanceId: server.instanceId,
    })
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
  } finally {
    await server.close()
  }
  const left = await readdir(home)
  expect(left.filter((name) => name.startsWith(SERVER_INFO_FILE))).toEqual([])
})
