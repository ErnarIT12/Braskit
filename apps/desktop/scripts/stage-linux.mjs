// Offline Linux/x64 desktop staging, from a trusted pinned build checkout/toolchain.
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { constants } from 'node:fs'
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  rm,
  open,
  readdir,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REQUIRED_NODE = '26.13.0'
const REQUIRED_ELECTRON = '45.6.1'
const root = fileURLToPath(new URL('../../../', import.meta.url))
const fail = (reason) => {
  throw new Error(reason)
}
const fileRule = (map) => (rel) => map.test(rel)
const electronFile = fileRule(
  /^(?:electron|version|LICENSE(?:S\.chromium\.html)?|chrome_(?:100_percent\.pak|200_percent\.pak|crashpad_handler)|icudtl\.dat|lib[A-Za-z0-9_]+\.so(?:\.\d+)*|resources\.pak|snapshot_blob\.bin|v8_context_snapshot\.bin|vk_swiftshader_icd\.json|locales\/[A-Za-z0-9_-]+\.pak)$/,
)
const mainFile = fileRule(/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:c?js|mjs|json)$/)
const preloadFile = fileRule(/^index\.cjs$/)
const webFile = fileRule(
  /^(?:index\.html|popout\.html|favicon\.svg|assets\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:js|css|woff2?|svg|png|ttf|webp))$/,
)
const serverFile = fileRule(
  /^(?:(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:c?js|mjs|json)|\.vite\/license\.md)$/,
)
const sqlFile = fileRule(/^\d{4}_[a-z0-9_]+\.sql$/)
const wsFile = fileRule(
  /^(?:package\.json|index\.js|browser\.js|wrapper\.mjs|LICENSE|lib\/[a-z0-9-]+\.js)$/,
)
const wsSkip = new Set(['README.md'])
const ignoreElectron = new Set(['chrome-sandbox', 'resources/default_app.asar'])
const basic = /^[A-Za-z0-9_.-]+$/

function safeOutput(output) {
  return (
    typeof output === 'string' &&
    isAbsolute(output) &&
    output === resolve(output) &&
    output !== '/' &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(output)
  )
}

async function sourceFile(path) {
  const s = await lstat(path)
  if (!s.isFile() || s.size <= 0 || s.size > 512 * 1024 * 1024 || (await realpath(path)) !== path)
    fail('Unexpected stage input file')
  return s
}
async function elf(exe) {
  const fd = await open(exe, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const b = Buffer.alloc(20)
    const { bytesRead } = await fd.read(b, 0, b.length, 0)
    if (
      bytesRead !== 20 ||
      !b.subarray(0, 4).equals(Buffer.from([127, 69, 76, 70])) ||
      b[4] !== 2 ||
      b[5] !== 1 ||
      b.readUInt16LE(18) !== 62
    )
      fail('Expected a Linux x86-64 ELF input')
  } finally {
    await fd.close()
  }
}

