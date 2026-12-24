import { expect, test, vi } from 'vitest'
import { diffReview } from '../agent/compare-review.ts'
import {
  decodeLocalText,
  LOCAL_FILE_MAX_BYTES,
  LOCAL_FILE_TOTAL_BYTES,
  readLocalBatch,
  readLocalText,
} from './read-text.ts'

const encode = (value: string) => new TextEncoder().encode(value).buffer

function file(name: string, text: string): File {
  return new File([encode(text)], name)
}

test('reads an actual browser File as bounded UTF-8, including an empty file', async () => {
  const content = '\u043f\u0440\u0438\u043c\u0435\u0440\r\n<not-markup>'
  expect(await readLocalText(file('fixture.ts', content)).result).toEqual({
    kind: 'ready',
    text: content,
  })
  expect(await readLocalText(file('empty.ts', '')).result).toEqual({ kind: 'ready', text: '' })
  expect(diffReview(content, content.replace('\r\n', '\n'))?.map(({ kind }) => kind)).toEqual([
    'same',
    'same',
  ])
})

test('rejects invalid UTF-8, NUL, large bytes and excess comparison text', async () => {
  const invalid = new File([new Uint8Array([0xc3, 0x28])], 'invalid.txt')
  expect(await readLocalText(invalid).result).toEqual({ kind: 'unsupported' })
  expect(await readLocalText(file('nul.txt', 'a\0b')).result).toEqual({ kind: 'unsupported' })
  const makeReader = vi.fn(() => new FileReader())
  const huge = new File([new Uint8Array(LOCAL_FILE_MAX_BYTES + 1)], 'oversize.txt')
  expect(await readLocalText(huge, makeReader).result).toEqual({ kind: 'tooLarge' })
  expect(makeReader).not.toHaveBeenCalled()
  expect(decodeLocalText(encode('x'.repeat(20_000)))).toMatchObject({ kind: 'ready' })
  expect(decodeLocalText(encode('x'.repeat(20_001)))).toEqual({ kind: 'tooLarge' })
  expect(decodeLocalText(encode('\n'.repeat(399)))).toMatchObject({ kind: 'ready' })
  expect(decodeLocalText(encode('\n'.repeat(400)))).toEqual({ kind: 'tooLarge' })
})

test('cancel aborts an active picker read and discards its captured late callback', async () => {
  const fixture = {
    readyState: 1,
    result: encode('late text'),
    onload: null as (() => void) | null,
    onerror: null,
    onabort: null,
    abort: vi.fn(),
    readAsArrayBuffer: vi.fn(),
  }
  const task = readLocalText(file('late.txt', 'original'), () => fixture as unknown as FileReader)
  const late = fixture.onload
  task.cancel()
  late?.()
  expect(fixture.abort).toHaveBeenCalledTimes(1)
  expect(fixture.onload).toBeNull()
  expect(await task.result).toEqual({ kind: 'cancelled' })
})

test('a File.slice callback that revokes permission cannot start a physical byte read', async () => {
  const selected = file('revoked.txt', 'private')
  const original = selected.slice.bind(selected)
  let live = true
  const slice = vi.spyOn(selected, 'slice').mockImplementation((...args) => {
    live = false
    return original(...args)
  })
  const fixture = {
    onload: null,
    onerror: null,
    onabort: null,
    readAsArrayBuffer: vi.fn(),
  }
  const task = readLocalText(
    selected,
    () => fixture as unknown as FileReader,
    () => live,
  )
  expect(await task.result).toEqual({ kind: 'cancelled' })
  expect(slice).toHaveBeenCalledTimes(1)
  expect(fixture.readAsArrayBuffer).not.toHaveBeenCalled()
  expect(fixture.onload).toBeNull()
})

test('batch revocation after reader construction prevents subsequent selected file reads', async () => {
  let live = true
  const gate = Promise.withResolvers<{ kind: 'ready'; text: string }>()
  const cancel = vi.fn()
  const read = vi.fn(() => ({ result: gate.promise, cancel }))
  const batch = readLocalBatch(
    [file('one', 'a'), file('two', 'b')],
    { count: 0, bytes: 0 },
    read,
    () => live,
  )
  live = false
  gate.resolve({ kind: 'ready', text: 'late private bytes' })
  expect(await batch.result).toEqual({ kind: 'cancelled' })
  expect(read).toHaveBeenCalledTimes(1)
})

test('batch preflight bounds count before enumerating and bytes before creating any reader', async () => {
  const read = vi.fn(readLocalText)
  const empty = { count: 0, bytes: 0 }
  const tooMany: ArrayLike<File> = {
    length: 7,
    get 0(): File {
      throw Error('must not enumerate')
    },
  }
  expect(await readLocalBatch(tooMany, empty, read).result).toEqual({ kind: 'batchLimit' })
  const large = file('wide.txt', '界'.repeat(18_000))
  expect(await readLocalBatch([large, large, large], empty, read).result).toEqual({
    kind: 'batchLimit',
  })
  expect(
    await readLocalBatch([large], { count: 1, bytes: LOCAL_FILE_TOTAL_BYTES }, read).result,
  ).toEqual({ kind: 'batchLimit' })
  expect(read).not.toHaveBeenCalled()
})

test('the batch reads selected files in order, rejecting all if a later file is invalid', async () => {
  const empty = { count: 0, bytes: 0 }
  const a = file('same', 'one')
  const b = file('same', '二')
  expect(await readLocalBatch([a, b], empty).result).toEqual({
    kind: 'ready',
    files: [
      { name: 'same', size: 3, text: 'one' },
      { name: 'same', size: 3, text: '二' },
    ],
  })
  const read = vi.fn(readLocalText)
  const invalid = new File([new Uint8Array([255])], 'invalid')
  expect(await readLocalBatch([a, invalid, b], empty, read).result).toEqual({ kind: 'unsupported' })
  expect(read.mock.calls.map(([f]) => f)).toEqual([a, invalid])
})

test('cancelling once prevents the next file from ever being read after a late result', async () => {
  const gate = Promise.withResolvers<{ kind: 'ready'; text: string }>()
  const cancel = vi.fn()
  const read = vi.fn(() => ({ result: gate.promise, cancel }))
  const batch = readLocalBatch(
    [file('first', 'a'), file('later', 'b')],
    { count: 0, bytes: 0 },
    read,
  )
  batch.cancel()
  batch.cancel()
  gate.resolve({ kind: 'ready', text: 'late' })
  expect(await batch.result).toEqual({ kind: 'cancelled' })
  expect(read).toHaveBeenCalledTimes(1)
  expect(cancel).toHaveBeenCalledTimes(1)
})
