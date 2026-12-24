import type { Dispatch, RefObject, SetStateAction } from 'react'
import { displayName, type LocalFile, type State } from './local-draft-state.ts'
import { readLocalBatch, type LocalFileBatch } from './read-text.ts'

export type LocalImport = { result: Promise<void>; cancel(): void }
export type ImportPreflight = { picker: RefObject<object | null>; token: object }
export type ImportPublication = {
  read: LocalFileBatch
  pending: State
  previous: State | null
  next: State | null
}

export function releaseImportPreflight(preflight: ImportPreflight) {
  if (preflight.picker.current === preflight.token) preflight.picker.current = null
}

/** Reserve the native catalog chooser before any permit or retirement can reenter New. */
export function reserveCatalogPicker(
  picker: RefObject<object | null>,
  exact: (token: object | null) => boolean,
  permits: (token: object) => boolean,
  retire: () => void,
): object | null {
  if (!exact(null)) return null
  const token = {},
    preflight = { picker, token }
  picker.current = token
  let acquired = false
  try {
    if (!permits(token) || !exact(token)) return null
    retire()
    if (!permits(token) || !exact(token)) return null
    acquired = true
    return token
  } catch {
    return null
  } finally {
    if (!acquired) releaseImportPreflight(preflight)
  }
}

/** Retire existing grants and recheck the exact preflight on both sides of cancellation. */
export function prepareLocalImport(
  retire: () => void,
  guard: () => boolean,
  cancel: () => void,
  downloadable: RefObject<LocalFile | null>,
) {
  retire()
  if (!guard()) return false
  cancel()
  if (!guard()) return false
  downloadable.current = null
  return true
}

/** Keep a completed read physically reserved until its exact terminal state actually commits. */
export function releaseImportPublication(
  publication: RefObject<ImportPublication | null>,
  active: RefObject<LocalFileBatch | null>,
  state: State | null,
) {
  const item = publication.current
  if (!item) return
  if (
    active.current !== item.read ||
    state === item.next ||
    (state !== item.pending && state !== item.previous)
  ) {
    publication.current = null
    if (active.current === item.read) active.current = null
  }
}

type ImportOptions = {
  chosen: ArrayLike<File>
  owner: object
  previous: State | null
  active: RefObject<LocalFileBatch | null>
  nextFileId: RefObject<number>
  setState: Dispatch<SetStateAction<State | null>>
  prepare(): boolean
  permits(): boolean
  resetInput?(): void
  preflight: ImportPreflight
  publication: RefObject<ImportPublication | null>
}

/** Existing bounded import pipeline for the eager picker and the explicit single catalog row. */
export function beginLocalFileImport(options: ImportOptions): LocalImport | null {
  const { chosen, owner, previous, active, nextFileId, setState, prepare, permits, resetInput } =
    options
  function permitted() {
    try {
      return permits()
    } catch {
      return false
    }
  }
  const { preflight, publication } = options
  const preflightLive = () => preflight.picker.current === preflight.token
  const initial = active.current
  function refuse() {
    releaseImportPreflight(preflight)
    resetInput?.()
    return null
  }
  if (!preflightLive() || !permitted() || active.current !== initial || !preflightLive())
    return refuse()
  try {
    if (
      !prepare() ||
      active.current !== null ||
      !preflightLive() ||
      !permitted() ||
      active.current !== null ||
      !preflightLive()
    )
      return refuse()
  } catch {
    return refuse()
  }
  const files = previous?.files ?? []
  const index = previous?.index ?? 0
  // Reserve before invoking the browser reader; a reentrant retirement cannot resurrect it.
  let revoked = false
  const reservation: LocalFileBatch = {
    result: Promise.resolve({ kind: 'cancelled' } as const),
    cancel() {
      revoked = true
    },
  }
  active.current = reservation
  releaseImportPreflight(preflight)
  let held = reservation
  function current() {
    const expected = held
    const matches = () => !revoked && held === expected && active.current === expected
    if (matches() && permitted() && matches()) return true
    revoked = true
    return false
  }
  const batch = readLocalBatch(
    chosen,
    { count: files.length, bytes: files.reduce((n, f) => n + f.size, 0) },
    undefined,
    current,
  )
  const read: LocalFileBatch = {
    result: batch.result,
    cancel() {
      revoked = true
      batch.cancel()
    },
  }
  resetInput?.()
  if (!current()) {
    read.cancel()
    if (active.current === reservation) active.current = null
    return null
  }
  held = read
  active.current = read
  const pending: State = { owner, files, index, diff: null, status: 'loading' }
  setState(pending)
  function publish(next: State | null) {
    if (active.current !== read || publication.current?.read === read) return
    publication.current = { read, pending, previous, next }
    setState((state) => (state === pending ? next : state))
  }
  function restore() {
    publish(previous?.status === 'loading' ? { ...previous, status: 'idle' } : previous)
  }
  function consume(): 'retired' | 'denied' | 'allowed' {
    if (active.current !== read || publication.current?.read === read) return 'retired'
    const allowed = current()
    // A permit callback can retire this import or start another one synchronously.
    if (active.current !== read || publication.current?.read === read) return 'retired'
    return allowed ? 'allowed' : 'denied'
  }
  const result = read.result.then(
    (value) => {
      const permission = consume()
      if (permission === 'retired') return
      if (permission === 'denied') {
        restore()
        return
      }
      if (value.kind === 'ready') {
        const added = value.files.map(({ name, size, text }) => ({
          id: nextFileId.current++,
          name: displayName(name),
          size,
          original: text,
          draft: text,
        }))
        publish({
          owner,
          files: [...files, ...added],
          index: files.length,
          diff: null,
          status: 'idle',
        })
      } else {
        publish({
          owner,
          files,
          index,
          diff: null,
          status: value.kind === 'cancelled' ? 'idle' : value.kind,
        })
      }
    },
    () => {
      const permission = consume()
      if (permission === 'allowed')
        publish({ owner, files, index, diff: null, status: 'unsupported' })
      else if (permission === 'denied') restore()
    },
  )
  return {
    result,
    cancel() {
      if (active.current !== read || publication.current?.read === read) return
      try {
        read.cancel()
      } finally {
        restore()
      }
    },
  }
}
