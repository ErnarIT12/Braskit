import { expect, test } from 'vitest'
import { checkLanguage } from './language.ts'
const text = 'Hello\n\u041f'
test('reports Cyrillic in public files', () =>
  expect(checkLanguage([{ path: 'README.md', text }])).toEqual([
    {
      check: 'language',
      file: 'README.md',
      line: 2,
      message:
        'Cyrillic text in a public file; public texts are English (only README.ru.md and the Russian locale may be Russian)',
    },
  ]))
test('allows the Russian readme', () =>
  expect(checkLanguage([{ path: 'README.ru.md', text }])).toEqual([]))
test('allows the Russian locale', () =>
  expect(checkLanguage([{ path: 'packages/i18n/src/locales/ru.json', text }])).toEqual([]))
test('reports Cyrillic in the English locale', () =>
  expect(checkLanguage([{ path: 'packages/i18n/src/locales/en.json', text }])).toHaveLength(1))
