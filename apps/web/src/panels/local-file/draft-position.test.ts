import { expect, test } from 'vitest'
import { draftOffsetAt, draftPositionAt } from './draft-position.ts'

test('maps exact normalized one-based UTF-16 positions including empty/trailing lines', () => {
  const shown = '😀\t\n\nx\n'
  expect(draftPositionAt(shown, 0)).toEqual({ line: 1, column: 1 })
  expect(draftPositionAt(shown, 1)).toBeNull()
  expect(draftPositionAt(shown, 2)).toEqual({ line: 1, column: 3 })
  expect(draftPositionAt(shown, 3)).toEqual({ line: 1, column: 4 })
  expect(draftPositionAt(shown, 4)).toEqual({ line: 2, column: 1 })
  expect(draftPositionAt(shown, 5)).toEqual({ line: 3, column: 1 })
  expect(draftPositionAt(shown, 7)).toEqual({ line: 4, column: 1 })
  expect(draftOffsetAt(shown, '1', '2')).toBeNull()
  expect(draftOffsetAt(shown, '1', '3')).toBe(2)
  expect(draftOffsetAt(shown, '1', '4')).toBe(3)
  expect(draftOffsetAt(shown, '2', '1')).toBe(4)
  expect(draftOffsetAt(shown, '2', '2')).toBeNull()
  expect(draftOffsetAt(shown, '4', '1')).toBe(7)
  expect(draftOffsetAt(shown, '4', '2')).toBeNull()
  expect(draftOffsetAt('', '1', '1')).toBe(0)
})

test('strict bounds and no invalid raw offsets, fractional/scientific input or clamping', () => {
  for (const input of ['', '0', '-1', '+1', '1.5', '1e1', ' 1', '1 ', '100000', '一']) {
    expect(draftOffsetAt('a\nb', input, '1')).toBeNull()
    expect(draftOffsetAt('a\nb', '1', input)).toBeNull()
  }
  for (const offset of [-1, 4, 0.5, Infinity, NaN])
    expect(draftPositionAt('a\nb', offset)).toBeNull()
  for (const text of ['a\r\nb', '\ud800', '\0', 'a'.repeat(20_001), '\n'.repeat(400)]) {
    expect(draftPositionAt(text, 0)).toBeNull()
    expect(draftOffsetAt(text, '1', '1')).toBeNull()
  }
  expect(draftOffsetAt('a'.repeat(20_000), '1', '20001')).toBe(20_000)
  expect(draftOffsetAt('\n'.repeat(399), '400', '1')).toBe(399)
  expect(draftOffsetAt('a', '2', '1')).toBeNull()
  expect(draftOffsetAt('a', '1', '3')).toBeNull()
})

test('all valid offsets round-trip exactly on line boundaries, tabs, combining marks and emoji', () => {
  for (const text of ['', '\n', 'a\n\n', '👩‍💻\t', '\n😀\nÁ\n', 'plain']) {
    for (let offset = 0; offset <= text.length; offset++) {
      const at = draftPositionAt(text, offset)
      if (at) expect(draftOffsetAt(text, String(at.line), String(at.column))).toBe(offset)
      else expect(text.charCodeAt(offset - 1)).toBeGreaterThanOrEqual(0xd800)
    }
  }
})
