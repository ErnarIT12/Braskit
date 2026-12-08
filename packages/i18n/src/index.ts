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

/** The first preferred locale that has a translation decides; English if none has one. */
export function detectLanguage(preferred: readonly string[]): Language {
  for (const locale of preferred) {
    const subtag = locale.split('-', 1)[0]?.toLowerCase()
    const language = LANGUAGES.find((candidate) => candidate === subtag)
    if (language) return language
  }
  return 'en'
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
