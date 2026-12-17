import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import metadata from '../package.json' with { type: 'json' }

const version = '26.13.0'
const nodeSha256 = 'dcc60d59a0746999f99064a01c020445d54d84228c691cdbf25b49ac3b59150a'
const archiveStem = `node-v${version}-win-x64`
const input = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))

async function stageNode(runtime: string) {
  const temporary = await mkdtemp(join(tmpdir(), 'braskit-node-'))
  try {
    const archive = join(temporary, archiveStem + '.zip')
    const response = await fetch(`https://nodejs.org/dist/v${version}/${archiveStem}.zip`, {
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok) throw new Error('Could not download the pinned Node.js archive')
    const bytes = Buffer.from(await response.arrayBuffer())
    if (createHash('sha256').update(bytes).digest('hex') !== nodeSha256)
      throw new Error('Unexpected SHA-256 for the pinned Node.js archive')
    await writeFile(archive, bytes)
    // Build-time extraction of a verified archive only. No shell or runtime dependency on tar.
    const systemRoot = process.env.SystemRoot
    if (!systemRoot || !isAbsolute(systemRoot)) throw new Error('Windows SystemRoot is required')
    execFileSync(join(systemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', temporary], {
      shell: false,
      timeout: 30_000,
    })
    const extracted = join(temporary, archiveStem)
    await mkdir(runtime)
    await cp(join(extracted, 'node.exe'), join(runtime, 'node.exe'))
    await cp(join(extracted, 'LICENSE'), join(runtime, 'LICENSE'))
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

async function stage(output: string) {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('Staging requires a Windows x64 build host')
  if (!isAbsolute(output)) throw new Error('Choose an absolute staging path that does not exist')
  if ((await readFile(input('../../../.node-version'), 'utf8')).trim() !== version)
    throw new Error('Update the pinned Node.js archive and digest to match .node-version')
  const electron: unknown = createRequire(import.meta.url)('electron')
  if (typeof electron !== 'string' || !isAbsolute(electron))
    throw new Error('Install the workspace’s pinned Electron before staging')

  // Refuse an existing directory so an old package cannot supply missing assets.
  await mkdir(output)
  try {
    const electronDist = dirname(electron)
    for (const name of await readdir(electronDist)) {
      await cp(join(electronDist, name), join(output, name), {
        recursive: true,
        force: false,
        errorOnExist: true,
      })
    }
    await rename(join(output, 'electron.exe'), join(output, 'Braskit.exe'))
    const resources = join(output, 'resources')
    await rm(join(resources, 'default_app.asar'), { force: true })

    const desktop = join(resources, 'app')
    await mkdir(desktop)
    await writeFile(
      join(desktop, 'package.json'),
      JSON.stringify({
        name: 'braskit',
        productName: 'Braskit',
        version: metadata.version,
        main: 'out/main/index.js',
        type: 'module',
      }),
    )
    await cp(input('../out/main/'), join(desktop, 'out', 'main'), { recursive: true })
    await cp(input('../out/preload/'), join(desktop, 'out', 'preload'), { recursive: true })
    await cp(input('../resources/'), join(desktop, 'resources'), { recursive: true })
    await cp(input('../../web/dist/'), join(resources, 'web'), { recursive: true })

    const server = join(resources, 'server')
    await cp(input('../out/server/'), server, { recursive: true })
    await cp(input('../../server/src/storage/migrations/'), join(server, 'migrations'), {
      recursive: true,
    })
    const serverRequire = createRequire(new URL('../../server/package.json', import.meta.url))
    await cp(
      dirname(serverRequire.resolve('ws/package.json')),
      join(server, 'node_modules', 'ws'),
      {
        recursive: true,
      },
    )
    await stageNode(join(resources, 'runtime'))
    await cp(input('../../../LICENSE'), join(output, 'LICENSE-Braskit'))
  } catch (error) {
    await rm(output, { recursive: true, force: true, maxRetries: 5 })
    throw error
  }
}

await stage(process.argv[2] ?? '')
