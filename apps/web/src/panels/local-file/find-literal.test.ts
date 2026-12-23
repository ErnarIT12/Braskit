import { expect, test } from 'vitest'
import { textareaDisplayValue } from '../../review-handoff/model.ts'
import {
  findLiteralMatches,
  replaceLiteralMatch,
  stepLiteralMatch,
  validLiteral,
} from './find-literal.ts'

test('matches are case-sensitive, literal, bounded and non-overlapping', () => {
  expect(findLiteralMatches('Aa a.*.* aa', 'a')).toEqual([
    { start: 1, end: 2 },
    { start: 3, end: 4 },
    { start: 9, end: 10 },
    { start: 10, end: 11 },
  ])
  expect(findLiteralMatches('Aa a.*.* aa', '.*')).toEqual([
    { start: 4, end: 6 },
    { start: 6, end: 8 },
  ])
  expect(findLiteralMatches('aaaa', 'aa')).toEqual([
    { start: 0, end: 2 },
    { start: 2, end: 4 },
  ])
  expect(findLiteralMatches('a', '')).toEqual([])
  expect(findLiteralMatches('a'.repeat(20001), 'a')).toEqual([])
  for (const text of ['\0', '\r', '\n', '\uD83D', 'x'.repeat(257)]) {
    expect(validLiteral(text)).toBe(false)
    expect(findLiteralMatches('😀' + text, text)).toEqual([])
  }
  expect(validLiteral('😀'.repeat(128))).toBe(true)
  expect(validLiteral('')).toBe(true)
})

test('previous and next use the native selection and wrap only within this draft', () => {
  const matches = findLiteralMatches('foo Foo foo foo', 'foo')
  expect(matches).toEqual([
    { start: 0, end: 3 },
    { start: 8, end: 11 },
    { start: 12, end: 15 },
  ])
  expect(stepLiteralMatch(matches, { start: 0, end: 0 }, 1)).toEqual(matches[0])
  expect(stepLiteralMatch(matches, matches[0]!, -1)).toEqual(matches[2])
  expect(stepLiteralMatch(matches, matches[2]!, 1)).toEqual(matches[0])
  expect(stepLiteralMatch(matches, { start: 4, end: 4 }, 1)).toEqual(matches[1])
  expect(stepLiteralMatch(matches, { start: 4, end: 4 }, -1)).toEqual(matches[0])
  expect(stepLiteralMatch([], { start: 0, end: 0 }, 1)).toBeNull()
})

test('one exact displayed match can be replaced without normalizing untouched raw line endings', () => {
  const raw = 'prefix\r\n😀foo\rfoo\r\nend'
  const displayed = textareaDisplayValue(raw)
  const matches = findLiteralMatches(raw, 'foo')
  expect(matches).toEqual([
    { start: 9, end: 12 },
    { start: 13, end: 16 },
  ])
  expect(replaceLiteralMatch(raw, displayed, 'foo', 'λ', matches[1]!)).toEqual({
    kind: 'ready',
    draft: 'prefix\r\n😀foo\rλ\r\nend',
  })
  expect(replaceLiteralMatch(raw, displayed, 'foo', '', matches[0]!)).toEqual({
    kind: 'ready',
    draft: 'prefix\r\n😀\rfoo\r\nend',
  })
  expect(replaceLiteralMatch(raw, displayed, 'foo', 'foo', matches[0]!)).toEqual({
    kind: 'ready',
    draft: raw,
  })
  expect(raw).toBe('prefix\r\n😀foo\rfoo\r\nend')
})

test('deletion never fuses two unselected line breaks into one', () => {
  for (const raw of ['A\rfoo\nB', '\rfoo\n']) {
    const displayed = textareaDisplayValue(raw)
    const match = findLiteralMatches(raw, 'foo')[0]!
    expect(replaceLiteralMatch(raw, displayed, 'foo', '', match)).toEqual({ kind: 'lineBreaks' })
    expect(replaceLiteralMatch(raw, displayed, 'foo', 'bar', match)).toEqual({
      kind: 'ready',
      draft: raw.replace('foo', 'bar'),
    })
  }
  for (const raw of ['A\r\nfoo\nB', 'A\rfoo\r\nB', 'A\nfoo\rB', 'A\rfoo\rB']) {
    expect(
      replaceLiteralMatch(
        raw,
        textareaDisplayValue(raw),
        'foo',
        '',
        findLiteralMatches(raw, 'foo')[0]!,
      ),
    ).toEqual({ kind: 'ready', draft: raw.replace('foo', '') })
  }
})

test('replacement refuses stale or split matches and never exceeds existing draft limits', () => {
  const raw = '😀a'
  const displayed = textareaDisplayValue(raw)
  expect(replaceLiteralMatch(raw, 'changed', 'a', 'x', { start: 2, end: 3 })).toEqual({
    kind: 'invalid',
  })
  expect(replaceLiteralMatch(raw, displayed, 'a', 'x', { start: 1, end: 3 })).toEqual({
    kind: 'invalid',
  })
  expect(replaceLiteralMatch(raw, displayed, '\uD83D', 'x', { start: 0, end: 1 })).toEqual({
    kind: 'invalid',
  })
  expect(replaceLiteralMatch(raw, displayed, 'a', '\uDE00', { start: 2, end: 3 })).toEqual({
    kind: 'invalid',
  })
  expect(replaceLiteralMatch(raw, displayed, 'a', '\0', { start: 2, end: 3 })).toEqual({
    kind: 'invalid',
  })
  expect(replaceLiteralMatch(raw, displayed, 'a', 'x'.repeat(257), { start: 2, end: 3 })).toEqual({
    kind: 'invalid',
  })
  const large = 'x'.repeat(19999) + 'a'
  expect(replaceLiteralMatch(large, large, 'a', 'aa', { start: 19999, end: 20000 })).toEqual({
    kind: 'limit',
  })
})
