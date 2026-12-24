import { resources } from '@braskit/i18n'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { renderSettings, workbench } from './render.tsx'

// The context that the workbench gives its panels; the panel only reads it.
vi.mock('@braskit/workbench/react', async (importActual) => ({
  ...(await importActual<typeof import('@braskit/workbench/react')>()),
  useWorkbench: () => workbench.current,
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-density')
  document.documentElement.removeAttribute('lang')
})

const choice = (name: string, value: string) =>
  document.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!

test('shows the current theme, density and language', () => {
  renderSettings({ initial: { theme: 'dark', density: 'compact', language: 'ru' } })
  expect(choice('theme', 'dark').checked).toBe(true)
  expect(choice('density', 'compact').checked).toBe(true)
  expect(choice('language', 'ru').checked).toBe(true)
})

test('follows the system until a language is chosen', () => {
  renderSettings()
  expect(choice('theme', 'system').checked).toBe(true)
  expect(choice('density', 'comfortable').checked).toBe(true)
  expect(choice('language', 'system').checked).toBe(true)
})

test('choosing a theme changes the theme of the document and is saved', async () => {
  const { settings, written } = renderSettings({ initial: { theme: 'dark' } })
  expect(document.documentElement.dataset.theme).toBe('dark')
  await userEvent.click(screen.getByRole('radio', { name: 'Light' }))
  expect(settings.getState().theme).toBe('light')
  expect(document.documentElement.dataset.theme).toBe('light')
  expect(written).toHaveBeenLastCalledWith(expect.objectContaining({ theme: 'light' }))
})

test('choosing a density is applied and saved', async () => {
  const { settings, written } = renderSettings()
  await userEvent.click(screen.getByRole('radio', { name: 'Compact' }))
  expect(settings.getState().density).toBe('compact')
  expect(document.documentElement.dataset.density).toBe('compact')
  expect(written).toHaveBeenCalledTimes(1)
})

test('choosing a language switches the interface without a restart', async () => {
  const { settings, i18n } = renderSettings()
  expect(screen.getByRole('heading', { name: 'Language' })).toBeTruthy()
  await userEvent.click(screen.getByRole('radio', { name: 'Russian' }))
  await waitFor(() => expect(i18n.language).toBe('ru'))
  expect(settings.getState().language).toBe('ru')
  expect(document.documentElement.lang).toBe('ru')
  expect(
    screen.getByRole('heading', {
      level: 2,
      name: resources.ru.translation.panel.settings.language.title,
    }),
  ).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Language' })).toBeNull()
})

test('the system choice follows the languages of the browser', async () => {
  vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['ru-RU', 'en'])
  const { settings, i18n } = renderSettings({ initial: { language: 'en' } })
  await userEvent.click(choice('language', 'system'))
  await waitFor(() => expect(i18n.language).toBe('ru'))
  expect(settings.getState().language).toBeNull()
})

test('shared settings displays real app input limits but requires a project for measured usage navigation', () => {
  renderSettings()
  expect(screen.getByRole('region', { name: 'Usage & app limits' })).toBeTruthy()
  for (const count of ['100,000', '8,000', '1,000', '2,000'])
    expect(screen.getByText(count + ' UTF-16 units')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Open Review chat' })).toHaveProperty('disabled', true)
  expect(screen.getByRole('button', { name: 'Open local file' })).toHaveProperty('disabled', true)
  expect(
    screen.getByText(
      'API spending and remaining quota are unknown. No ChatGPT subscription is connected.',
    ),
  ).toBeTruthy()
})
