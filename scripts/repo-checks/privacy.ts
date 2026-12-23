import { spawnSync } from 'node:child_process'
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  opendirSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { devNull } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const MAX_CHANGES = 256
const MAX_BLOB = 2 * 1024 * 1024
const MAX_TOTAL = 12 * 1024 * 1024
const HEX = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const ZERO = /^0+$/
const RAW = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]+) ([0-9a-f]+) ([AMT])$/
const REGULAR = /^100(?:644|755)$/
const ENV_FILE = /(?:^|\/)\.env(?:\.[^/]*)?$/i
const TEMPLATE = /(?:^|\/)\.env\.example$/
const TOKENS = [
  /\bgh[pousr]_[A-Za-z0-9]{36}(?![A-Za-z0-9_])/,
  /\bgithub_pat_[A-Za-z0-9_]{60,255}(?![A-Za-z0-9_])/,
  /\bsk-(?:proj-|svcacct-)[A-Za-z0-9_-]{32,255}(?![A-Za-z0-9_-])/,
  /\bsk-[A-Za-z0-9]{48}(?![A-Za-z0-9_-])/,
]
const CONSUMER_EMAIL =
  /(?<![A-Za-z0-9._+%-])[A-Za-z0-9._+%-]{1,64}@(?:gmail\.com|googlemail\.com|outlook\.com|hotmail\.com|live\.com|icloud\.com|me\.com|yahoo\.com|proton\.me|protonmail\.com)(?![A-Za-z0-9-]|\.[A-Za-z0-9])/i
