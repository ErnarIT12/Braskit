import { expect, test, vi } from 'vitest'
import { diffReview } from '../agent/compare-review.ts'
import { decodeLocalText, LOCAL_FILE_MAX_BYTES, readLocalText } from './read-text.ts'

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
