import { expect, test } from 'vitest'
import { textareaDisplayValue } from '../../review-handoff/model.ts'
import { OPEN_DRAFT_SEARCH_LIMIT, searchOpenDrafts } from './search-open-drafts.ts'

const file = (id: number, draft: string) => ({ id, name: 'same.txt', draft })

test('cross-draft search uses actual displayed offsets, line and UTF-16 column in file order', () => {
  const a = file(1, 'word\r\n😀 word\rWord')
  const b = file(2, 'word word')
  const result = searchOpenDrafts([a, b], 'word')
  expect(result.more).toBe(false)
  expect(
    result.hits.map(({ file, fileIndex, start, end, line, column }) => ({
      id: file.id,
      fileIndex,
      start,
      end,
      line,
      column,
    })),
  ).toEqual([
    { id: 1, fileIndex: 0, start: 0, end: 4, line: 1, column: 1 },
    { id: 1, fileIndex: 0, start: 8, end: 12, line: 2, column: 4 },
    { id: 2, fileIndex: 1, start: 0, end: 4, line: 1, column: 1 },
    { id: 2, fileIndex: 1, start: 5, end: 9, line: 1, column: 6 },
  ])
  for (const hit of result.hits) {
    expect(hit.file).toBe([a, b][hit.fileIndex])
    expect(textareaDisplayValue(hit.file.draft).slice(hit.start, hit.end)).toBe('word')
  }
})

test('overlap and invalid queries are bounded and never interpreted as regex', () => {
  const a = file(1, 'aaaa [ . *')
  expect(searchOpenDrafts([a], 'aa').hits.map((hit) => hit.start)).toEqual([0, 2])
  expect(searchOpenDrafts([a], '[').hits).toHaveLength(1)
  for (const invalid of ['', 'a\n', 'a\r', 'a\0', '\ud800', 'a'.repeat(257)])
    expect(searchOpenDrafts([a], invalid)).toEqual({ hits: [], more: false })
})

test('reports a limit only when one more actual match exists across any later draft', () => {
  const a = file(1, 'x '.repeat(OPEN_DRAFT_SEARCH_LIMIT))
  expect(searchOpenDrafts([a, file(2, 'none')], 'x')).toMatchObject({ more: false })
  const b = file(2, 'x')
  const result = searchOpenDrafts([a, b], 'x')
  expect(result.hits).toHaveLength(OPEN_DRAFT_SEARCH_LIMIT)
  expect(result.more).toBe(true)
  expect(result.hits.every((hit) => hit.file === a)).toBe(true)
})

test('snippets remain bounded, well-formed and free of display controls', () => {
  const a = file(1, '😀'.repeat(40) + '\ud800\u202e\u0001' + 'needle' + '😀'.repeat(100))
  const result = searchOpenDrafts([a], 'needle')
  expect(result.hits).toHaveLength(1)
  const hit = result.hits[0]!
  expect(hit.snippet.length).toBeLessThanOrEqual(122)
  expect(hit.snippet.isWellFormed()).toBe(true)
  expect(hit.snippet).not.toMatch(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u)
  expect(hit.snippet.startsWith('…')).toBe(true)
  expect(hit.snippet.endsWith('…')).toBe(true)
  expect(textareaDisplayValue(a.draft).slice(hit.start, hit.end)).toBe('needle')
})
