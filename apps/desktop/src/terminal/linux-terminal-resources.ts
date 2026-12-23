import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs'
import { release } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { VerifiedLinuxTerminalFiles } from './linux-terminal-pilot.ts'
import { terminalExpectedManifestSha256 } from './terminal-install-attestation.ts'
import { terminalOrigin, terminalPage } from './terminal-wire.ts'

const sizes = {
  node: 200_000_000,
  supervisor: 1_000_000,
  worker: 500_000,
  preload: 300_000,
  html: 32_000,
  js: 1_500_000,
  css: 100_000,
} as const
const manifestPaths = {
  node: 'runtime/node',
  supervisor: 'terminal/braskit-pty',
  worker: 'terminal/terminal-worker.mjs',
  preload: 'terminal/terminal-preload.cjs',
  html: 'terminal/index.html',
  js: 'terminal/terminal.js',
  css: 'terminal/terminal.css',
} as const
type Resource = keyof typeof manifestPaths

function supportsModernLinux(kernel: string): boolean {
  const version = /^(\d+)\.(\d+)\./.exec(kernel)
  return !!version && (Number(version[1]) > 6 || (version[1] === '6' && Number(version[2]) >= 9))
}

function protectedDirectoryChain(path: string): boolean {
  for (let entry = path; ; entry = dirname(entry)) {
    const info = lstatSync(entry)
    if (!info.isDirectory() || info.uid !== 0 || (info.mode & 0o022) !== 0) return false
    if (entry === dirname(entry)) return true
  }
}

function readProtected(path: string, maximum: number, executable: boolean, load: boolean) {
  if (!protectedDirectoryChain(dirname(path)) || realpathSync(path) !== path)
    throw new Error('Terminal package directory unavailable')
  const handle = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = fstatSync(handle)
    if (
      !info.isFile() ||
      info.uid !== 0 ||
      info.size <= 0 ||
      info.size > maximum ||
      (info.mode & 0o6022) !== 0 ||
      (executable && (info.mode & 0o111) === 0)
    )
      throw new Error('Terminal package file unavailable')
    const collected = load ? Buffer.alloc(info.size) : undefined
    const work = Buffer.alloc(Math.min(info.size, 65_536))
    const digest = createHash('sha256')
    for (let at = 0; at < info.size;) {
      const length = readSync(handle, work, 0, Math.min(work.length, info.size - at), at)
      if (length <= 0) throw new Error('Terminal package file changed')
      digest.update(work.subarray(0, length))
      if (collected) work.copy(collected, at, 0, length)
      at += length
    }
    const final = fstatSync(handle)
    if (
      final.dev !== info.dev ||
      final.ino !== info.ino ||
      final.size !== info.size ||
      final.ctimeMs !== info.ctimeMs ||
      final.mtimeMs !== info.mtimeMs
    )
      throw new Error('Terminal package file changed')
    return { path, digest: digest.digest('hex'), bytes: collected }
  } finally {
    closeSync(handle)
  }
}

// Root-owned, no-symlink, not group/other-writable end-to-end installed paths are a
// prerequisite for later path-based Node/Electron loaders. Hashing precise opened
// descriptors plus the compiled trust anchor does not replace authenticated distribution.
export function prepareLinuxTerminalResources(
  packaged: boolean,
  root: string,
): VerifiedLinuxTerminalFiles | undefined {
  const expected = terminalExpectedManifestSha256
  const uid = process.getuid?.()
  if (
    !packaged ||
    process.platform !== 'linux' ||
    uid === undefined ||
    uid === 0 ||
    !supportsModernLinux(release()) ||
    !expected ||
    !/^[0-9a-f]{64}$/.test(expected)
  )
    return undefined
  try {
    const canonical = resolve(root)
    if (realpathSync(canonical) !== canonical || !protectedDirectoryChain(canonical))
      return undefined
    const marker = readProtected(join(canonical, 'terminal', 'manifest.json'), 2_048, false, true)
    if (marker.digest !== expected || !marker.bytes) return undefined
    const raw: unknown = JSON.parse(marker.bytes.toString('utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
    const manifest = raw as Record<string, unknown>
    if (
      manifest.format !== 'braskit-linux-manual-terminal-1' ||
      Object.keys(manifest).length !== Object.keys(manifestPaths).length + 1
    )
      return undefined

    function verified(role: Resource, load = false) {
      const path = join(canonical, manifestPaths[role])
      const observed = readProtected(
        path,
        sizes[role],
        role === 'node' || role === 'supervisor',
        load,
      )
      if (manifest[role] !== observed.digest) throw new Error('Terminal resource changed')
      return observed
    }

    function asset(role: 'html' | 'js' | 'css') {
      const { bytes } = verified(role, true)
      if (!bytes) throw new Error('Terminal assets unavailable')
      return bytes
    }

    return {
      node: verified('node').path,
      supervisor: verified('supervisor').path,
      worker: verified('worker').path,
      preload: verified('preload').path,
      assets: new Map([
        [terminalPage, asset('html')],
        [terminalOrigin + '/terminal.js', asset('js')],
        [terminalOrigin + '/terminal.css', asset('css')],
      ]),
    }
  } catch {
    return undefined
  }
}
