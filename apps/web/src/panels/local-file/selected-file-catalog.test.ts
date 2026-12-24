import { expect, test, vi } from 'vitest'
import { LOCAL_FILE_MAX_BYTES, LOCAL_FILE_MAX_OPEN, LOCAL_FILE_TOTAL_BYTES } from './read-text.ts'
import {
  catalogCanOpen,
  catalogEntryMatches,
  selectedFileCatalog,
  SELECTED_FILE_LIMIT,
} from './selected-file-catalog.ts'

test('bounds before touching an oversized selection and never reads name/path/bytes of the rejected set', () => {
  const get = vi.fn(() => {
    throw Error('Must not touch any entry')
  })
  const files = {
    length: SELECTED_FILE_LIMIT + 1,
    get 0() {
      return get() as never
    },
  }
  expect(selectedFileCatalog(files)).toEqual({ kind: 'limit' })
  expect(get).not.toHaveBeenCalled()
  expect(selectedFileCatalog({ length: -1 })).toEqual({ kind: 'invalid' })
  expect(selectedFileCatalog([])).toEqual({ kind: 'empty' })
})

test('captures only bounded filename and size, with distinct exact handles, no path, timestamps or byte access', () => {
  const first = new File(['one'], 'same.txt')
  const second = new File(['two'], 'same.txt')
  const control = new File(['literal'], 'before\u202eafter.txt')
  const read = vi.spyOn(first, 'slice')
  const forbidden = vi.fn(() => {
    throw Error('Unneeded metadata')
  })
  for (const name of ['path', 'webkitRelativePath', 'type', 'lastModified'])
    Object.defineProperty(first, name, { get: forbidden })
  const result = selectedFileCatalog([first, second, control])
  expect(result.kind).toBe('ready')
  if (result.kind !== 'ready') throw Error('Expected bounded catalog')
  expect(result.entries.map(({ ordinal, name, size }) => ({ ordinal, name, size }))).toEqual([
    { ordinal: 1, name: 'same.txt', size: 3 },
    { ordinal: 2, name: 'same.txt', size: 3 },
    { ordinal: 3, name: 'before�after.txt', size: 7 },
  ])
  expect(result.entries[0]?.file).toBe(first)
  expect(result.entries[1]?.file).toBe(second)
  expect(catalogEntryMatches(result.entries[0]!)).toBe(true)
  expect(forbidden).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
})

test('large selected file can be listed but not opened; malformed metadata is rejected, no pathname semantics', () => {
  const large = new File([new Uint8Array(LOCAL_FILE_MAX_BYTES + 1)], 'large.txt')
  const picked = selectedFileCatalog([large])
  if (picked.kind !== 'ready') throw Error('Expected metadata-only large entry')
  expect(catalogCanOpen(picked.entries[0]!, { count: 0, bytes: 0 })).toBe(false)
  const tiny = selectedFileCatalog([new File(['x'], 'small.txt')])
  if (tiny.kind !== 'ready') throw Error('Expected small entry')
  expect(catalogCanOpen(tiny.entries[0]!, { count: LOCAL_FILE_MAX_OPEN, bytes: 0 })).toBe(false)
  expect(catalogCanOpen(tiny.entries[0]!, { count: 0, bytes: LOCAL_FILE_TOTAL_BYTES })).toBe(false)
  expect(catalogCanOpen(tiny.entries[0]!, { count: 0, bytes: 0 })).toBe(true)
  const invalid = new File(['x'], 'file.txt')
  Object.defineProperty(invalid, 'name', { value: 'elsewhere/path.txt' })
  expect(selectedFileCatalog([invalid])).toEqual({ kind: 'invalid' })
  Object.defineProperty(large, 'size', { value: -1 })
  expect(selectedFileCatalog([large])).toEqual({ kind: 'invalid' })
  expect(catalogEntryMatches(picked.entries[0]!)).toBe(false)
})
