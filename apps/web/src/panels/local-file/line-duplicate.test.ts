import { expect, test } from 'vitest'
import { rawTextareaOffset, textareaDisplayValue } from '../../review-handoff/selection-text.ts'
import { validDraftRange } from './draft-position.ts'
import { duplicateDraftLines } from './line-duplicate.ts'

test('duplicates touched lines below the block and maps partial/backward range offsets without re-encoding existing mixed breaks', () => {
  const raw = 'one\r\n  two\r\tthree\nlast'
  const display = textareaDisplayValue(raw)
  expect(duplicateDraftLines(raw, raw, display, { start: 1, end: 17 })).toEqual({
    kind: 'ready',
    draft: 'one\r\n  two\r\tthree\none\n  two\n\tthree\nlast',
    display: 'one\n  two\n\tthree\none\n  two\n\tthree\nlast',
    range: { start: 18, end: 34 },
    changed: true,
  })
})

test.each([
  ['a\r\nb', { start: 3, end: 3 }, 'a\r\nb\r\nb', { start: 5, end: 5 }],
  ['a\r\n', { start: 2, end: 2 }, 'a\r\n\r\n', { start: 3, end: 3 }],
  ['a\n', { start: 0, end: 2 }, 'a\na\n', { start: 2, end: 4 }],
  ['😀\rZ', { start: 0, end: 2 }, '😀\r😀\rZ', { start: 3, end: 5 }],
  ['', { start: 0, end: 0 }, '\n', { start: 1, end: 1 }],
] as const)(
  'line duplicate preserves uniform endings, EOF and empty/Unicode selections (%#)',
  (raw, range, copied, next) => {
    expect(duplicateDraftLines(raw, raw, textareaDisplayValue(raw), range)).toEqual({
      kind: 'ready',
      draft: copied,
      display: textareaDisplayValue(copied),
      range: next,
      changed: true,
    })
  },
)

test('new line breaks use original uniform style even if earlier editing introduced mixed raw endings', () => {
  expect(duplicateDraftLines('a\r\nb', 'a\nb', 'a\nb', { start: 0, end: 1 })).toEqual({
    kind: 'ready',
    draft: 'a\na\r\nb',
    display: 'a\na\nb',
    range: { start: 2, end: 3 },
    changed: true,
  })
})

test('invalid Unicode, stale display, invalid offsets, line fusion and limits never create a draft', () => {
  for (const range of [
    { start: -1, end: 0 },
    { start: 1, end: 2 },
    { start: 0, end: 99 },
    { start: 2, end: 1 },
    { start: 0.5, end: 2 },
  ])
    expect(duplicateDraftLines('😀', '😀', '😀', range)).toEqual({ kind: 'draftInvalid' })
  expect(duplicateDraftLines('a\r\nb', 'a\r\nb', 'a\r\nb', { start: 0, end: 1 })).toEqual({
    kind: 'draftInvalid',
  })
  expect(duplicateDraftLines('x\r\rY\nZ', 'x\r\rY\nZ', 'x\n\nY\nZ', { start: 2, end: 2 })).toEqual({
    kind: 'draftLineBreaks',
  })
  expect(
    duplicateDraftLines('a\n'.repeat(399), 'a\n'.repeat(399), 'a\n'.repeat(399), {
      start: 0,
      end: 0,
    }),
  ).toEqual({
    kind: 'draftLimit',
  })
  const full = 'a'.repeat(10_000)
  expect(duplicateDraftLines(full, full, full, { start: 0, end: 0 })).toEqual({
    kind: 'draftLimit',
  })
  const rawTooLargeAfterInsertion = 'a'.repeat(9_999) + '\r\n'
  expect(
    duplicateDraftLines(
      rawTooLargeAfterInsertion,
      rawTooLargeAfterInsertion,
      textareaDisplayValue(rawTooLargeAfterInsertion),
      { start: 0, end: 1 },
    ),
  ).toEqual({
    kind: 'draftLimit',
  })
})

test('bounded mixed line corpus agrees with independent logical-line splice and retains all raw bytes', () => {
  let checked = 0,
    refused = 0
  for (const first of ['', 'x', '😀'])
    for (const second of ['', 'y', '\tq'])
      for (const last of ['', 'z'])
        for (const one of ['\n', '\r', '\r\n'])
          for (const two of ['\n', '\r', '\r\n']) {
            const raw = first + one + second + two + last
            const display = textareaDisplayValue(raw)
            const lines = display.split('\n')
            for (let start = 0; start <= display.length; start++) {
              for (let end = start; end <= display.length; end++) {
                if (!validDraftRange(display, { start, end })) continue
                const a = display.slice(0, start).split('\n').length - 1
                const b = display.slice(0, end === start ? start : end - 1).split('\n').length - 1
                const copied = lines.slice(a, b + 1)
                const expectedLines = [...lines]
                expectedLines.splice(b + 1, 0, ...copied)
                const expected = expectedLines.join('\n')
                const blockUnits = copied.join('\n').length + 1
                const insertionPoint =
                  lines.slice(0, b + 1).join('\n').length + (b + 1 === lines.length ? 0 : 1)
                const insertion =
                  b + 1 === lines.length ? '\n' + copied.join('\n') : copied.join('\n') + '\n'
                const breaks = raw.match(/\r\n|\r|\n/g) ?? []
                const ending = new Set(breaks).size === 1 ? breaks[0]! : '\n'
                const offset = rawTextareaOffset(raw, insertionPoint)
                const wanted =
                  raw.slice(0, offset) + insertion.replace(/\n/g, ending) + raw.slice(offset)
                const result = duplicateDraftLines(raw, raw, display, { start, end })
                if (textareaDisplayValue(wanted) !== expected) {
                  expect(result).toEqual({ kind: 'draftLineBreaks' })
                  refused++
                } else {
                  expect(result).toEqual({
                    kind: 'ready',
                    draft: wanted,
                    display: expected,
                    range: { start: start + blockUnits, end: end + blockUnits },
                    changed: true,
                  })
                }
                checked++
              }
            }
          }
  expect(checked).toBeGreaterThan(1_500)
  expect(refused).toBeGreaterThan(0)
})
