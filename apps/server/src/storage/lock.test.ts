import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { it, expect, afterEach } from 'vitest'
import { openStateDatabase, type StateDatabase } from './database.ts'
const fixture = fileURLToPath(new URL('../../test/fixtures/open-state.ts', import.meta.url))
let dir: string
let owner: StateDatabase | undefined
afterEach(() => {
  owner?.close()
  rmSync(dir, { recursive: true, force: true })
})
it('releases the exclusive lock to another process on close', async () => {
  dir = mkdtempSync(join(tmpdir(), 'braskit-'))
  const file = join(dir, 'state.sqlite')
  owner = openStateDatabase(file, { busyTimeoutMs: 100 })
  const open = () => promisify(execFile)(process.execPath, [fixture, file], { timeout: 5000 })
  await expect(open()).rejects.toMatchObject({
    code: 3,
    stderr: expect.stringContaining('Another Braskit server is using ' + file),
  })
  owner.close()
  owner = undefined
  await expect(open()).resolves.toMatchObject({ stderr: '' })
})