const KEY_HEADER = /^\s*-----BEGIN (?:[A-Z0-9]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----\s*$/
const INLINE_KEY = /-----BEGIN (?:[A-Z0-9]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----\\n[A-Za-z0-9+/]{32}/
const KEY_PAYLOAD = /^\s*[A-Za-z0-9+/]{32,256}={0,2}\s*$/
const decoder = new TextDecoder('utf-8', { fatal: true })

type Counts = {
  'environment-file': number
  'private-key': number
  'known-token': number
  'consumer-email': number
}

function requireScan(condition: unknown): asserts condition {
  if (!condition) throw new Error('Privacy scan incomplete')
}

function inside(root: string, target: string): boolean {
  const path = relative(root, target)
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}

const MAX_METADATA_ENTRIES = 30_000
const MAX_METADATA_DEPTH = 16
const CONFIG_LIMIT = 64 * 1024
const POINTER_LIMIT = 4096
const FORBIDDEN_METADATA = [
  'commondir',
  'objects/info/alternates',
  'objects/info/http-alternates',
  'info/grafts',
]

function localAbsolute(path: string): boolean {
  return process.platform === 'win32' ? /^[a-z]:[\\/](?![\\/])/i.test(path) : isAbsolute(path)
}

function isMissing(path: string): boolean {
  try {
    lstatSync(path)
    return false
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return true
    throw error
  }
}

function requireDirectory(path: string): void {
  requireScan(lstatSync(path).isDirectory() && relative(path, realpathSync(path)) === '')
}

function requireSmallFile(path: string, maxSize: number): void {
  const stat = lstatSync(path)
  requireScan(stat.isFile() && stat.size <= maxSize)
}

function hasAsciiControl(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function readPointer(path: string): string {
  requireSmallFile(path, POINTER_LIMIT)
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = fstatSync(fd)
    requireScan(info.isFile() && info.size <= POINTER_LIMIT)
    const bytes = Buffer.alloc(POINTER_LIMIT + 1)
    const count = readSync(fd, bytes, 0, bytes.length, null)
    requireScan(count === info.size && count <= POINTER_LIMIT)
    const text = decoder.decode(bytes.subarray(0, count))
    requireScan(text.endsWith('\n') && !hasAsciiControl(text.slice(0, -1)))
    return text.slice(0, -1)
  } finally {
    closeSync(fd)
  }
}

type Metadata = { gitDir: string; common: string }

function metadataLocation(root: string, allowLinked: boolean): Metadata {
  const dotGit = join(root, '.git')
  const entry = lstatSync(dotGit)
  if (entry.isDirectory()) return { gitDir: dotGit, common: dotGit }
  requireScan(allowLinked && entry.isFile())
  const pointer = readPointer(dotGit)
  requireScan(pointer.startsWith('gitdir: ') && pointer.length > 8)
  const gitDir = resolve(root, pointer.slice(8))
  const worktrees = dirname(gitDir)
  const common = dirname(worktrees)
  requireScan(localAbsolute(gitDir) && basename(common) === '.git')
  requireScan(basename(worktrees) === 'worktrees')
  requireDirectory(common)
  requireDirectory(worktrees)
  requireDirectory(gitDir)
  // A forged pointer may name a different checkout. Read only the bounded backlinks first.
  requireScan(readPointer(join(gitDir, 'commondir')) === '../..')
  const backlink = readPointer(join(gitDir, 'gitdir'))
  requireScan(relative(dotGit, resolve(gitDir, backlink)) === '')
  return { gitDir, common }
}

function validateMetadata({ gitDir, common }: Metadata): void {
  requireDirectory(common)
  requireDirectory(join(common, 'objects'))
  const skip = [join(common, 'modules'), join(common, 'worktrees')]
  const pending = [{ path: common, depth: 0 }]
  if (gitDir !== common) pending.push({ path: gitDir, depth: 0 })
  let visited = 0
  const deadline = performance.now() + 5000
  while (pending.length > 0) {
    const next = pending.pop()
    requireScan(next && next.depth <= MAX_METADATA_DEPTH && performance.now() < deadline)
    const dir = opendirSync(next.path)
    try {
      for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
        requireScan(++visited <= MAX_METADATA_ENTRIES && performance.now() < deadline)
        requireScan(!entry.isSymbolicLink() && (entry.isFile() || entry.isDirectory()))
        if (entry.isDirectory()) {
          const path = join(next.path, entry.name)
          if (!skip.includes(path)) pending.push({ path, depth: next.depth + 1 })
        }
      }
    } finally {
      dir.closeSync()
    }
  }
  for (const path of FORBIDDEN_METADATA) requireScan(isMissing(join(common, path)))
  const worktreeConfig = join(common, 'config.worktree')
  if (gitDir !== common) {
    requireScan(isMissing(worktreeConfig) && isMissing(join(gitDir, 'config.worktree')))
  } else if (!isMissing(worktreeConfig)) {
    // sparse-checkout disable may leave this file behind. gitReader rejects the
    // enabling extension in the common config before any command can load it.
    requireSmallFile(worktreeConfig, CONFIG_LIMIT)
  }
}

function gitPath(root: string): string {
  const windows = process.platform === 'win32'
  for (const entry of (process.env.PATH ?? '').split(delimiter)) {
    const path = entry.replace(/^"(.*)"$/, '$1')
    if (!localAbsolute(path) || inside(root, path)) continue
    try {
      const resolved = realpathSync(join(path, windows ? 'git.exe' : 'git'))
      if (!localAbsolute(resolved) || inside(root, resolved)) continue
      if (!statSync(resolved).isFile()) continue
      accessSync(resolved, constants.X_OK)
      return resolved
    } catch {
      // This PATH entry does not provide a local executable outside the checkout.
    }
  }
  throw new Error('No local Git executable')
}

function gitReader(root: string, metadata: Metadata) {
  const executable = gitPath(root)
  const deadline = performance.now() + 30_000
  const env = {
    PATH: dirname(executable),
    SystemRoot: process.env.SystemRoot,
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CEILING_DIRECTORIES: dirname(root),
    GIT_ALLOW_PROTOCOL: '',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
  }
  function read(dir: string, args: string[], maxBuffer = 1024 * 1024): Buffer {
    const remaining = Math.floor(deadline - performance.now())
    requireScan(remaining > 0)
    const result = spawnSync(
      executable,
      [
        '--no-pager',
        '--no-replace-objects',
        '--git-dir=' + dir,
        '--work-tree=' + root,
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.attributesFile=' + devNull,
        ...args,
      ],
      { cwd: root, env, maxBuffer, timeout: Math.min(remaining, 5000), windowsHide: true },
    )
    // Never surface stderr, errors, arguments, paths, or Git object IDs from this scan.
    requireScan(!result.error && result.status === 0 && Buffer.isBuffer(result.stdout))
    return result.stdout
  }
  const config = join(metadata.common, 'config')
  requireSmallFile(config, CONFIG_LIMIT)
  // Use an absent Git directory while reading only key names. Never load included config.
  const absent = join(metadata.common, '.braskit-config-inspection')
  requireScan(isMissing(absent))
  const args = ['config', '--file', config, '--no-includes', '--name-only', '-z', '--list']
  const keys = decoder.decode(read(absent, args)).split('\0')
  const redirects =
    /^(?:include(?:if)?\.|core\.worktree$|diff\.orderfile$|extensions\.(?:worktreeconfig|refstorage)$)/i
  requireScan(keys.pop() === '' && keys.every((key) => !redirects.test(key)))
  return (args: string[], maxBuffer?: number) => read(metadata.gitDir, args, maxBuffer)
}

function asText(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null
  try {
    return decoder.decode(bytes)
  } catch {
    return null
  }
}

function checkLine(line: string, counts: Counts): void {
  if (TOKENS.some((token) => token.test(line))) counts['known-token']++
  if (CONSUMER_EMAIL.test(line)) counts['consumer-email']++
  if (INLINE_KEY.test(line)) counts['private-key']++
}

function lines(text: string): string[] {
  return text.replace(/\r\n/g, '\n').split('\n')
}

function checkIntroduced(before: string, after: string, counts: Counts): void {
  const old = new Map<string, number>()
  for (const line of lines(before)) old.set(line, (old.get(line) ?? 0) + 1)
  const current = lines(after)
  const introduced = current.map((line) => {
    const remaining = old.get(line) ?? 0
    if (remaining > 0) old.set(line, remaining - 1)
    else checkLine(line, counts)
    return remaining === 0
  })
  for (let i = 0; i < current.length; i++) {
    if (!KEY_HEADER.test(current[i] ?? '')) continue
    for (let j = i + 1; j < Math.min(current.length, i + 5); j++) {
      const line = current[j] ?? ''
      if (!line.trim() || /^(?:Proc-Type|DEK-Info):/.test(line)) continue
      if (KEY_PAYLOAD.test(line) && (introduced[i] || introduced[j])) counts['private-key']++
      break
    }
  }
}

export function scanPrivacy(root: string, base?: string): Counts {
  const checkout = realpathSync(root)
  const metadata = metadataLocation(checkout, base === undefined)
  validateMetadata(metadata)
  const git = gitReader(checkout, metadata)
  requireScan(decoder.decode(git(['rev-parse', '--show-prefix'])) === '\n')
  if (base !== undefined) {
    requireScan(HEX.test(base))
    requireScan(decoder.decode(git(['cat-file', '-t', base])) === 'commit\n')
    git(['merge-base', '--is-ancestor', base, 'HEAD'])
  }
  const records = decoder
    .decode(
      git([
        'diff',
        '--raw',
        '--no-abbrev',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '--ignore-submodules=none',
        '--diff-filter=AMTU',
        '-z',
        ...(base === undefined ? ['--cached'] : [base, 'HEAD']),
        '--',
      ]),
    )
    .split('\0')
  requireScan(records.pop() === '' && records.length % 2 === 0)
  requireScan(records.length / 2 <= MAX_CHANGES)
  let budget = MAX_TOTAL
  function object(oid: string): string | null {
    const sizeText = decoder.decode(git(['cat-file', '-s', oid], 128))
    requireScan(/^\d+\n$/.test(sizeText))
    const size = Number(sizeText)
    requireScan(Number.isSafeInteger(size) && size <= MAX_BLOB && size <= budget)
    const bytes = git(['cat-file', 'blob', oid], Math.max(1, size))
    requireScan(bytes.length === size)
    budget -= size
    return asText(bytes)
  }
  const counts: Counts = {
    'environment-file': 0,
    'private-key': 0,
    'known-token': 0,
    'consumer-email': 0,
  }
  for (let i = 0; i < records.length; i += 2) {
    const match = RAW.exec(records[i] ?? '')
    const path = records[i + 1]
    requireScan(match && path && !hasAsciiControl(path))
    const [, oldMode = '', newMode = '', oldId = '', newId = '', status] = match
    requireScan(HEX.test(oldId) && HEX.test(newId) && oldId.length === newId.length)
    if (status === 'A') checkLine(path, counts)
    if (ENV_FILE.test(path) && !TEMPLATE.test(path)) {
      counts['environment-file']++
      continue
    }
    requireScan(REGULAR.test(newMode) && !ZERO.test(newId))
    requireScan(
      status === 'A'
        ? oldMode === '000000' && ZERO.test(oldId)
        : REGULAR.test(oldMode) && !ZERO.test(oldId),
    )
    const after = object(newId)
    if (after === null) continue
    const previous = status === 'A' ? '' : (object(oldId) ?? '')
    checkIntroduced(previous, after, counts)
  }
  return counts
}

export function privacyBlockReason(root: string, base?: string): string | null {
  try {
    const counts = scanPrivacy(root, base)
    const found = Object.entries(counts).filter(([, count]) => count > 0)
    if (found.length === 0) return null
    const summary = found.map(([rule, count]) => rule + '=' + count).join(' ')
    return '[privacy] Changes blocked: ' + summary
  } catch {
    return '[privacy] Check incomplete. Check Git checkout metadata, base and change size.'
  }
}
