import type { LocalFile, State } from './local-draft-state.ts'
import { LOCAL_FILE_MAX_OPEN, LOCAL_FILE_TOTAL_BYTES } from './read-text.ts'
import { draftOpenBudget } from './selected-file-catalog.ts'

/** A zero-size source budget entry; only its in-memory draft text can be edited. */
export function newUntitledDraft(id: number, files: readonly LocalFile[]): LocalFile | null {
  const budget = draftOpenBudget(files)
  if (
    !Number.isSafeInteger(id) ||
    id < 0 ||
    id >= Number.MAX_SAFE_INTEGER ||
    budget.count >= LOCAL_FILE_MAX_OPEN ||
    !Number.isSafeInteger(budget.bytes) ||
    budget.bytes < 0 ||
    budget.bytes > LOCAL_FILE_TOTAL_BYTES ||
    files.some((f) => f.id === id)
  )
    return null
  let number = id + 1
  // A selected disk file may already use the suggested name. Never rename it.
  while (files.some((f) => f.id === number - 1 || f.name === `untitled-${number}.txt`)) {
    if (number >= Number.MAX_SAFE_INTEGER) return null
    number++
  }
  return {
    id: number - 1,
    name: `untitled-${number}.txt`,
    size: 0,
    original: '',
    draft: '',
    untitled: true,
  }
}

export function appendUntitledDraft(owner: object, view: State | null, file: LocalFile): State {
  const files = [...(view?.files ?? []), file]
  return { owner, files, index: files.length - 1, diff: null, status: 'idle' }
}
