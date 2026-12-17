import { execFile } from 'node:child_process'
import { constants, type Stats } from 'node:fs'
import { lstat, open, opendir, realpath, statfs } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { STAGED_DIFF_MAX_BYTES } from '@braskit/contracts'

const executable = '/usr/bin/git'
const trustedDirs = ['/', '/usr', '/usr/bin']
const nullFile = '/dev/null'
const localFileSystems = new Set([0xef53, 0x58465342, 0x9123683e, 0x01021994, 0x794c7630])
const run = promisify(execFile)
const validPath = (path: string) => isAbsolute(path) && !/[\r\n\0]/.test(path)

export class WorktreeError extends Error {
  readonly reason: 'git_unavailable' | 'invalid_worktree' | 'diff_unavailable'
  constructor(reason: WorktreeError['reason']) {
    super(reason)
    this.reason = reason
  }
}

async function local(path: string): Promise<boolean> {
  return localFileSystems.has((await statfs(path)).type)
}

// Linux only. Windows stat mode/uid is not ACL verification; there is no PATH fallback.
function effectiveOwner() {
  const effective = process.geteuid?.()
  return effective !== undefined && effective !== 0 && effective === process.getuid?.()
    ? effective
    : null
}

function exclusivelyOwned(info: Stats, owner: number) {
  return info.uid === owner && (info.mode & 0o022) === 0
}

export async function trustedGit(): Promise<boolean> {
  if (process.platform !== 'linux' || effectiveOwner() === null) return false
  try {
    if ((await realpath(executable)) !== executable) return false
    for (const path of [...trustedDirs, executable]) {
      const info = await lstat(path)
      const type = path === executable ? info.isFile() : info.isDirectory()
      if (!type || info.uid !== 0 || (info.mode & 0o022) !== 0 || !(await local(path))) return false
      if (
        path === executable &&
        ((info.mode & 0o111) === 0 || (info.mode & 0o6000) !== 0 || info.nlink !== 1)
      )
        return false
    }
    return true
  } catch {
    return false
  }
}

const env = {
  LANG: 'C',
  PATH: nullFile,
  GIT_EXEC_PATH: nullFile,
  LC_ALL: 'C',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: nullFile,
  GIT_NO_LAZY_FETCH: '1',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_ALLOW_PROTOCOL: '',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ATTR_NOSYSTEM: '1',
  GIT_ATTR_SOURCE: 'HEAD',
}

async function git(args: string[], maxBuffer: number): Promise<string> {
  if (!(await trustedGit())) throw new WorktreeError('git_unavailable')
  // Never inherit PATH, ambient credentials, Git overrides, loaders, or a repository CWD.
  const { stdout } = await run(
    executable,
    [
      '--no-pager',
      '--no-optional-locks',
      '--no-lazy-fetch',
      '--no-replace-objects',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.attributesFile=/dev/null',
      '-c',
      'protocol.allow=never',
      ...args,
    ],
    {
      cwd: dirname(executable),
      env,
      shell: false,
      timeout: 2_500,
      killSignal: 'SIGKILL',
      maxBuffer,
      encoding: 'utf8',
    },
  )
  return stdout
}

function invalid(): never {
  throw new WorktreeError('invalid_worktree')
}

async function canonical(path: string): Promise<string> {
  if (!validPath(path)) invalid()
  const absolute = await realpath(path)
  if (!validPath(absolute) || !(await local(absolute))) invalid()
  return absolute
}

async function verifiedRoot(path: string, owner: number) {
  const root = await canonical(path)
  const info = await lstat(root)
  if (!info.isDirectory() || !exclusivelyOwned(info, owner)) invalid()
  // A root-owned sticky directory such as /tmp cannot replace a child owned by this
  // user or root. Other writable ancestors would make the entire checkout replaceable.
  for (let parent = dirname(root); ; parent = dirname(parent)) {
    const directory = await lstat(parent)
    const stickyRoot = directory.uid === 0 && (directory.mode & 0o1000) !== 0
    if (
      !directory.isDirectory() ||
      (directory.uid !== 0 && directory.uid !== owner) ||
      ((directory.mode & 0o022) !== 0 && !stickyRoot) ||
      !(await local(parent))
    )
      invalid()
    if (dirname(parent) === parent) break
  }
  return root
}

