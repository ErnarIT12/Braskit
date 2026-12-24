import { expect, test } from 'vitest'
import { rawTextareaOffset, textareaDisplayValue } from '../../review-handoff/selection-text.ts'
import { applyDisplayedChanges } from './displayed-edit.ts'
import { draftPositionAt } from './draft-position.ts'
import { indentDraftLines } from './line-indent.ts'

test('one exact transaction preserves untouched mixed raw ranges and displayed no-op CRLF', () => {
  const raw = 'A\r\nB\rC',
    display = 'A\nB\nC'
  expect(
    applyDisplayedChanges(raw, raw, display, [
      { from: 0, to: 1, insert: 'a' },
      { from: 1, to: 2, insert: '\n' },
      { from: 2, to: 2, insert: 'X\n' },
      { from: 4, to: 5, insert: 'c' },
    ]),
  ).toEqual({ kind: 'ready', draft: 'a\r\nX\nB\rc', display: 'a\nX\nB\nc' })
  expect(
    applyDisplayedChanges('a\r\nb', 'a\r\nb', 'a\nb', [{ from: 2, to: 2, insert: 'new\n' }]),
  ).toEqual({ kind: 'ready', draft: 'a\r\nnew\r\nb', display: 'a\nnew\nb' })
})

test('rejects malformed ranges, overlap, duplicate starts, stale display, raw limit and line-break fusion', () => {
  const raw = 'a\r\n😀b',
    display = textareaDisplayValue(raw)
  for (const changes of [
    [{ from: -1, to: 0, insert: 'x' }],
    [{ from: 1.5, to: 2, insert: 'x' }],
    [{ from: 4, to: 3, insert: 'x' }],
    [{ from: 0, to: 99, insert: 'x' }],
    [{ from: 3, to: 4, insert: 'x' }],
    [{ from: 0, to: 0, insert: '\ud800' }],
    [{ from: 0, to: 0, insert: '\r' }],
    [{ from: 0, to: 0, insert: '\0' }],
    [
      { from: 0, to: 2, insert: 'a' },
      { from: 1, to: 1, insert: 'x' },
    ],
    [
      { from: 1, to: 1, insert: 'x' },
      { from: 1, to: 1, insert: 'y' },
    ],
    [
      { from: 2, to: 2, insert: 'x' },
      { from: 0, to: 0, insert: 'y' },
    ],
  ])
    expect(applyDisplayedChanges(raw, raw, display, changes)).toEqual({ kind: 'draftInvalid' })
  expect(applyDisplayedChanges(raw, raw, raw, [])).toEqual({ kind: 'draftInvalid' })
  const full = 'a'.repeat(19_998) + '\r\n'
  expect(
    applyDisplayedChanges(full, full, textareaDisplayValue(full), [
      { from: 19_999, to: 19_999, insert: 'x' },
    ]),
  ).toEqual({ kind: 'draftLimit' })
  expect(applyDisplayedChanges('', '', '', [{ from: 0, to: 0, insert: '\n'.repeat(400) }])).toEqual(
    { kind: 'draftLimit' },
  )
  expect(
    applyDisplayedChanges('A\rX\nB', 'A\rX\nB', 'A\nX\nB', [{ from: 2, to: 3, insert: '' }]),
  ).toEqual({ kind: 'draftLineBreaks' })
})

test('matches independent reverse splices of disjoint exact display/raw offsets', () => {
  const raw = 'a\r\n😀\rb\nz',
    display = textareaDisplayValue(raw)
  const points = Array.from({ length: display.length + 1 }, (_, i) => i).filter(
    (i) => draftPositionAt(display, i) !== null,
  )
  let checked = 0
  for (const a of points)
    for (const b of points)
      for (const c of points)
        for (const d of points) {
          if (b < a || c < b || c === a || d < c) continue
          const changes = [
            { from: a, to: b, insert: '' },
            { from: c, to: d, insert: '  ' },
          ]
          const expected = display.slice(0, a) + display.slice(b, c) + '  ' + display.slice(d)
          const want =
            raw.slice(0, rawTextareaOffset(raw, a)) +
            raw.slice(rawTextareaOffset(raw, b), rawTextareaOffset(raw, c)) +
            '  ' +
            raw.slice(rawTextareaOffset(raw, d))
          const result = applyDisplayedChanges(raw, raw, display, changes)
          expect(result).toEqual(
            textareaDisplayValue(want) === expected
              ? { kind: 'ready', draft: want, display: expected }
              : { kind: 'draftLineBreaks' },
          )
          checked++
        }
  expect(checked).toBeGreaterThan(100)
})

test('indents or outdents exactly touched logical lines; endpoint at next line start excludes it', () => {
  const raw = 'one\r\n  two\r\tthree\nlast',
    display = textareaDisplayValue(raw)
  expect(indentDraftLines(raw, raw, display, { start: 1, end: 17 }, 'indent')).toEqual({
    kind: 'ready',
    draft: '  one\r\n    two\r  \tthree\nlast',
    display: '  one\n    two\n  \tthree\nlast',
    range: { start: 3, end: 23 },
    changed: true,
  })
  expect(indentDraftLines(raw, raw, display, { start: 1, end: 17 }, 'outdent')).toEqual({
    kind: 'ready',
    draft: 'one\r\ntwo\rthree\nlast',
    display: 'one\ntwo\nthree\nlast',
    range: { start: 1, end: 14 },
    changed: true,
  })
})

test('caret on empty/trailing line, outdent clamps endpoints and never strips non-ASCII whitespace', () => {
  expect(indentDraftLines('a\r\n', 'a\r\n', 'a\n', { start: 2, end: 2 }, 'indent')).toEqual({
    kind: 'ready',
    draft: 'a\r\n  ',
    display: 'a\n  ',
    range: { start: 4, end: 4 },
    changed: true,
  })
  expect(indentDraftLines('  x', '  x', '  x', { start: 1, end: 1 }, 'outdent')).toEqual({
    kind: 'ready',
    draft: 'x',
    display: 'x',
    range: { start: 0, end: 0 },
    changed: true,
  })
  expect(indentDraftLines(' \tx', ' \tx', ' \tx', { start: 0, end: 3 }, 'outdent')).toEqual({
    kind: 'ready',
    draft: '\tx',
    display: '\tx',
    range: { start: 0, end: 2 },
    changed: true,
  })
  expect(
    indentDraftLines('\u00a0x', '\u00a0x', '\u00a0x', { start: 0, end: 2 }, 'outdent'),
  ).toEqual({
    kind: 'ready',
    draft: '\u00a0x',
    display: '\u00a0x',
    range: { start: 0, end: 2 },
    changed: false,
  })
  expect(indentDraftLines('😀', '😀', '😀', { start: 1, end: 1 }, 'indent')).toEqual({
    kind: 'draftInvalid',
  })
  expect(
    indentDraftLines('A\r  \nB', 'A\r  \nB', 'A\n  \nB', { start: 2, end: 2 }, 'outdent'),
  ).toEqual({ kind: 'draftLineBreaks' })
})
