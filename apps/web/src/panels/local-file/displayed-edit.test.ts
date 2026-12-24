import { expect, test } from 'vitest'
import { textareaDisplayValue } from '../../review-handoff/selection-text.ts'
import { mergeDisplayedEdit } from './displayed-edit.ts'

test.each([
  ['a\r\n😀 b\r\nc', 'a\r\n😀 b\r\nc', 'a\n😀 B\nc', 'a\r\n😀 B\r\nc'],
  ['a\r\nb', 'a\r\nb', 'a\nnew\nb', 'a\r\nnew\r\nb'],
  ['a\rb', 'a\rb', 'a\nnew\nb', 'a\rnew\rb'],
  ['a\nb', 'a\nb', 'a\nnew\nb', 'a\nnew\nb'],
  ['source\r\noriginal', 'edited', 'edited\nagain', 'edited\r\nagain'],
  ['a\r\nb\rc', 'a\r\nb\rc', 'a\nb\nnew\nc', 'a\r\nb\rnew\nc'],
  ['a\r\na\nb', 'a\r\na\nb', 'a\nb', 'a\r\nb'],
  ['x\r\n😀\rz', 'x\r\n😀\rz', 'x\n😁\nz', 'x\r\n😁\rz'],
  ['x\r\n𐀀\rz', 'x\r\n𐀀\rz', 'x\n𐐀\nz', 'x\r\n𐐀\rz'],
  ['a', 'a', 'a\nb', 'a\nb'],
  ['', '', '\n', '\n'],
])('preserves raw displayed boundaries (%#)', (original, raw, shown, expected) => {
  expect(mergeDisplayedEdit(original, raw, shown)).toEqual({ kind: 'ready', draft: expected })
})

test('an unchanged display preserves mixed line endings exactly', () => {
  const raw = 'a\r\nb\rc\n😀'
  expect(mergeDisplayedEdit(raw, raw, textareaDisplayValue(raw))).toEqual({
    kind: 'ready',
    draft: raw,
  })
})

test('fails closed instead of fusing a bare CR and LF or silently changing display', () => {
  const raw = 'A\rX\nB'
  expect(mergeDisplayedEdit(raw, raw, 'A\n\nB')).toEqual({ kind: 'draftLineBreaks' })
  const mixed = 'a\r\nb\rc'
  expect(mergeDisplayedEdit(mixed, mixed, 'a\nb\n\nc')).toEqual({ kind: 'draftLineBreaks' })
})

test('bounds raw result including newly inserted CRLF code units and refuses malformed edits', () => {
  const raw = 'a'.repeat(19_998) + '\r\n'
  expect(mergeDisplayedEdit(raw, raw, 'a'.repeat(19_998) + '\nX')).toEqual({ kind: 'draftLimit' })
  expect(mergeDisplayedEdit('', '', 'a\n'.repeat(400))).toEqual({ kind: 'draftLimit' })
  expect(mergeDisplayedEdit('', '', 'x'.repeat(20_001))).toEqual({ kind: 'draftLimit' })
  for (const text of ['\ud800', '\0', '\r', '\r\n'])
    expect(mergeDisplayedEdit('', '', text)).toEqual({ kind: 'draftInvalid' })
  expect(mergeDisplayedEdit('\ud800', '', '')).toEqual({ kind: 'draftInvalid' })
  expect(mergeDisplayedEdit('', '\ud800', '')).toEqual({ kind: 'draftInvalid' })
})

function variants(atoms: string[], depth: number) {
  const all = ['']
  let layer = ['']
  for (let i = 0; i < depth; i++) {
    layer = layer.flatMap((part) => atoms.map((atom) => part + atom))
    all.push(...layer)
  }
  return all
}

test('every accepted bounded mixed-break edit has the exact new display', () => {
  let accepted = 0
  let fused = 0
  for (const raw of variants(['a', '\r', '\n', '😀'], 4))
    for (const shown of variants(['a', '\n', '😀', '😁'], 4)) {
      const result = mergeDisplayedEdit(raw, raw, shown)
      if (result.kind === 'ready') {
        accepted++
        if (
          textareaDisplayValue(result.draft) !== shown ||
          !result.draft.isWellFormed() ||
          (textareaDisplayValue(raw) === shown && result.draft !== raw)
        )
          throw Error('Inexact displayed edit')
      } else if (result.kind === 'draftLineBreaks') fused++
      else throw Error('Unexpected bounded edit refusal')
    }
  expect(accepted).toBe(115_825)
  expect(fused).toBe(456)
})
