import { expect, test } from 'vitest'
import type { LocalFile } from './local-draft-state.ts'
import { appendUntitledDraft, newUntitledDraft } from './untitled-draft.ts'
import { LOCAL_FILE_TOTAL_BYTES } from './read-text.ts'

function imported(id: number, name: string, size = 1): LocalFile {
  return { id, name, size, original: 'x', draft: 'edited' }
}

test('a new local text draft has an explicit no-disk identity and empty comparison baseline', () => {
  expect(newUntitledDraft(0, [])).toEqual({
    id: 0,
    name: 'untitled-1.txt',
    size: 0,
    original: '',
    draft: '',
    untitled: true,
  })
  const old = imported(0, 'untitled-2.txt')
  const next = newUntitledDraft(1, [old])
  expect(next).toEqual({
    id: 2,
    name: 'untitled-3.txt',
    size: 0,
    original: '',
    draft: '',
    untitled: true,
  })
  if (!next) throw Error('expected a draft')
  const owner = {},
    previous = { owner, files: [old], index: 0, status: 'idle' as const, diff: null }
  const state = appendUntitledDraft(owner, previous, next)
  expect(state).toEqual({ owner, files: [old, next], index: 1, status: 'idle', diff: null })
  expect(state.files[0]).toBe(old)
  expect(state.files[1]).toBe(next)
})

test('new text drafts count toward the six-entry limit without charging original file bytes', () => {
  const fullBytes = imported(0, 'full.txt', LOCAL_FILE_TOTAL_BYTES)
  expect(newUntitledDraft(1, [fullBytes])?.size).toBe(0)
  expect(newUntitledDraft(1, [{ ...fullBytes, size: LOCAL_FILE_TOTAL_BYTES + 1 }])).toBeNull()
  const six = Array.from({ length: 6 }, (_, id) => imported(id, `${id}.txt`))
  expect(newUntitledDraft(6, six)).toBeNull()
  expect(newUntitledDraft(6, six.slice(1))?.id).toBe(6)
  for (const id of [-1, 0.5, Number.MAX_SAFE_INTEGER, Infinity, NaN])
    expect(newUntitledDraft(id, [])).toBeNull()
  expect(newUntitledDraft(0, [fullBytes])).toBeNull()
})
