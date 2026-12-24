import { afterEach, expect, test, vi } from 'vitest'
import {
  beginLocalFileImport,
  releaseImportPublication,
  reserveCatalogPicker,
  type ImportPublication,
  type LocalImport,
} from './local-file-import.ts'
import type { State } from './local-draft-state.ts'
import type { LocalFileBatch } from './read-text.ts'

const encode = (value: string) => new TextEncoder().encode(value).buffer
const file = (name: string, text: string) => new File([encode(text)], name)

/** Run the real import/batch/reader pipeline, controlling only the browser byte-read completion. */
function readers() {
  const pending: Reader[] = []
  class Reader {
    readyState = 0
    result: ArrayBuffer | null = null
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    onabort: (() => void) | null = null
    readAsArrayBuffer = vi.fn(() => {
      this.readyState = 1
      pending.push(this)
    })
    abort = vi.fn(() => {
      this.readyState = 2
    })
    complete(text: string) {
      this.result = encode(text)
      this.readyState = 2
      this.onload?.()
    }
  }
  vi.stubGlobal('FileReader', Reader)
  return pending
}

function harness(deferPublication = false) {
  const active = { current: null as LocalFileBatch | null }
  const nextFileId = { current: 0 }
  const owner = {}
  const picker = { current: null as object | null }
  const publication = { current: null as ImportPublication | null }
  let state: State | null = null
  function clear() {
    const previous = active.current
    active.current = null
    picker.current = null
    publication.current = null
    previous?.cancel()
    state = null
  }
  function start(chosen: File[], permits = () => true) {
    if (picker.current) return null
    const token = {}
    picker.current = token
    return beginLocalFileImport({
      chosen,
      owner,
      previous: state,
      active,
      nextFileId,
      preflight: { picker, token },
      publication,
      setState(next) {
        state = typeof next === 'function' ? next(state) : next
        if (!deferPublication) releaseImportPublication(publication, active, state)
      },
      prepare() {
        const previous = active.current
        active.current = null
        publication.current = null
        previous?.cancel()
        return true
      },
      permits,
    })
  }
  return {
    active,
    picker,
    publication,
    commit(next: State | null = state) {
      releaseImportPublication(publication, active, next)
    },
    start,
    clear,
    get state() {
      return state
    },
    replaceState(next: State) {
      state = next
    },
  }
}

afterEach(() => vi.unstubAllGlobals())

test('ordinary eager multi-file import publishes the same order, contents and local IDs', async () => {
  const pending = readers()
  const h = harness()
  const task = h.start([file('a.txt', 'one'), file('b.txt', 'two')])
  expect(task).not.toBeNull()
  expect(h.state?.status).toBe('loading')
  expect(pending).toHaveLength(1)
  pending[0]!.complete('one')
  await Promise.resolve()
  expect(pending).toHaveLength(2)
  pending[1]!.complete('two')
  await task!.result
  expect(h.state).toMatchObject({
    status: 'idle',
    index: 0,
    files: [
      { id: 0, name: 'a.txt', size: 3, original: 'one', draft: 'one' },
      { id: 1, name: 'b.txt', size: 3, original: 'two', draft: 'two' },
    ],
  })
  expect(h.active.current).toBeNull()
})

test('reentrant clear during browser slicing prevents even the first physical read', () => {
  const pending = readers()
  const h = harness()
  const selected = file('private.txt', 'secret')
  const slice = selected.slice.bind(selected)
  vi.spyOn(selected, 'slice').mockImplementation((...args) => {
    h.clear()
    return slice(...args)
  })
  expect(h.start([selected, file('later.txt', 'also private')])).toBeNull()
  expect(pending).toHaveLength(0)
  expect(h.active.current).toBeNull()
  expect(h.state).toBeNull()
})

