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
