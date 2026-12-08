import { createInstance, type i18n } from 'i18next'
import en from './locales/en.json' with { type: 'json' }
import ru from './locales/ru.json' with { type: 'json' }
// Imported so that the key types also apply in the packages that consume this one.
import './types.ts'

export type { i18n, TFunction } from 'i18next'

export const LANGUAGES = ['en', 'ru'] as const
export type Language = (typeof LANGUAGES)[number]

export const resources = {
  en: { translation: en },
  ru: { translation: ru },
}

/** A separate instance that is ready to translate when this function returns. */
export function createI18n(language: Language): i18n {
  const instance = createInstance()
  void instance.init({
    lng: language,
    fallbackLng: 'en',
    resources,
    initAsync: false,
    interpolation: { escapeValue: false },
  })
  return instance
}