// Exported for a synthetic filesystem test only; the shipped desktop never imports this script.
export async function stageLinux(output, input) {
  if (!safeOutput(output) || (await realpath(dirname(output))) !== dirname(output))
    fail('Choose a new absolute path under a canonical parent')
  const electronVersion = join(input.electron, 'version')
  if ((await sourceFile(electronVersion)).size > 128) fail('Invalid Electron version file')
  if (
    (await realpath(input.electron)) !== input.electron ||
    (await readFile(join(input.electron, 'version'), 'utf8')).trim().replace(/^v/, '') !==
      REQUIRED_ELECTRON
  )
    fail('Unexpected installed Electron version')
  await sourceFile(input.node)
  await elf(input.node)
  await sourceFile(input.nodeLicense)
  await sourceFile(join(input.electron, 'electron'))
  await elf(join(input.electron, 'electron'))
  if ((await sourceFile(join(input.ws, 'package.json'))).size > 100_000) fail('Invalid ws metadata')
  const ws = JSON.parse(await readFile(join(input.ws, 'package.json'), 'utf8'))
  if (ws.name !== 'ws' || ws.version !== input.wsVersion)
    fail('Unexpected workspace WebSocket package')
  for (const inside of [
    input.electron,
    input.main,
    input.preload,
    input.web,
    input.server,
    input.icons,
    input.migrations,
    input.ws,
  ]) {
    if (output === inside || output.startsWith(inside + '/'))
      fail('Output must be outside every stage input')
  }
  await mkdir(output, { mode: 0o700 }) // Must not overwrite an existing (even empty) folder.
  const names = new Set()
  let total = 0
  async function put(source, target, executable = false) {
    const s = await sourceFile(source)
    if (names.has(target) || names.size >= 4096 || (total += s.size) > 1536 * 1024 * 1024)
      fail('Invalid or excessive package payload')
    names.add(target)
    const dest = join(output, target)
    await mkdir(dirname(dest), { recursive: true, mode: 0o755 })
    await copyFile(source, dest, constants.COPYFILE_EXCL)
    await chmod(dest, executable ? 0o755 : 0o644)
  }
  async function walk(base, inspect, prefix = '') {
    const dir = prefix ? join(base, prefix) : base
    if ((await realpath(dir)) !== dir || !(await lstat(dir)).isDirectory())
      fail('Unexpected source directory')
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!basic.test(entry.name) || entry.name === '.' || entry.name === '..')
        fail('Unexpected input name')
      const rel = prefix ? prefix + '/' + entry.name : entry.name
      if (entry.isSymbolicLink()) fail('Symlink in build input')
      const action = inspect(rel, entry.isDirectory())
      if (action === 'skip') continue
      if (entry.isDirectory() && action === 'dir') await walk(base, inspect, rel)
      else if (entry.isFile() && action && typeof action === 'object')
        await put(join(base, rel), action.to, action.exe)
      else fail('Unexpected build input; review the package file layout')
    }
  }
  const group =
    (dest, dirs, accept, skips = new Set()) =>
    (rel, directory) => {
      if (skips.has(rel)) return 'skip'
      return directory
        ? dirs.test(rel)
          ? 'dir'
          : null
        : accept(rel)
          ? { to: dest + '/' + rel }
          : null
    }
  await walk(input.electron, (rel, directory) => {
    if (ignoreElectron.has(rel)) return 'skip'
    if (directory) return rel === 'locales' || rel === 'resources' ? 'dir' : null
    return electronFile(rel)
      ? { to: rel === 'electron' ? 'Braskit' : rel, exe: rel === 'chrome_crashpad_handler' }
      : null
  })
  const r = 'resources/'
  await walk(input.main, group(r + 'app/out/main', /^chunks$/, mainFile))
  await walk(input.preload, group(r + 'app/out/preload', /^$/, preloadFile))
  for (const file of ['icon.ico', 'icon.png'])
    await put(join(input.icons, file), r + 'app/resources/' + file)
  await walk(input.web, group(r + 'web', /^assets$/, webFile))
  await walk(input.server, group(r + 'server', /^(?:chunks|\.vite)$/, serverFile))
  await walk(input.migrations, group(r + 'server/migrations', /^$/, sqlFile))
  await walk(input.ws, group(r + 'server/node_modules/ws', /^lib$/, wsFile, wsSkip))
  await put(input.node, r + 'runtime/node', true)
  await put(input.nodeLicense, r + 'runtime/LICENSE')
  await put(input.braskitLicense, 'LICENSE-Braskit')
  for (const required of [
    'Braskit',
    'chrome_crashpad_handler',
    'LICENSE',
    'LICENSES.chromium.html',
    'resources.pak',
    'icudtl.dat',
    'locales/en-US.pak',
    r + 'app/out/main/index.js',
    r + 'app/out/preload/index.cjs',
    r + 'web/index.html',
    r + 'web/popout.html',
    r + 'server/main.mjs',
    r + 'server/.vite/license.md',
    r + 'server/migrations/0001_core.sql',
    r + 'server/node_modules/ws/index.js',
    r + 'server/node_modules/ws/package.json',
    r + 'server/node_modules/ws/LICENSE',
  ]) {
    if (!names.has(required)) fail('Incomplete normal desktop package')
  }
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/.test(input.version))
    fail('Invalid desktop version')
  await writeFile(
    join(output, r + 'app/package.json'),
    JSON.stringify({
      name: 'braskit',
      version: input.version,
      productName: 'Braskit',
      main: 'out/main/index.js',
      type: 'module',
    }) + '\n',
    { flag: 'wx', mode: 0o644 },
  )
  await chmod(join(output, 'Braskit'), 0o755) // Last operation: an incomplete stage is not runnable.
}

async function buildInputs(temp) {
  if (
    process.platform !== 'linux' ||
    process.arch !== 'x64' ||
    process.versions.node !== REQUIRED_NODE ||
    !process.getuid?.() ||
    process.geteuid?.() !== process.getuid() ||
    !process.getgid?.() ||
    process.getegid?.() !== process.getgid()
  )
    fail('Requires the pinned Node version on ordinary Linux x64')
  if ((await readFile(join(root, '.node-version'), 'utf8')).trim() !== REQUIRED_NODE)
    fail('Node pin changed')
  const catalog = await readFile(join(root, 'pnpm-workspace.yaml'), 'utf8')
  if (!/^  electron: 45\.6\.1$/m.test(catalog)) fail('Electron pin changed')
  const wsVersion = /^  ws: (\d+\.\d+\.\d+)$/m.exec(catalog)?.[1]
  if (!wsVersion) fail('Expected an exact ws pin')
  const desktop = join(root, 'apps/desktop'),
    serverPackage = join(root, 'apps/server/package.json')
  const serverRequire = createRequire(serverPackage)
  return {
    node: join(temp, 'node-input/node'),
    nodeLicense: join(temp, 'node-input/LICENSE'),
    electron: join(temp, 'electron-input'),
    main: join(desktop, 'out/main'),
    preload: join(desktop, 'out/preload'),
    icons: join(desktop, 'resources'),
    web: join(root, 'apps/web/dist'),
    server: join(desktop, 'out/server'),
    migrations: join(root, 'apps/server/src/storage/migrations'),
    ws: dirname(await realpath(serverRequire.resolve('ws/package.json'))),
    wsVersion,
    braskitLicense: join(root, 'LICENSE'),
    version: JSON.parse(await readFile(join(desktop, 'package.json'), 'utf8')).version,
  }
}
if (import.meta.main) {
  if (process.argv.length !== 5)
    fail('Usage: stage-linux.mjs NEW_OUTPUT PINNED_NODE_TAR_XZ PINNED_ELECTRON_ZIP')
  if (!safeOutput(process.argv[2])) fail('Choose a new absolute output directory')
  const tmp = await mkdtemp(join(tmpdir(), 'braskit-linux-inputs-'))
  try {
    const inputs = await buildInputs(tmp)
    await promisify(execFile)(
      '/usr/bin/python3',
      [
        '-I',
        '-B',
        join(root, 'apps/desktop/scripts/extract-linux-inputs.py'),
        process.argv[3],
        process.argv[4],
        tmp,
      ],
      { cwd: tmp, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, timeout: 120_000, maxBuffer: 4096 },
    )
    await stageLinux(process.argv[2], inputs)
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}
