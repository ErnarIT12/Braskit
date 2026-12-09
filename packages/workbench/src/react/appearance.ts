import { detectLanguage, type Language } from '@braskit/i18n'
import { useSyncExternalStore } from 'react'
import type { ClientSettings } from '../settings.ts'

/**
 * Sets the attributes that the style tokens key on: the theme, the density and the language.
 * It takes the document so that a popout window gets the same look as the main window.
 */
export function applyAppearance(
  doc: Document,
  settings: Pick<ClientSettings, 'theme' | 'density'>,
  language: Language,
  prefersDark: boolean,
): void {
  const root = doc.documentElement
  root.dataset.theme =
    settings.theme === 'system' ? (prefersDark ? 'dark' : 'light') : settings.theme
  root.dataset.density = settings.density
  root.lang = language
}

/** The interface language for the code of i18next, which may carry a region or capitals ('RU-RU'). */
export function interfaceLanguage(code: string): Language {
  return detectLanguage([code])
}

const DARK_QUERY = '(prefers-color-scheme: dark)'

function subscribe(onChange: () => void): () => void {
  const query = window.matchMedia(DARK_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

/** Whether the operating system asks for a dark theme; follows changes while mounted. */
export function usePrefersDark(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(DARK_QUERY).matches,
    () => false,
  )
}