test('a reentrant final permission cannot resurrect a cleared import', async () => {
  const pending = readers()
  const h = harness()
  let clearOnPermit = false
  const task = h.start([file('old.txt', 'old')], () => {
    if (clearOnPermit) h.clear()
    return true
  })
  pending[0]!.complete('old')
  // The text promise settles the batch in its microtask; the import callback follows ours.
  await Promise.resolve()
  clearOnPermit = true
  await task!.result
  expect(h.active.current).toBeNull()
  expect(h.state).toBeNull()
})

test('a reentrant final permission that starts a newer import cannot replace newer loading state', async () => {
  const pending = readers()
  const h = harness()
  let startOnPermit = false
  const next: { current: LocalImport | null } = { current: null }
  const old = h.start([file('old.txt', 'old')], () => {
    if (startOnPermit) {
      startOnPermit = false
      h.clear()
      next.current = h.start([file('new.txt', 'new')])
    }
    return true
  })
  pending[0]!.complete('old')
  await Promise.resolve()
  startOnPermit = true
  await old!.result
  expect(next.current).not.toBeNull()
  expect(h.active.current).not.toBeNull()
  expect(h.state).toMatchObject({ status: 'loading', files: [] })
  pending[1]!.complete('new')
  await next.current!.result
  expect(h.state).toMatchObject({
    status: 'idle',
    files: [{ id: 0, name: 'new.txt', original: 'new', draft: 'new' }],
  })
})

test('cancelling the exact read during its final permit cannot publish a ready value', async () => {
  const pending = readers()
  const h = harness()
  let cancelOnPermit = false
  const task = h.start([file('old.txt', 'old')], () => {
    if (cancelOnPermit) h.active.current?.cancel()
    return true
  })
  pending[0]!.complete('old')
  await Promise.resolve()
  cancelOnPermit = true
  await task!.result
  expect(h.active.current).toBeNull()
  expect(h.state).toBeNull()
})

test('publication cannot overwrite state which no longer equals its own pending object', async () => {
  const pending = readers()
  const h = harness()
  const newer: State = { owner: {}, files: [], index: 0, diff: null, status: 'idle' }
  let replaceOnPermit = false
  const task = h.start([file('old.txt', 'old')], () => {
    if (replaceOnPermit) h.replaceState(newer)
    return true
  })
  pending[0]!.complete('old')
  await Promise.resolve()
  replaceOnPermit = true
  await task!.result
  expect(h.state).toBe(newer)
  expect(h.active.current).toBeNull()
})

test('the exact preflight survives host callbacks until an active read, and foreign picker ownership is never released', () => {
  const pending = readers()
  const h = harness()
  const foreign = {}
  let permits = 0
  const start = h.start([file('selected.txt', 'private')], () => {
    if (++permits === 2) h.picker.current = foreign
    return true
  })
  expect(start).toBeNull()
  expect(pending).toHaveLength(0)
  expect(h.picker.current).toBe(foreign)
  expect(h.active.current).toBeNull()
  expect(h.state).toBeNull()
  const picker = { current: null as object | null }
  expect(
    reserveCatalogPicker(
      picker,
      (token) => picker.current === token,
      () => {
        picker.current = foreign
        return true
      },
      () => {},
    ),
  ).toBeNull()
  expect(picker.current).toBe(foreign)
})

test('read completion reserves the exact accepted publication until an actual terminal commit', async () => {
  const pending = readers()
  const h = harness(true)
  const task = h.start([file('selected.txt', 'read')])
  const loading = h.state
  const read = h.active.current
  expect(read).not.toBeNull()
  expect(h.picker.current).toBeNull()
  pending[0]!.complete('read')
  await task!.result
  expect(h.state?.status).toBe('idle')
  expect(h.active.current).toBe(read)
  expect(h.publication.current?.next).toBe(h.state)
  h.commit(loading)
  expect(h.active.current).toBe(read)
  h.commit()
  expect(h.active.current).toBeNull()
  expect(h.publication.current).toBeNull()
})