async function metadataLine(path: string, owner: number): Promise<string> {
  const before = await lstat(path)
  if (!before.isFile() || !exclusivelyOwned(before, owner) || !(await local(path))) invalid()
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || !exclusivelyOwned(info, owner) || info.nlink !== 1 || info.size > 4096)
      invalid()
    const bytes = Buffer.alloc(4097)
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    if (bytesRead !== info.size) invalid()
    const line = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead))
    const clean = line.replace(/\r?\n$/, '')
    if (!clean || /[\r\n\0]/.test(clean)) invalid()
    return clean
  } finally {
    await file.close()
  }
}

async function checkMetadata(root: string, owner: number) {
  let remaining = 10_000
  const expires = Date.now() + 3_000
  async function visit(path: string, depth: number) {
    if (depth > 12 || !(await local(path)) || !exclusivelyOwned(await lstat(path), owner)) invalid()
    for await (const entry of await opendir(path)) {
      const child = join(path, entry.name)
      if (--remaining < 0 || Date.now() > expires) invalid()
      const info = await lstat(child)
      if (!exclusivelyOwned(info, owner) || (!info.isDirectory() && !info.isFile())) invalid()
      if (info.isFile() && info.nlink !== 1) invalid()
      if (!(await local(child))) invalid()
      if (info.isDirectory()) await visit(child, depth + 1)
    }
  }
  await visit(root, 0)
  for (const name of ['alternates', 'http-alternates']) {
    const info = await lstat(join(root, 'objects', 'info', name)).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
      throw error
    })
    if (info) invalid()
  }
  // Read local config without following includes, and reject extensions/partial clones
  // rather than adding format-specific behavior. Never use or expose config values.
  const configPath = join(root, 'config')
  const info = await lstat(configPath)
  if (!info.isFile() || info.size > 32_768) invalid()
  const config = await git(
    ['config', '--no-includes', '--file', configPath, '--null', '--list'],
    32_768,
  )
  for (const entry of config.split('\0')) {
    const key = (entry.split('\n', 1)[0] ?? '').toLowerCase()
    if (
      key.startsWith('include.') ||
      key.startsWith('includeif.') ||
      key.startsWith('extensions.') ||
      /^remote\..+\.(promisor|partialclonefilter)$/.test(key) ||
      key === 'core.worktree'
    )
      invalid()
  }
}

export type LinkedWorktree = { path: string; gitDir: string }

export async function verifyLinkedWorktree(
  registeredParent: string,
  requestedPath: string,
): Promise<LinkedWorktree> {
  const owner = effectiveOwner()
  if (owner === null || !(await trustedGit())) throw new WorktreeError('git_unavailable')
  try {
    const parent = await verifiedRoot(registeredParent, owner)
    const path = await verifiedRoot(requestedPath, owner)
    if (parent !== registeredParent || path === parent) invalid()
    if (!(await lstat(path)).isDirectory()) invalid()

    const common = join(parent, '.git')
    if (!(await lstat(common)).isDirectory() || (await canonical(common)) !== common) invalid()
    const gitFile = join(path, '.git')
    const link = await metadataLine(gitFile, owner)
    if (!link.startsWith('gitdir: ')) invalid()
    const pointer = resolve(path, link.slice('gitdir: '.length))
    const gitDir = await canonical(pointer)
    if (gitDir !== pointer || dirname(gitDir) !== join(common, 'worktrees')) invalid()
    if (!(await lstat(gitDir)).isDirectory()) invalid()
    if ((await metadataLine(join(gitDir, 'commondir'), owner)) !== '../..') invalid()
    const backlink = await metadataLine(join(gitDir, 'gitdir'), owner)
    if (!isAbsolute(backlink) || (await canonical(backlink)) !== gitFile) invalid()

    await checkMetadata(common, owner)
    return { path, gitDir }
  } catch (error) {
    if (error instanceof WorktreeError) throw error
    return invalid()
  }
}

export async function stagedDiff(worktree: LinkedWorktree): Promise<string> {
  try {
    const text = await git(
      [
        '--git-dir=' + worktree.gitDir,
        '--work-tree=' + worktree.path,
        'diff',
        '--cached',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '--no-relative',
        // Git documents this literal as cancelling a repository's diff.orderFile.
        '-O/dev/null',
        '--no-color',
        '--ignore-submodules=all',
        'HEAD',
        '--',
      ],
      STAGED_DIFF_MAX_BYTES,
    )
    return text
  } catch (error) {
    if (error instanceof WorktreeError) throw error
    throw new WorktreeError('diff_unavailable')
  }
}
