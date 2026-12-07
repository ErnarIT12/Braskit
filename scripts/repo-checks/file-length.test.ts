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
test('reports allowances for files the limit does not apply to', () => {
  const message = 'not subject to the length limit; remove it from file-length-allowlist.json'
  for (const path of ['README.md', 'a.test.ts'])
    expect(checkFileLength([file(600, path)], { [path]: 600 })).toEqual([
      { check: 'file-length', file: path, message },
    ])
})
test('limits CSS files', () =>
  expect(checkFileLength([file(501, 'src/app.css')], {})).toHaveLength(1))
test('ignores files that are not sources', () =>
  expect(checkFileLength([file(501, 'docs/guide.md'), file(501, 'data/list.json')], {})).toEqual(
    [],
  ))
test('counts CRLF lines once', () => {
  const crlf = (count: number) => ({ path: 'src/app.ts', text: 'a\r\n'.repeat(count) })
  expect(checkFileLength([crlf(500)], {})).toEqual([])
  expect(checkFileLength([crlf(501)], {})).toHaveLength(1)
})
