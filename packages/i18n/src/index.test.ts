import { expect, test } from 'vitest'
import { createI18n, detectLanguage } from './index.ts'
import en from './locales/en.json' with { type: 'json' }
import ru from './locales/ru.json' with { type: 'json' }

test('returns an instance that translates immediately', () => {
  const i18n = createI18n('en')
  expect(i18n.isInitialized).toBe(true)
  expect(i18n.language).toBe('en')
  expect(i18n.t('app.name')).toBe(en.app.name)
})

test('checks translation keys against the English resources', () => {
  // The type check fails here if keys stop being verified: the directive would be unused.
  // @ts-expect-error the key does not exist
  expect(createI18n('en').t('no.such.key')).toBe('no.such.key')
})

test('translates into Russian', () => {
  expect(createI18n('ru').t('common.cancel')).toBe(ru.common.cancel)
  expect(ru.common.cancel).not.toBe(en.common.cancel)
})

test.each([
  [1, ru.common.items_one],
  [3, ru.common.items_few],
  [5, ru.common.items_many],
])('picks the Russian plural form for %i', (count, form) => {
  expect(createI18n('ru').t('common.items', { count })).toBe(
    form.replace('{{count}}', String(count)),
  )
})

test.each([
  [['ru-RU', 'en'], 'ru'],
  [['en-US', 'ru'], 'en'],
  [['uk'], 'en'],
  [[], 'en'],
  [['de-DE', 'ru'], 'ru'],
  [['RU'], 'ru'],
  [['rue'], 'en'],
])('detects the language of %j as %s', (preferred, language) => {
  expect(detectLanguage(preferred)).toBe(language)
})
