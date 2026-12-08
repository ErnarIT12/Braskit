import { expect, test } from 'vitest'
import { checkI18n } from './i18n.ts'

const path = (name: string) => `packages/i18n/src/locales/${name}.json`
const locale = (name: string, value: unknown) => ({
  path: path(name),
  text: JSON.stringify(value),
})
const en = {
  common: {
    save: 'Save',
    greet: 'Hello {{name}}',
    items_one: '{{count}} item',
    items_other: '{{count}} items',
  },
}
const ru = {
  common: {
    save: 'S',
    greet: 'H {{name}}',
    items_one: '{{count}} a',
    items_few: '{{count}} b',
    items_many: '{{count}} c',
    items_other: '{{count}} d',
  },
}
const check = (translation: unknown, source: unknown = en) =>
  checkI18n([locale('en', source), locale('ru', translation)]).map((violation) => violation.message)

test('accepts matching keys, placeholders and plural forms', () => expect(check(ru)).toEqual([]))

test('reports a key that only the translation has', () =>
  expect(check({ common: { ...ru.common, extra: 'x' } })).toEqual([
    'key "common.extra" is not in en.json',
  ]))

test('reports a key that the translation lacks', () => {
  const { save: _, ...rest } = ru.common
  expect(check({ common: rest })).toEqual(['key "common.save" from en.json is missing'])
})

test('reports different placeholders', () =>
  expect(check({ common: { ...ru.common, greet: 'H {{user}}' } })).toEqual([
    'placeholders of "common.greet" are {{user}}; en.json has {{name}}',
  ]))

test('reports a placeholder that was dropped', () =>
  expect(check({ common: { ...ru.common, greet: 'H' } })).toEqual([
    'placeholders of "common.greet" are none; en.json has {{name}}',
  ]))

test('compares placeholder names without their format or escaping flag', () =>
  expect(check({ common: { ...ru.common, greet: 'H {{- name, uppercase}}' } })).toEqual([]))

test('requires every Russian plural form', () => {
  const { items_few: _, ...rest } = ru.common
  expect(check({ common: rest })).toEqual(['plural form "common.items_few" is missing'])
})

test('requires plural forms when the translation has only the plain key', () =>
  expect(
    check({ common: { save: 'S', greet: 'H {{name}}', items: '{{count}} a' } }).sort(),
  ).toEqual([
    'plural form "common.items_few" is missing',
    'plural form "common.items_many" is missing',
    'plural form "common.items_one" is missing',
    'plural form "common.items_other" is missing',
  ]))

test('names the file at fault', () =>
  expect(checkI18n([locale('en', en), locale('ru', { common: {} })])[0]).toMatchObject({
    check: 'i18n',
    file: path('ru'),
  }))

test('reports a locale that is not valid JSON', () =>
  expect(checkI18n([locale('en', en), { path: path('ru'), text: '{' }])).toEqual([
    { check: 'i18n', file: path('ru'), message: 'not valid JSON' },
  ]))

test('ignores other JSON files', () =>
  expect(
    checkI18n([locale('en', en), { path: 'packages/i18n/package.json', text: '{"a":1}' }]),
  ).toEqual([]))

test('reports every locale that has no English one to be compared with', () =>
  expect(checkI18n([locale('de', en), locale('ru', ru)])).toEqual([
    { check: 'i18n', file: path('de'), message: 'en.json is missing' },
    { check: 'i18n', file: path('ru'), message: 'en.json is missing' },
  ]))

test('has nothing to report without locales', () => expect(checkI18n([])).toEqual([]))

test('does not call an unreadable English locale missing', () =>
  expect(checkI18n([{ path: path('en'), text: '{' }, locale('ru', ru)])).toEqual([
    { check: 'i18n', file: path('en'), message: 'not valid JSON' },
  ]))

test.each(['items_one', 'items_other'] as const)(
  'requires every English plural form when %s is dropped',
  (dropped) => {
    const common = Object.fromEntries(Object.entries(en.common).filter(([key]) => key !== dropped))
    expect(checkI18n([locale('en', { common }), locale('ru', ru)])).toEqual([
      { check: 'i18n', file: path('en'), message: `plural form "common.${dropped}" is missing` },
    ])
  },
)

test('requires every form of a plural that only the translation has', () =>
  expect(check({ common: { ...ru.common, save: undefined, save_one: 'S' } }).sort()).toEqual([
    'plural form "common.save_few" is missing',
    'plural form "common.save_many" is missing',
    'plural form "common.save_other" is missing',
  ]))
