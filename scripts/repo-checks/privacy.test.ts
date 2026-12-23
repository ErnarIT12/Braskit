import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'vitest'
import { privacyBlockReason, scanPrivacy } from './privacy.ts'

const knownToken = ['gh', 'p_', '0'.repeat(36)].join('')
const privateAddress = 'nonexistent-braskit-privacy-fixture' + '@' + ['gmail', 'com'].join('.')
const pemHeader = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ')
const pemBody = 'A'.repeat(36)

function withRepo(
  run: (
    root: string,
    git: (...args: string[]) => string,
    write: (file: string, text: string | Buffer) => void,
  ) => void,
): void {
  const root = mkdtempSync(join(tmpdir(), 'braskit-privacy-check-'))
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: devNull,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CEILING_DIRECTORIES: dirname(root),
  }
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  const write = (file: string, text: string | Buffer) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  try {
    git('init', '--quiet', '--template=')
    git('config', 'user.name', 'Braskit Fixture')
    git('config', 'user.email', 'braskit-fixture@example.invalid')
    git('config', 'commit.gpgSign', 'false')
    run(root, git, write)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('reports categories only and ignores untracked text', () => {
  withRepo((root, git, write) => {
    write('local/ignored.txt', knownToken)
    write('safe/example.env.txt', 'contact@example.org\n' + pemHeader + '\nnot a key')
    write('kits/.env', knownToken)
    write('settings.txt', knownToken + '\n' + privateAddress + '.\n' + pemHeader + '\n' + pemBody)
    git('add', 'safe/example.env.txt', 'kits/.env', 'settings.txt')
    const reason = privacyBlockReason(root)
    const expected =
      '[privacy] Changes blocked: environment-file=1 private-key=1 known-token=1 consumer-email=1'
    assert(reason === expected, 'Unexpected privacy diagnostic')
    assert(reason !== null)
    assert(!reason.includes(knownToken) && !reason.includes(privateAddress))
    assert(!reason.includes('settings.txt') && !reason.includes('kits/.env'))
  })
})

test('reads the index and detects additions only, including more copies of an old line', () => {
  withRepo((root, git, write) => {
    write('settings.txt', 'old\n' + privateAddress + '\n')
    git('add', 'settings.txt')
    git('commit', '--quiet', '-m', 'synthetic baseline')
    write('settings.txt', privateAddress + '\nnew\n')
    git('add', 'settings.txt')
    write('settings.txt', knownToken)
    assert.equal(privacyBlockReason(root), null)
    write('settings.txt', privateAddress + '\n' + privateAddress + '\n')
    git('add', 'settings.txt')
    write('settings.txt', 'clean working tree copy')
    assert.equal(scanPrivacy(root)['consumer-email'], 1)
  })
})

test('compares exact base and committed HEAD, not the local index', () => {
  withRepo((root, git, write) => {
    write('README.md', 'safe')
    git('add', 'README.md')
    git('commit', '--quiet', '-m', 'synthetic baseline')
    const base = git('rev-parse', 'HEAD')
    write('README.md', 'safe\n' + knownToken)
    git('add', 'README.md')
    git('commit', '--quiet', '-m', 'synthetic change')
    write('README.md', 'safe after')
    git('add', 'README.md')
    assert.equal(privacyBlockReason(root), null)
    assert.equal(privacyBlockReason(root, base), '[privacy] Changes blocked: known-token=1')
    assert.match(privacyBlockReason(root, 'HEAD') ?? '', /^\[privacy\] Check incomplete/)
  })
})

test('ignores local environment files but rechecks additions and renamed templates', () => {
  withRepo((root, git, write) => {
    const ignore = readFileSync(new URL('../../.gitignore', import.meta.url))
    write('.gitignore', ignore)
    write('app/.env.local', knownToken)
    write('app/.env.example', 'REVIEW_KEY=<replace-me>')
    assert.equal(git('check-ignore', 'app/.env.local'), 'app/.env.local')
    git('add', '.gitignore', 'app/.env.example')
    git('commit', '--quiet', '-m', 'synthetic baseline')
    assert.equal(privacyBlockReason(root), null)
    git('mv', 'app/.env.example', 'app/settings.txt')
    git('mv', '-f', 'app/settings.txt', 'app/.env.review')
    assert.equal(privacyBlockReason(root), '[privacy] Changes blocked: environment-file=1')
  })
})

test('blocks a newly populated key even when the bare heading was already present', () => {
  withRepo((root, git, write) => {
    write('notes.md', pemHeader + '\nexample placeholder')
    git('add', 'notes.md')
    assert.equal(privacyBlockReason(root), null)
    git('commit', '--quiet', '-m', 'synthetic baseline')
    write('notes.md', pemHeader + '\n' + pemBody)
    git('add', 'notes.md')
    assert.equal(privacyBlockReason(root), '[privacy] Changes blocked: private-key=1')
  })
})

test('recognizes an escaped key without treating a documentation marker as a credential', () => {
  withRepo((root, git, write) => {
    write('settings.ts', 'const sample = "' + pemHeader + '\\n' + pemBody + '"')
    git('add', 'settings.ts')
    assert.equal(scanPrivacy(root)['private-key'], 1)
  })
})

test('fails closed when repository data is unavailable or above the byte budget', () => {
  withRepo((root, git, write) => {
    write('binary.bin', Buffer.from([0, 255, 2]))
    git('add', 'binary.bin')
    assert.equal(privacyBlockReason(root), null)
    write('too-large.txt', Buffer.alloc(2 * 1024 * 1024 + 1))
    git('add', 'too-large.txt')
    assert.match(privacyBlockReason(root) ?? '', /^\[privacy\] Check incomplete/)
    assert.match(
      privacyBlockReason(join(root, 'no-directory')) ?? '',
      /^\[privacy\] Check incomplete/,
    )
  })
})

test('accepts a real local linked worktree but rejects a borrowed or CI pointer', () => {
  withRepo((root, git, write) => {
    write('README.md', 'safe')
    git('add', 'README.md')
    git('commit', '--quiet', '-m', 'synthetic baseline')
    const base = git('rev-parse', 'HEAD')
    const linked = join(root, 'verified-linked')
    git('worktree', 'add', '--quiet', '--detach', linked)
    write('verified-linked/README.md', knownToken)
    git('-C', linked, 'add', 'README.md')
    assert.equal(privacyBlockReason(linked), '[privacy] Changes blocked: known-token=1')
    assert.match(privacyBlockReason(linked, base) ?? '', /^\[privacy\] Check incomplete/)

    const linkedMeta = git('-C', linked, 'rev-parse', '--path-format=absolute', '--git-dir')
    writeFileSync(join(linkedMeta, 'config.worktree'), '[core]\n\tfilemode = false\n')
    assert.match(privacyBlockReason(linked) ?? '', /^\[privacy\] Check incomplete/)

    write('unverified/.git', readFileSync(join(linked, '.git')))
    assert.match(
      privacyBlockReason(join(root, 'unverified')) ?? '',
      /^\[privacy\] Check incomplete/,
    )
  })
})

test('allows inactive checkout worktree config without opening it', () => {
  withRepo((root, git, write) => {
    write('README.md', 'safe')
    git('add', 'README.md')
    git('commit', '--quiet', '-m', 'synthetic baseline')
    const base = git('rev-parse', 'HEAD')
    write('README.md', 'safe\nsynthetic change')
    git('add', 'README.md')
    git('commit', '--quiet', '-m', 'synthetic change')

    git('sparse-checkout', 'disable')
    git('config', '--local', '--unset-all', 'extensions.worktreeConfig')
    const config = join(root, '.git', 'config.worktree')
    assert(lstatSync(config).isFile())
    // The original file is still present. Invalid syntax proves that Git does not parse it.
    write('.git/config.worktree', '[invalid synthetic config\n')
    assert.equal(privacyBlockReason(root, base), null)

    write('.git/config.worktree', '[core]\n\tfilemode = false\n')
    git('config', '--local', 'extensions.worktreeConfig', 'true')
    assert.match(privacyBlockReason(root, base) ?? '', /^\[privacy\] Check incomplete/)
    git('config', '--local', '--unset-all', 'extensions.worktreeConfig')

    write('.git/config.worktree', Buffer.alloc(64 * 1024 + 1))
    assert.match(privacyBlockReason(root, base) ?? '', /^\[privacy\] Check incomplete/)
    rmSync(config)
    mkdirSync(config)
    assert.match(privacyBlockReason(root, base) ?? '', /^\[privacy\] Check incomplete/)
  })
})

test('rejects alternate object storage and config includes before reading tracked blobs', () => {
  withRepo((root, git, write) => {
    write('README.md', 'safe')
    git('add', 'README.md')
    write('include.fixture', '[core]\n\tfilemode = false\n')
    git('config', 'include.path', join(root, 'include.fixture'))
    assert.match(privacyBlockReason(root) ?? '', /^\[privacy\] Check incomplete/)
    git('config', '--unset', 'include.path')
    assert.equal(privacyBlockReason(root), null)
    write('.git/objects/info/alternates', join(root, 'missing-fixture') + '\n')
    assert.match(privacyBlockReason(root) ?? '', /^\[privacy\] Check incomplete/)
  })
})

test('rejects a configured order file even for a raw diff', () => {
  withRepo((root, git, write) => {
    write('README.md', 'safe')
    git('add', 'README.md')
    write('order.fixture', '*.md\n')
    git('config', 'DiFf.OrDeRFiLe', join(root, 'order.fixture'))
    assert.match(privacyBlockReason(root) ?? '', /^\[privacy\] Check incomplete/)
    git('config', '--unset', 'diff.orderFile')
    assert.equal(privacyBlockReason(root), null)
  })
})

test('does not follow symlinked Git metadata', () => {
  if (process.platform === 'win32') return
  withRepo((root, git, write) => {
    write('README.md', 'safe')
    git('add', 'README.md')
    write('other.fixture', 'inert local metadata fixture')
    symlinkSync(join(root, 'other.fixture'), join(root, '.git/objects/info/fixture-symlink'))
    assert.match(privacyBlockReason(root) ?? '', /^\[privacy\] Check incomplete/)
    rmSync(join(root, '.git/objects/info/fixture-symlink'))
    symlinkSync(join(root, 'other.fixture'), join(root, '.git/config.worktree'))
    assert.match(privacyBlockReason(root) ?? '', /^\[privacy\] Check incomplete/)
  })
})
