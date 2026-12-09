import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { createRun } from './support.ts'

/** Runs a command from the palette. Items carry the id of their command, whatever the language. */
async function runCommand(page: Page, id: string): Promise<void> {
  await page.keyboard.press('Control+K')
  await page.locator(`[data-testid="palette"] [cmdk-item][data-value="${id}"]`).click()
}

async function openSettings(page: Page) {
  await runCommand(page, 'settings.open')
  const panel = page.getByTestId('panel-settings')
  await expect(panel).toBeVisible()
  return panel
}

/**
 * Waits until the settings file holds the change. The page writes it shortly after the change, but
 * a write that starts as the window closes may not get through, so a restart has to wait for this.
 */
async function settingsSaved(
  userData: string,
  holds: (settings: Record<string, unknown>) => boolean,
): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          const saved: unknown = JSON.parse(
            await readFile(join(userData, 'client-state', 'settings.json'), 'utf8'),
          )
          return typeof saved === 'object' && saved !== null && holds(saved as never)
        } catch {
          // Not written yet, or caught half-way: ask again.
          return false
        }
      },
      { timeout: 10_000 },
    )
    .toBe(true)
}

/** The text of the Russian interface, read from the shipped file. */
async function russian(key: string): Promise<string> {
  const file = fileURLToPath(new URL('../../packages/i18n/src/locales/ru.json', import.meta.url))
  const strings: unknown = JSON.parse(await readFile(file, 'utf8'))
  const found = key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        typeof node === 'object' && node !== null
          ? (node as Record<string, unknown>)[part]
          : undefined,
      strings,
    )
  if (typeof found !== 'string') throw new Error(`There is no text for ${key}`)
  return found
}

test('the theme stays after a restart', async () => {
  const run = createRun()
  await run.init()
  try {
    const first = await run.launch()
    const panel = await openSettings(first.page)
    await panel.locator('input[name="theme"][value="light"]').check()
    await expect(first.page.locator('html')).toHaveAttribute('data-theme', 'light')
    await settingsSaved(run.userData, (settings) => settings.theme === 'light')
    await first.app.close()

    const second = await run.launch()
    await expect(second.page.locator('html')).toHaveAttribute('data-theme', 'light')
    expect(run.errors).toEqual([])
  } finally {
    await run.dispose()
  }
})

test('the language changes at once and stays after a restart', async () => {
  const run = createRun()
  await run.init()
  try {
    const first = await run.launch()
    const status = (page: Page) => page.getByTestId('connection-status').getByRole('status')
    const panel = await openSettings(first.page)
    // Both languages are chosen in turn: the system language may be either of them.
    await panel.locator('input[name="language"][value="en"]').check()
    await expect(first.page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(status(first.page)).toHaveText('Connected')
    await settingsSaved(run.userData, (settings) => settings.language === 'en')
    await first.app.close()

    const second = await run.launch()
    await expect(second.page.locator('html')).toHaveAttribute('lang', 'en')
    const again = await openSettings(second.page)
    await again.locator('input[name="language"][value="ru"]').check()
    await expect(second.page.locator('html')).toHaveAttribute('lang', 'ru')
    await expect(status(second.page)).toHaveText(await russian('connection.open'))
    await settingsSaved(run.userData, (settings) => settings.language === 'ru')
    await second.app.close()

    const third = await run.launch()
    await expect(third.page.locator('html')).toHaveAttribute('lang', 'ru')
    await expect(status(third.page)).toHaveText(await russian('connection.open'))
    expect(run.errors).toEqual([])
  } finally {
    await run.dispose()
  }
})

test('a shortcut of the user opens the palette after a restart', async () => {
  const run = createRun()
  await run.init()
  try {
    const first = await run.launch()
    const panel = await openSettings(first.page)
    const row = panel.locator('[data-testid="shortcut-row"][data-command="workbench.palette"]')
    // The first button of the row changes the shortcut; the one that resets appears after it.
    await row.getByRole('button').first().click()
    await first.page.keyboard.press('Control+Shift+L')
    await expect(row.locator('kbd')).toHaveText(['Ctrl+Shift+L'])
    // The recording is the shortcut's own business: it did not open the palette.
    await expect(first.page.getByTestId('palette')).toHaveCount(0)
    await settingsSaved(
      run.userData,
      (settings) =>
        JSON.stringify(settings.keybindings) ===
        JSON.stringify([{ command: 'workbench.palette', key: 'Ctrl+Shift+L' }]),
    )
    await first.app.close()

    const second = await run.launch()
    await second.page.keyboard.press('Control+Shift+L')
    await expect(second.page.getByTestId('palette')).toBeVisible()
    expect(run.errors).toEqual([])
  } finally {
    await run.dispose()
  }
})
