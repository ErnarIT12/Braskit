import { execFile } from 'node:child_process'
import { mkdir, chmod, stat, writeFile } from 'node:fs/promises'
import { join, resolve, win32 } from 'node:path'
import { promisify } from 'node:util'
// A full path, because PATH may offer another program first, such as the GNU whoami in Git Bash.
function system32(name: string): string {
  // Empty values are skipped too: they would leave a relative path.
  const windows = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
  return win32.join(windows, 'System32', `${name}.exe`)
}
export function resolveHome(input: {
  flag?: string
  env: Record<string, string | undefined>
  homedir: string
  cwd: string
}): string {
  return resolve(input.cwd, input.flag || input.env.BRASKIT_HOME || join(input.homedir, '.braskit'))
}
// The marker means the directory is already private, so the tools are not run again.
export const HOME_MARKER_FILE = '.braskit-home'
export async function ensurePrivateDir(
  dir: string,
  options: { platform?: NodeJS.Platform; run?(file: string, args: string[]): Promise<string> } = {},
): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if ((options.platform ?? process.platform) !== 'win32') {
    if ((await stat(dir)).mode & 0o077) await chmod(dir, 0o700)
    return
  }
  const marker = join(dir, HOME_MARKER_FILE)
  try {
    await stat(marker)
    return
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }
  const run =
    options.run ??
    (async (file, args) => (await promisify(execFile)(file, args, { windowsHide: true })).stdout)
  const owner = await run(system32('whoami'), ['/user', '/fo', 'csv', '/nh'])
  const sid = /"(S-1-[\d-]+)"\s*$/i.exec(owner)?.[1]
  if (!sid) throw Error('Unable to identify home directory owner')
  await run(system32('icacls'), [
    dir,
    '/inheritance:r',
    '/grant:r',
    '*' + sid + ':(OI)(CI)F',
    '*S-1-5-18:(OI)(CI)F',
  ])
  await writeFile(marker, '')
}
