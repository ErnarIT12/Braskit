import { realpath, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'

const DRIVE = /^[A-Za-z]:[\\/]/
// A server and a share. Device paths such as \\?\C:\ and \\.\pipe\ are not folders to add.
const UNC = /^[\\/]{2}(?![?.][\\/])[^\\/]+[\\/][^\\/]+/
const MAX_NAME_LENGTH = 120

export function classifyProjectPath(
  input: string,
  platform: NodeJS.Platform,
): 'absolute' | 'not_absolute' {
  const absolute =
    platform === 'win32' ? DRIVE.test(input) || UNC.test(input) : input.startsWith('/')
  return absolute ? 'absolute' : 'not_absolute'
}

export type ResolvedProjectPath =
  | { ok: true; path: string; pathKey: string; name: string }
  | {
      ok: false
      code: 'not_absolute' | 'not_found' | 'not_directory' | 'not_accessible'
      message: string
    }

function failure(error: unknown): ResolvedProjectPath {
  const code =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'unknown error'
  return code === 'ENOENT' || code === 'ENOTDIR'
    ? { ok: false, code: 'not_found', message: 'Folder not found' }
    : { ok: false, code: 'not_accessible', message: `Folder is not accessible (${code})` }
}

// Fits the project name schema without splitting a surrogate pair.
function toName(text: string): string {
  const name = text.trim()
  if (name.length <= MAX_NAME_LENGTH) return name
  const end = /[\uD800-\uDBFF]/.test(name.charAt(MAX_NAME_LENGTH - 1))
    ? MAX_NAME_LENGTH - 1
    : MAX_NAME_LENGTH
  return name.slice(0, end).trimEnd()
}

export async function resolveProjectPath(
  input: string,
  options: { platform?: NodeJS.Platform } = {},
): Promise<ResolvedProjectPath> {
  const platform = options.platform ?? process.platform
  if (classifyProjectPath(input, platform) === 'not_absolute')
    return { ok: false, code: 'not_absolute', message: 'Folder path must be absolute' }
  const paths = platform === 'win32' ? win32 : posix
  const separators = platform === 'win32' ? /[\\/]+$/ : /\/+$/
  let path: string
  try {
    // Follows links and junctions and, on Windows, restores the casing on disk.
    path = await realpath(input)
    if (!(await stat(path)).isDirectory())
      return { ok: false, code: 'not_directory', message: 'Path is not a folder' }
  } catch (error) {
    return failure(error)
  }
  if (path !== paths.parse(path).root) path = path.replace(separators, '')
  return {
    ok: true,
    path,
    pathKey: platform === 'win32' || platform === 'darwin' ? path.toLowerCase() : path,
    // A root has no base name: a drive is named after its letter, "/" after its path.
    name: toName(paths.basename(path)) || toName(path.replace(separators, '')) || toName(path),
  }
}
