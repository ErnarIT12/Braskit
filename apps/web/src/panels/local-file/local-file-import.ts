import type { Dispatch, RefObject, SetStateAction } from 'react'
import { displayName, type State } from './local-draft-state.ts'
import { readLocalBatch, type LocalFileBatch } from './read-text.ts'

export type LocalImport = { result: Promise<void>; cancel(): void }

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
  const initial = active.current
  if (!permitted() || active.current !== initial) {
    resetInput?.()
    return null
  }
  if (!prepare() || active.current !== null || !permitted() || active.current !== null) {
    resetInput?.()
    return null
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
  function restore() {
    setState((current) =>
      current === pending
        ? previous?.status === 'loading'
          ? { ...previous, status: 'idle' }
          : previous
        : current,
    )
  }
  function publish(next: State) {
    setState((state) => (state === pending ? next : state))
  }
  function consume(): 'retired' | 'denied' | 'allowed' {
    if (active.current !== read) return 'retired'
    const allowed = current()
    // A permit callback can retire this import or start another one synchronously.
    if (active.current !== read) return 'retired'
    active.current = null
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
      if (active.current !== read) return
      active.current = null
      read.cancel()
      restore()
    },
  }
}
