import type { LocalFile } from './local-draft-state.ts'

export const DEFAULT_DRAFT_COPY_NAME = 'braskit-draft.txt'
export const DRAFT_COPY_NAME_LIMIT = 120
const BYTES = 180
// Deliberately narrow text/source formats; no executable shell shortcuts, registry or installer formats.
const extensions = new Set([
  'txt',
  'md',
  'markdown',
  'rst',
  'csv',
  'tsv',
  'json',
  'jsonc',
  'yaml',
  'yml',
  'toml',
  'ini',
  'xml',
  'sql',
  'graphql',
  'gql',
  'ts',
  'tsx',
  'mts',
  'cts',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'css',
  'scss',
  'sass',
  'less',
  'html',
  'htm',
  'vue',
  'svelte',
  'go',
  'rs',
  'py',
  'pyi',
  'c',
  'h',
  'cpp',
  'hpp',
  'cc',
  'hh',
  'cs',
  'java',
  'kt',
  'kts',
  'swift',
  'rb',
  'php',
  'lua',
  'r',
  'dart',
  'ex',
  'exs',
  'zig',
  'proto',
  'log',
])
const encoder = new TextEncoder()
const extensionOf = (name: string) => {
  const match = /\.[A-Za-z0-9]{1,10}$/.exec(name)
  return match && extensions.has(match[0].slice(1).toLowerCase()) ? match[0] : null
}

export function validDraftCopyName(name: unknown): name is string {
  if (
    typeof name !== 'string' ||
    !name ||
    name.length > DRAFT_COPY_NAME_LIMIT ||
    !name.isWellFormed() ||
    /\p{Default_Ignorable_Code_Point}/u.test(name) ||
    !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.-]*\.[A-Za-z0-9]{1,10}$/u.test(name) ||
    !extensionOf(name) ||
    encoder.encode(name).length > BYTES ||
    encoder.encode(name.normalize('NFD')).length > BYTES
  )
    return false
  const segments = name.split('.')
  if (segments.some((segment) => !segment || segment.trim() !== segment)) return false
  const first = segments[0]!.normalize('NFKC').trim().toUpperCase()
  return !/^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])$/.test(first)
}

// Helpful same-display-name check, not a filesystem identity or overwrite guarantee.
const comparable = (name: string) =>
  name
    .normalize('NFKC')
    .replace(/[ .]+$/u, '')
    .toUpperCase()
export function permitsDraftCopyName(
  name: unknown,
  file: LocalFile,
  files: readonly LocalFile[] = [],
): name is string {
  return (
    validDraftCopyName(name) &&
    ![file, ...files].some(
      (other) => !other.untitled && comparable(name) === comparable(other.name),
    )
  )
}

export function suggestedDraftCopyName(
  file: LocalFile,
  files: readonly LocalFile[] = [],
): string | null {
  if (file.untitled && permitsDraftCopyName(file.name, file, files)) return file.name
  const source = file.name.normalize('NFC')
  const ext = extensionOf(source)
  const compound = /\.d\.(?:ts|mts|cts)$/i.exec(source)?.[0]
  const suffix = compound ?? ext
  const suggested = suffix
    ? source.slice(0, -suffix.length) + '.copy' + suffix
    : source + '.copy.txt'
  if (permitsDraftCopyName(suggested, file, files)) return suggested
  for (let i = 1; i <= 8; i++) {
    const fallback = 'braskit-draft-copy' + (i === 1 ? '' : '-' + i) + (ext ?? '.txt')
    if (permitsDraftCopyName(fallback, file, files)) return fallback
  }
  return null
}
