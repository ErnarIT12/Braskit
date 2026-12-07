import { expect, test } from 'vitest'
import { checkFileLength } from './file-length.ts'
const file = (count: number, path = 'src/app.ts') => ({ path, text: 'a\n'.repeat(count) })
test('counts source lines including a terminated last line', () =>
  expect(checkFileLength([file(501)], {})).toEqual([
    { check: 'file-length', file: 'src/app.ts', message: '501 lines; limit is 500' },
  ]))
test('ignores test sources', () =>
  expect(checkFileLength([file(900, 'view.test.tsx')], {})).toEqual([]))
test('ratchets listed files', () => {
  expect(checkFileLength([file(600)], { 'src/app.ts': 600 })).toEqual([])
  expect(checkFileLength([file(601)], { 'src/app.ts': 600 })).toHaveLength(1)
})
test('reports obsolete allowances', () =>
  expect(
    checkFileLength([file(500)], { 'src/app.ts': 600, 'gone.ts': 700 }).map((v) => v.message),
  ).toEqual([
    'within the limit now; remove it from file-length-allowlist.json',
    'file no longer exists; remove it from file-length-allowlist.json',
  ]))
