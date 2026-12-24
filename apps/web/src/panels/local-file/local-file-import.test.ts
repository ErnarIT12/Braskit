import { afterEach, expect, test, vi } from 'vitest'
import { beginLocalFileImport, type LocalImport } from './local-file-import.ts'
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

function harness() {
  const active = { current: null as LocalFileBatch | null }
  const nextFileId = { current: 0 }
  const owner = {}
  let state: State | null = null
  function clear() {
    const previous = active.current
    active.current = null
    previous?.cancel()
    state = null
  }
  function start(chosen: File[], permits = () => true) {
    return beginLocalFileImport({
      chosen,
      owner,
      previous: state,
      active,
      nextFileId,
      setState(next) {
        state = typeof next === 'function' ? next(state) : next
      },
      prepare() {
        const previous = active.current
        active.current = null
        previous?.cancel()
        return true
      },
      permits,
    })
  }
  return {
    active,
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
