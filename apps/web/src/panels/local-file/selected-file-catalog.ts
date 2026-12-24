import { displayName, type LocalFile } from './local-draft-state.ts'
import { LOCAL_FILE_MAX_BYTES, LOCAL_FILE_MAX_OPEN, LOCAL_FILE_TOTAL_BYTES } from './read-text.ts'

export const SELECTED_FILE_LIMIT = 32
const NAME_LIMIT = 4096
export type CatalogEntry = Readonly<{
  ordinal: number
  name: string
  size: number
  file: File
}>
export type CatalogSelection =
  | { kind: 'ready'; entries: readonly CatalogEntry[] }
  | { kind: 'empty' | 'limit' | 'invalid' }
export type OpenBudget = { count: number; bytes: number }
export function draftOpenBudget(files: readonly LocalFile[] | undefined): OpenBudget {
  return { count: files?.length ?? 0, bytes: files?.reduce((sum, file) => sum + file.size, 0) ?? 0 }
}

function metadata(file: unknown) {
  if (!(file instanceof File)) return null
  const name = file.name
  const size = file.size
  if (
    typeof name !== 'string' ||
    name.length < 1 ||
    name.length > NAME_LIMIT ||
    /[\\/]/.test(name) ||
    !Number.isSafeInteger(size) ||
    size < 0
  )
    return null
  return { name: displayName(name), size, file }
}

/** Only explicitly selected browser File metadata. No paths, directory listing or byte reads. */
export function selectedFileCatalog(files: ArrayLike<File>): CatalogSelection {
  try {
    const count = files.length
    if (!Number.isSafeInteger(count) || count < 0) return { kind: 'invalid' }
    if (count === 0) return { kind: 'empty' }
    if (count > SELECTED_FILE_LIMIT) return { kind: 'limit' }
    const entries: CatalogEntry[] = []
    for (let index = 0; index < count; index++) {
      const row = metadata(files[index])
      if (!row) return { kind: 'invalid' }
      entries.push(Object.freeze({ ...row, ordinal: index + 1 }))
    }
    return { kind: 'ready', entries: Object.freeze(entries) }
  } catch {
    return { kind: 'invalid' }
  }
}

export function catalogEntryMatches(entry: CatalogEntry) {
  try {
    const checked = metadata(entry.file)
    return (
      checked !== null &&
      checked.file === entry.file &&
      checked.name === entry.name &&
      checked.size === entry.size
    )
  } catch {
    return false
  }
}

export function catalogCanOpen(entry: CatalogEntry, budget: OpenBudget) {
  return (
    entry.size <= LOCAL_FILE_MAX_BYTES &&
    budget.count < LOCAL_FILE_MAX_OPEN &&
    budget.bytes + entry.size <= LOCAL_FILE_TOTAL_BYTES
  )
}
