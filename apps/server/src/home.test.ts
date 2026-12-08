import { mkdtemp, rm, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { test, expect } from 'vitest'
import { resolveHome, ensurePrivateDir } from './home.ts'
test('resolves home against the caller working directory', () => {
  const cwd = resolve('work'),
    homedir = resolve('user')
  expect(resolveHome({ cwd, homedir, env: {} })).toBe(join(homedir, '.braskit'))
  expect(resolveHome({ cwd, homedir, env: { BRASKIT_HOME: 'env' } })).toBe(join(cwd, 'env'))
  expect(resolveHome({ flag: 'flag', cwd, homedir, env: { BRASKIT_HOME: 'env' } })).toBe(
    join(cwd, 'flag'),
  )
})
test.runIf(process.platform !== 'win32')('protects directory mode', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'braskit-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await ensurePrivateDir(dir)
  expect((await stat(dir)).mode & 0o777).toBe(0o700)
})
test.runIf(process.platform === 'win32')(
  'protects Windows ACL and skips repeat setup',
  async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), 'braskit-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const dir = join(root, 'space \u0442\u0435\u0441\u0442')
    await ensurePrivateDir(dir)
    const acl = join(root, 'acl')
    await promisify(execFile)('icacls', [dir, '/save', acl])
    const sddl = await readFile(acl, 'utf16le')
    expect(sddl).toMatch(/D:P/)
    expect(sddl).not.toMatch(/;;;(?:AU|BU|WD)\)/)
    await ensurePrivateDir(dir, {
      run: async () => {
        throw Error('unexpected repeat')
      },
    })
  },
)
