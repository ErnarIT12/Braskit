import { expect, test } from 'vitest'
import { createI18n } from './index.ts'
import en from './locales/en.json' with { type: 'json' }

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
