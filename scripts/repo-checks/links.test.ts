import { expect, test } from 'vitest'
import { checkLinks } from './links.ts'
const exists = (path: string) => ['docs/user/README.md', 'LICENSE'].includes(path)
test('reports missing image targets', () =>
  expect(checkLinks([{ path: 'README.md', text: '\n![image](missing.png)' }], exists)).toEqual([
    { check: 'links', file: 'README.md', line: 2, message: 'broken link: missing.png' },
  ]))
test('resolves relative targets with fragments and queries', () =>
  expect(
    checkLinks(
      [
        {
          path: 'docs/internals/README.md',
          text: '[u](../user/README.md#start) [l](../../LICENSE?download)',
        },
      ],
      exists,
    ),
  ).toEqual([]))
test('ignores external and same-document links', () =>
  expect(
    checkLinks(
      [
        {
          path: 'README.md',
          text: '[w](https://example.com) [m](mailto:a@example.com) [a](#local)',
        },
      ],
      exists,
    ),
  ).toEqual([]))
const readme = (text: string) => checkLinks([{ path: 'README.md', text }], exists)
test('ignores links inside fenced code blocks', () => {
  expect(readme('```\n[a](missing.md)\n```')).toEqual([])
  expect(readme('~~~md\n[a](missing.md)\n~~~')).toEqual([])
})
test('resumes checking after a closing fence', () =>
  expect(readme('````\r\n```\r\n[a](skipped.md)\r\n````  \r\n[b](missing.md)')).toEqual([
    { check: 'links', file: 'README.md', line: 5, message: 'broken link: missing.md' },
  ]))
test('does not open a fence on triple-backtick inline code', () =>
  expect(readme('```x``` is inline\n[a](missing.md)')).toEqual([
    { check: 'links', file: 'README.md', line: 2, message: 'broken link: missing.md' },
  ]))
test('ignores links inside inline code', () =>
  expect(readme('`[a](missing.md)` ``[b](`c`.md)`` [d](gone.md)').map((v) => v.message)).toEqual([
    'broken link: gone.md',
  ]))
const badge = '![License: MIT](https://img.shields.io/badge/license-MIT-blue)'
test('accepts a linked badge with an existing target', () =>
  expect(readme(`[${badge}](LICENSE)`)).toEqual([]))
test('checks the outer target of a linked image', () =>
  expect(readme(`[${badge}](MISSING)`).map((v) => v.message)).toEqual(['broken link: MISSING']))
test('checks the inner target of a linked image', () =>
  expect(readme('[![Logo](docs/missing.png)](LICENSE)').map((v) => v.message)).toEqual([
    'broken link: docs/missing.png',
  ]))
test('checks angle-bracket targets with spaces', () => {
  const checked: string[] = []
  checkLinks([{ path: 'README.md', text: '[a](<docs/my file.md>)' }], (path) => {
    checked.push(path)
    return true
  })
  expect(checked).toEqual(['docs/my file.md'])
})
test('rejects targets that leave the repository', () =>
  expect(
    checkLinks([{ path: 'README.md', text: '[x](../other/README.md) [y](..)' }], () => true).map(
      (v) => v.message,
    ),
  ).toEqual(['broken link: ../other/README.md', 'broken link: ..']))
test('accepts parent targets inside the repository', () =>
  expect(checkLinks([{ path: 'docs/a.md', text: '[x](../README.md)' }], () => true)).toEqual([]))
