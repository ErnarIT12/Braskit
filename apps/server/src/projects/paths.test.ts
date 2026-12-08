import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { ProjectName } from '@braskit/contracts'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { classifyProjectPath, resolveProjectPath } from './paths.ts'

const win32 = process.platform === 'win32'

describe('classifyProjectPath', () => {
  test.each(['C:\\x', 'C:/x', 'c:\\', '\\\\srv\\share\\x', '\\\\srv.corp\\share', '//srv/share'])(
    'accepts %s on Windows',
    (input) => {
      expect(classifyProjectPath(input, 'win32')).toBe('absolute')
    },
  )
  test.each([
    'C:x',
    'C:',
    '\\x',
    '/x',
    '\\\\srv',
    '\\\\srv\\',
    '\\\\?\\C:\\x',
    '\\\\.\\pipe\\x',
    '//?/C:/x',
    '\\\\\\srv\\share',
    'x',
    '',
  ])('refuses %j on Windows', (input) => {
    expect(classifyProjectPath(input, 'win32')).toBe('not_absolute')
  })
  test.each(['linux', 'darwin'] as const)('requires a leading slash on %s', (platform) => {
    expect(classifyProjectPath('/x', platform)).toBe('absolute')
    for (const input of ['x', './x', '~/x', 'C:\\x', ''])
      expect(classifyProjectPath(input, platform)).toBe('not_absolute')
  })
})

describe('resolveProjectPath', () => {
  let root: string
  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'braskit-')))
  })
  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })
  async function folder(name: string) {
    const path = join(root, name)
    await mkdir(path, { recursive: true })
    return path
  }
  const key = (path: string) => (process.platform === 'linux' ? path : path.toLowerCase())

  test('describes a folder with spaces and non-ASCII characters', async () => {
    const name = 'My \u0442\u0435\u0441\u0442 Folder'
    const path = await folder(name)
    expect(await resolveProjectPath(path)).toEqual({ ok: true, path, pathKey: key(path), name })
  })

  test('drops trailing separators', async () => {
    const path = await folder('trailing')
    for (const input of [path + sep, path + sep + sep, path + '/'])
      expect(await resolveProjectPath(input)).toMatchObject({ ok: true, path, name: 'trailing' })
  })

  test('refuses a relative path without looking at the disk', async () => {
    expect(await resolveProjectPath('.')).toMatchObject({ ok: false, code: 'not_absolute' })
  })

  test('reports a missing folder, also behind a file', async () => {
    const file = join(root, 'plain.txt')
    await writeFile(file, '')
    for (const input of [join(root, 'absent'), join(file, 'x')])
      expect(await resolveProjectPath(input)).toMatchObject({ ok: false, code: 'not_found' })
  })

  test('refuses a file', async () => {
    const file = join(root, 'file.txt')
    await writeFile(file, '')
    expect(await resolveProjectPath(file)).toMatchObject({ ok: false, code: 'not_directory' })
  })

  test('names the system code for any other failure', async () => {
    const result = await resolveProjectPath(join(root, 'a\0b'))
    expect(result).toMatchObject({ ok: false, code: 'not_accessible' })
    expect(result).toHaveProperty('message', expect.stringContaining('ERR_INVALID_ARG_VALUE'))
  })

  test.each([
    { case: 'cut to 120 characters', folderName: 'n'.repeat(200), name: 'n'.repeat(120) },
    {
      case: 'cut without splitting a surrogate pair',
      folderName: 'a'.repeat(119) + '\u{1F600}b',
      name: 'a'.repeat(119),
    },
    {
      case: 'trimmed where the cut leaves a space',
      folderName: 'b'.repeat(119) + ' c',
      name: 'b'.repeat(119),
    },
  ])('gives a name that is $case', async ({ folderName, name }) => {
    const result = await resolveProjectPath(await folder(folderName))
    expect(result).toMatchObject({ ok: true, name })
    expect(ProjectName.parse(name)).toBe(name)
  })

  test.runIf(win32)('gives one key to every spelling of a folder', async () => {
    const path = await folder('MixedCase\\Inner')
    const spellings = [
      path,
      path.toUpperCase(),
      path.toLowerCase(),
      path.replaceAll('\\', '/'),
      path.replaceAll('\\', '/') + '/',
    ]
    for (const input of spellings)
      expect(await resolveProjectPath(input)).toEqual({
        ok: true,
        // The casing on disk, whatever the caller typed.
        path,
        pathKey: path.toLowerCase(),
        name: 'Inner',
      })
  })

  test.runIf(win32)('follows a junction to its target', async () => {
    const target = await folder('junction target')
    const link = join(root, 'junction link')
    await symlink(target, link, 'junction')
    expect(await resolveProjectPath(link)).toMatchObject({
      ok: true,
      path: target,
      name: 'junction target',
    })
  })

  test.runIf(win32)('names a drive root after its drive', async () => {
    for (const input of ['C:\\', 'c:/'])
      expect(await resolveProjectPath(input)).toEqual({
        ok: true,
        path: 'C:\\',
        pathKey: 'c:\\',
        name: 'C:',
      })
  })

  test.runIf(!win32)('follows a symlink to its target', async () => {
    const target = await folder('symlink target')
    const link = join(root, 'symlink link')
    await symlink(target, link)
    expect(await resolveProjectPath(link)).toMatchObject({ ok: true, path: target })
  })

  test.runIf(!win32)('reports a symlink loop as not accessible', async () => {
    const loop = join(root, 'loop')
    await symlink(loop, loop)
    expect(await resolveProjectPath(loop)).toMatchObject({ ok: false, code: 'not_accessible' })
  })

  test.runIf(!win32)('names the filesystem root after its path', async () => {
    expect(await resolveProjectPath('/')).toMatchObject({ ok: true, path: '/', name: '/' })
  })

  test.runIf(!win32)('keeps a backslash in a folder name', async () => {
    const path = await folder('back\\')
    expect(await resolveProjectPath(path)).toMatchObject({ ok: true, path, name: 'back\\' })
  })
})
