import { expect, test } from 'vitest'
import type { LocalFile } from './local-draft-state.ts'
import {
  validDraftCopyName,
  permitsDraftCopyName,
  suggestedDraftCopyName,
} from './draft-copy-name.ts'

const imported = (name: string, id = 0): LocalFile => ({
  id,
  name,
  size: 1,
  original: 'x',
  draft: 'x',
})
test('portable text and source names allow bounded Unicode including canonical decompositions', () => {
  for (const name of [
    'example.copy.ts',
    'a.d.ts',
    'notes 2.md',
    'draft_2.txt',
    '\u00e9.ts',
    'e\u0301.ts',
    '\u6e90\u7801.ts',
    'x'.repeat(116) + '.tsx',
  ])
    expect(validDraftCopyName(name)).toBe(true)
  for (const name of [
    '',
    '.',
    '..',
    '.hidden.ts',
    '../draft.ts',
    'folder/draft.ts',
    'folder\\draft.ts',
    'C:note.ts',
    'AUX.txt',
    'con.foo.ts',
    'COM\u00b9.ts',
    'LPT\uff12.ts',
    'file..ts',
    'file .ts',
    'file. ts',
    'file.ts ',
    'file.ts.',
    'file\u202e.ts',
    'file\u200d.ts',
    'file\u034f.ts',
    '\ud800.ts',
    'bad\0.txt',
    'bad*.ts',
    'file.exe',
    'file.lnk',
    'x'.repeat(117) + '.tsx',
    '\u6e90'.repeat(60) + '.ts',
    '\u00e9'.repeat(60) + '.ts',
  ])
    expect(validDraftCopyName(name), JSON.stringify(name)).toBe(false)
})
test('suggestions preserve a supported extension and avoid canonical open display name collisions, not paths', () => {
  const a = imported('example.ts'),
    b = imported('example.copy.ts', 1),
    c = imported('braskit-draft-copy.ts', 2)
  expect(suggestedDraftCopyName(a)).toBe('example.copy.ts')
  expect(suggestedDraftCopyName(imported('example.d.ts'))).toBe('example.copy.d.ts')
  expect(suggestedDraftCopyName(imported('\u6e90\u7801.ts'))).toBe('\u6e90\u7801.copy.ts')
  expect(suggestedDraftCopyName(imported('CON.txt'))).toBe('braskit-draft-copy.txt')
  expect(permitsDraftCopyName('EXAMPLE.TS', a)).toBe(false)
  expect(permitsDraftCopyName('e\u0301.ts', imported('\u00e9.ts'))).toBe(false)
  expect(permitsDraftCopyName('EXAMPLE.COPY.TS', a, [a, b])).toBe(false)
  expect(suggestedDraftCopyName(a, [a, b])).toBe('braskit-draft-copy.ts')
  expect(suggestedDraftCopyName(a, [a, b, c])).toBe('braskit-draft-copy-2.ts')
  const local: LocalFile = {
    id: 3,
    name: 'untitled-4.txt',
    size: 0,
    original: '',
    draft: '',
    untitled: true,
  }
  expect(suggestedDraftCopyName(local)).toBe('untitled-4.txt')
  expect(permitsDraftCopyName('untitled-4.txt', local)).toBe(true)
  expect(
    permitsDraftCopyName('untitled-4.txt', local, [local, imported('UNTITLED-4.TXT', 4)]),
  ).toBe(false)
})
