// @vitest-environment jsdom
import { expect, test } from 'vitest'
import { applyAppearance, interfaceLanguage } from './appearance.ts'

const html = (doc: Document) => doc.documentElement

test('an explicit theme, the density and the language become attributes of the document', () => {
  applyAppearance(document, { theme: 'light', density: 'compact' }, 'ru', true)
  expect(html(document).dataset.theme).toBe('light')
  expect(html(document).dataset.density).toBe('compact')
  expect(html(document).lang).toBe('ru')

  applyAppearance(document, { theme: 'dark', density: 'comfortable' }, 'en', false)
  expect(html(document).dataset.theme).toBe('dark')
  expect(html(document).dataset.density).toBe('comfortable')
  expect(html(document).lang).toBe('en')
})

test('the system theme follows the preference of the operating system', () => {
  const settings = { theme: 'system', density: 'comfortable' } as const
  applyAppearance(document, settings, 'en', true)
  expect(html(document).dataset.theme).toBe('dark')
  applyAppearance(document, settings, 'en', false)
  expect(html(document).dataset.theme).toBe('light')
})

test('another document, such as the one of a popout window, is set up the same way', () => {
  const popout = document.implementation.createHTMLDocument('popout')
  applyAppearance(popout, { theme: 'system', density: 'compact' }, 'ru', true)
  expect(html(popout).dataset.theme).toBe('dark')
  expect(html(popout).dataset.density).toBe('compact')
  expect(html(popout).lang).toBe('ru')
})

test('the language code of i18next maps to a language of the interface whatever its case or region', () => {
  expect(interfaceLanguage('ru')).toBe('ru')
  expect(interfaceLanguage('RU-RU')).toBe('ru')
  expect(interfaceLanguage('en-US')).toBe('en')
  expect(interfaceLanguage('de')).toBe('en')
})
