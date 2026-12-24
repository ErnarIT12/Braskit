import { expect, test } from 'vitest'
import {
  MAX_REPLACEMENT_TEXT,
  proposeReplacement,
  selectedReplacementText,
  validReplacementText,
} from './replacement-model.ts'
import { textareaDisplayValue } from './selection-text.ts'

test('replaces only a selected displayed range and preserves other raw line endings and units', () => {
  const raw = 'first\r\nold 😀\r\nline\rlast\ufeff\nend'
  const displayed = textareaDisplayValue(raw)
  const selection = selectedReplacementText(raw, displayed, 6, 12)!
  expect(selection.text).toBe('old 😀')
  expect(proposeReplacement(raw, displayed, selection, 'new\ntext')).toEqual({
    kind: 'ready',
    draft: 'first\r\nnew\ntext\r\nline\rlast\ufeff\nend',
  })
  expect(proposeReplacement(raw, displayed, selection, 'old 😀')).toEqual({ kind: 'unchanged' })
  expect(proposeReplacement(raw, displayed, { ...selection, text: 'forged' }, 'text')).toEqual({
    kind: 'invalid',
  })
})

test('refuses an equal display without normalizing selected raw CRLF', () => {
  const raw = 'x\r\nline1\r\nline2\r\nend'
  const shown = textareaDisplayValue(raw)
  const selection = selectedReplacementText(raw, shown, 2, 13)!
  expect(selection.text).toBe('line1\nline2')
  expect(proposeReplacement(raw, shown, selection, selection.text)).toEqual({ kind: 'unchanged' })
})

test('rejects stale DOM, invalid ranges and hidden or malformed selected text', () => {
  const raw = 'A😀B\u202eC\ufeffD'
  expect(selectedReplacementText(raw, raw, 1, 2)).toBeNull()
  expect(selectedReplacementText(raw, raw, 2, 3)).toBeNull()
  expect(selectedReplacementText(raw, raw, 3, 6)).toBeNull()
  expect(selectedReplacementText(raw, raw + 'different', 0, 1)).toBeNull()
  for (const text of ['\r', '\0', '\u202e', '\ufeff', '\x7f', '\u2028', '\ud800', ' \t\n']) {
    expect(validReplacementText(text)).toBe(false)
    expect(validReplacementText(`a${text}b`)).toBe(text === ' \t\n')
  }
  expect(validReplacementText('literal <script>\n\tα😀')).toBe(true)
  expect(validReplacementText('x'.repeat(MAX_REPLACEMENT_TEXT))).toBe(true)
  expect(validReplacementText('x'.repeat(MAX_REPLACEMENT_TEXT + 1))).toBe(false)
})

test('rejects CR/LF fusion and edit-size and line-count limits', () => {
  const raw = 'prefix\n\rold\nsuffix'
  const shown = textareaDisplayValue(raw)
  const selected = selectedReplacementText(raw, shown, 8, 11)!
  expect(selected.text).toBe('old')
  expect(proposeReplacement(raw, shown, selected, '\nnew')).toEqual({ kind: 'lineBreaks' })
  const large = 'a'.repeat(20_000)
  const beginning = selectedReplacementText(large, large, 0, 1)!
  expect(proposeReplacement(large, large, beginning, 'be')).toEqual({ kind: 'limit' })
  const lines = Array(400).fill('a').join('\n')
  expect(
    proposeReplacement(lines, lines, selectedReplacementText(lines, lines, 0, 1)!, 'b\nc'),
  ).toEqual({
    kind: 'limit',
  })
})

test('refuses invisible default-ignorable characters and nonordinary spaces in selected fragments', () => {
  for (const hidden of ['\u034f', '\u115f', '\u1160', '\u3164', '\ufe0f', '\u00a0'])
    expect(validReplacementText(`a${hidden}b`)).toBe(false)
  expect(validReplacementText('ordinary a\u0301 and tab\tnewline\n')).toBe(true)
})
