// The fixtures below are synthetic data: no Electron, Node or package binary is executed.
import assert from 'node:assert/strict'
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { stageLinux } from './stage-linux.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'braskit-normal-stage-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const input = Object.fromEntries(
    [
      'electron',
      'main',
      'preload',
      'web',
      'server',
      'migrations',
      'ws',
      'icons',
      'node',
      'nodeLicense',
      'braskitLicense',
    ].map((key) => [key, join(root, key)]),
  )
  async function add(file, bytes = 'synthetic') {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, bytes)
  }
  const elf = Buffer.alloc(20)
  elf.set([127, 69, 76, 70, 2, 1])
  elf.writeUInt16LE(62, 18)
  await add(input.node, elf)
  await add(input.nodeLicense)
  await add(input.braskitLicense)
  await add(join(input.electron, 'electron'), elf)
  await add(join(input.electron, 'version'), 'v45.6.1\n')
  for (const [prefix, names] of [
    [
      'electron',
      [
        'chrome-sandbox',
        'resources/default_app.asar',
        'LICENSE',
        'LICENSES.chromium.html',
        'locales/en-US.pak',
        'resources.pak',
        'icudtl.dat',
        'chrome_crashpad_handler',
      ],
    ],
    ['main', ['index.js']],
    ['preload', ['index.cjs']],
    ['web', ['index.html', 'popout.html', 'assets/index-JS.js', 'favicon.svg']],
    ['server', ['main.mjs', '.vite/license.md']],
    ['ws', ['index.js', 'wrapper.mjs', 'LICENSE', 'lib/constants.js', 'README.md']],
    ['icons', ['icon.png', 'icon.ico']],
    ['migrations', ['0001_core.sql']],
  ])
    for (const name of names) await add(join(input[prefix], name))
  await add(join(input.ws, 'package.json'), JSON.stringify({ name: 'ws', version: '8.23.1' }))
  await chmod(join(input.electron, 'chrome-sandbox'), 0o4755)
  return {
    root,
    input: { ...input, wsVersion: '8.23.1', version: '0.0.0' },
    out: join(root, 'Braskit Linux'),
    add,
  }
}

test('stages normal app, Node and licenses without default app, setuid helper or unrequested features', async (t) => {
  const { input, out } = await fixture(t)
  await stageLinux(out, input)
  assert.equal((await lstat(out)).mode & 0o777, 0o700)
  assert.equal((await lstat(join(out, 'Braskit'))).mode & 0o7777, 0o755)
  assert.equal((await lstat(join(out, 'resources/runtime/node'))).mode & 0o7777, 0o755)
  assert.deepEqual(await readFile(join(out, 'resources/runtime/node')), await readFile(input.node))
  assert.equal(
    JSON.parse(await readFile(join(out, 'resources/app/package.json'), 'utf8')).main,
    'out/main/index.js',
  )
  for (const name of [
    'chrome-sandbox',
    'resources/default_app.asar',
    'resources/terminal',
    'resources/explorer',
    'resources/runtime/node.exe',
    'resources/server/node_modules/ws/README.md',
  ])
    await assert.rejects(lstat(join(out, name)), { code: 'ENOENT' })
  for (const name of [
    'resources/server/.vite/license.md',
    'resources/app/resources/icon.png',
    'resources/runtime/LICENSE',
    'LICENSE-Braskit',
    'resources/web/popout.html',
  ])
    assert.ok((await lstat(join(out, name))).isFile())
  await assert.rejects(stageLinux(out, input), { code: 'EEXIST' })
})

test('rejects links, hidden private output, missing mandatory files and foreign ELF', async (t) => {
  for (const mode of ['link', 'hidden', 'missing', 'elf', 'overlap', 'version']) {
    const { input, out, add } = await fixture(t)
    if (mode === 'link') await symlink(input.nodeLicense, join(input.web, 'alias.js'))
    if (mode === 'hidden') await add(join(input.server, '.env'), 'not for staging')
    if (mode === 'missing') await rm(join(input.preload, 'index.cjs'))
    if (mode === 'elf') await add(input.node, Buffer.from('not an executable'))
    if (mode === 'version') await add(join(input.electron, 'version'), '0.0.0')
    await assert.rejects(stageLinux(mode === 'overlap' ? join(input.web, 'stage') : out, input))
    const launcher = await lstat(join(out, 'Braskit')).catch(() => null)
    assert.ok(!launcher || !(launcher.mode & 0o111), 'partial stage must not be executable')
  }
})
