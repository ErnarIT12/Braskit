import { spawn } from 'node:child_process'
import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join, relative, sep } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { AgentProvider, AgentTurn } from './provider.ts'

const TIMEOUT_MS = 120_000
const MAX_REPLY_BYTES = 200_000
// Pass the prompt verbatim on stdin. No RPC field is ever interpreted as a CLI option.
const args = [
  '-a',
  'never',
  'exec',
  '--sandbox',
  'read-only',
  '--ephemeral',
  '--ignore-user-config',
  '--disable',
  'hooks',
  '--disable',
  'plugins',
  '--disable',
  'apps',
  '-c',
  'mcp_servers={}',
  '-c',
  'web_search="disabled"',
  '--color',
  'never',
  '-',
] as const

function outsideProject(root: string, path: string): boolean {
  const rel = relative(root, path)
  return isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)
}

// Resolve before launching. On Windows, a bare command can select an executable in the
// project itself. Never launch a .cmd shim, a package manager's local .bin or a relative PATH.
function findCodex(root: string) {
  const dirs: string[] = []
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir) || /[\\/]node_modules[\\/]\.bin[\\/]?$/i.test(dir)) continue
    try {
      const path = realpathSync(dir)
      if (outsideProject(root, path)) dirs.push(path)
    } catch {
      // A stale PATH entry is not an error if a later one contains the CLI.
    }
  }
  const windows = process.platform === 'win32'
  const names = [windows ? 'codex.exe' : 'codex']
  if (windows && (process.arch === 'x64' || process.arch === 'arm64')) {
    const target = process.arch === 'x64' ? 'x86_64-pc-windows-msvc' : 'aarch64-pc-windows-msvc'
    const vendor = join('vendor', target, 'codex', 'codex.exe')
    const pkg = '@openai/codex-win32-' + process.arch
    names.push(
      join('node_modules', '@openai/codex', 'node_modules', pkg, vendor),
      join('node_modules', pkg, vendor),
    )
  }
  for (const dir of dirs) {
    for (const name of names) {
      try {
        const file = realpathSync(join(dir, name))
        if (!outsideProject(root, file) || !statSync(file).isFile()) continue
        accessSync(file, constants.X_OK)
        return { file, path: dirs.join(delimiter) }
      } catch {
        // Not installed in this directory.
      }
    }
  }
  throw new Error('Codex CLI is not installed')
}

type ProcessHandle = {
  stdin: Writable
  stdout: Readable
  on(event: 'error', listener: () => void): void
  once(event: 'close', listener: (code: number | null) => void): void
  stop(): void
}
type Launch = (cwd: string, argv: readonly string[]) => ProcessHandle

function launch(cwd: string, argv: readonly string[]): ProcessHandle {
  if (!isAbsolute(cwd)) throw new Error('Expected an absolute project path')
  const root = realpathSync(cwd)
  const { file, path } = findCodex(root)
  // Use the local CLI login, not arbitrary keys, preload flags or tokens inherited by the IDE.
  const env: NodeJS.ProcessEnv = { PATH: path }
  for (const key of [
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'SYSTEMROOT',
    'TEMP',
    'TMP',
    'TMPDIR',
    'LANG',
    'CODEX_HOME',
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  const grouped = process.platform !== 'win32'
  const child = spawn(file, argv, {
    cwd: root,
    env,
    shell: false,
    windowsHide: true,
    detached: grouped,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    on: (_, listener) => child.on('error', listener),
    once: (_, listener) => child.once('close', listener),
    stop() {
      if (grouped && child.pid !== undefined) {
        try {
          // The npm launcher may have started a native CLI child in its process group.
          process.kill(-child.pid, 'SIGKILL')
          return
        } catch {
          // Already reaped, or the group is unavailable. Try the direct child below.
        }
      }
      child.kill('SIGKILL')
    },
  }
}

function run(turn: AgentTurn, start: Launch): Promise<string> {
  return new Promise((resolve, reject) => {
    const { signal } = turn
    if (signal.aborted) return reject(new Error('Codex turn cancelled'))
    let child: ProcessHandle
    try {
      child = start(turn.cwd, args)
    } catch {
      reject(new Error('Codex CLI is unavailable'))
      return
    }
    const chunks: Buffer[] = []
    let bytes = 0
    let settled = false
    const timeout = setTimeout(() => fail('Codex turn timed out'), TIMEOUT_MS)
    function cancel() {
      fail('Codex turn cancelled')
    }
    function cleanup() {
      settled = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
    }
    function fail(message = 'Codex turn failed') {
      if (settled) return
      cleanup()
      reject(new Error(message))
      child.stdin.destroy()
      child.stdout.destroy()
      child.stop()
    }
    // Never propagate stderr, the prompt, a local path or a native process error.
    child.on('error', () => fail())
    child.stdin.on('error', () => fail())
    child.stdout.on('error', () => fail())
    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) return
      bytes += chunk.byteLength
      if (bytes > MAX_REPLY_BYTES) return fail('Codex reply is too large')
      chunks.push(chunk)
    })
    child.once('close', (code) => {
      if (settled) return
      cleanup()
      const reply = Buffer.concat(chunks).toString('utf8').trim()
      if (code !== 0 || !reply) reject(new Error('Codex turn failed'))
      else resolve(reply)
    })
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
    else child.stdin.end(turn.text)
  })
}

export function createCodexProvider(start: Launch = launch): AgentProvider {
  return { id: 'codex', run: (turn) => run(turn, start) }
}
