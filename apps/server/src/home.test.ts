import { mkdtemp, rm, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, win32 } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { test, expect, vi } from 'vitest'
import { resolveHome, ensurePrivateDir, HOME_MARKER_FILE } from './home.ts'
// Running the Windows tools can take much longer than the default when the machine is busy.
const PROCESS_TEST_TIMEOUT_MS = 30_000
// PATH may offer another program first, such as the GNU whoami in Git Bash.
test.for([
  { when: 'as the system is set up', env: {} },
  { when: 'with an empty SystemRoot', env: { SystemRoot: '' } },
  { when: 'with no usable Windows directory', env: { SystemRoot: '', windir: '' } },
])('runs the Windows tools by their full path $when', async ({ env }, { onTestFinished }) => {
  onTestFinished(() => void vi.unstubAllEnvs())
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
  const dir = await mkdtemp(join(tmpdir(), 'braskit-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const run = vi.fn(async (_file: string, args: string[]) =>
    args.includes('/user') ? '"host\\user","S-1-5-21-1-2-3-1001"\r\n' : '',
  )
  await ensurePrivateDir(dir, { platform: 'win32', run })
  const files = run.mock.calls.map(([file]) => file)
  expect(files).toEqual([
    expect.stringMatching(/\\System32\\whoami\.exe$/i),
    expect.stringMatching(/\\System32\\icacls\.exe$/i),
  ])
  expect(files.every((file) => win32.isAbsolute(file))).toBe(true)
})
// The marker means "already protected", so a failed attempt must not leave one behind.
test('does not mark the directory when the owner is unknown', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'braskit-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const run = vi.fn(async () => 'no security identifier here\r\n')
  await expect(ensurePrivateDir(dir, { platform: 'win32', run })).rejects.toThrow(
    'Unable to identify home directory owner',
  )
  expect(run).toHaveBeenCalledOnce()
  await expect(stat(join(dir, HOME_MARKER_FILE))).rejects.toMatchObject({ code: 'ENOENT' })
})
test('does not mark the directory when icacls fails', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'braskit-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const run = async (_file: string, args: string[]) => {
    if (args.includes('/user')) return '"host\\user","S-1-5-21-1-2-3-1001"\r\n'
    throw new Error('Access is denied')
  }
  await expect(ensurePrivateDir(dir, { platform: 'win32', run })).rejects.toThrow(
    'Access is denied',
  )
  await expect(stat(join(dir, HOME_MARKER_FILE))).rejects.toMatchObject({ code: 'ENOENT' })
})
test('skips the Windows tools when the directory is already marked', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'braskit-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, HOME_MARKER_FILE), '')
  const run = vi.fn(async () => '')
  // The marker means the work is done: a start must not launch whoami or icacls again.
  await ensurePrivateDir(dir, { platform: 'win32', run })
  expect(run).not.toHaveBeenCalled()
})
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
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), 'braskit-'))
    const controller = new AbortController()
    onTestFinished(() => {
      controller.abort()
      return rm(root, { recursive: true, force: true })
    })
    const dir = join(root, 'space \u0442\u0435\u0441\u0442')
    await ensurePrivateDir(dir)
    const acl = join(root, 'acl')
    const icacls = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe')
    await promisify(execFile)(icacls, [dir, '/save', acl], {
      timeout: 20_000,
      signal: controller.signal,
      windowsHide: true,
    })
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
