import { readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, type Page, type ElectronApplication } from '@playwright/test'
import type { WebContents } from 'electron'

/** A registered main workbench creates only an in-memory text draft. */
export async function exercisePackagedNewTextDraft(
  page: Page,
  projectFolder: string,
  desktop: ElectronApplication,
) {
  // A genuine new text draft in the registered main workbench never invokes a file picker
  // or creates a file in the registered folder; compare uses only its empty local baseline.
  const local = page.getByTestId('panel-local-file')
  const tools = page.getByRole('navigation', { name: 'Workbench tools' })
  let fileChoosers = 0
  const observeChooser = () => {
    fileChoosers++
  }
  page.on('filechooser', observeChooser)
  try {
    await tools.getByRole('button', { name: 'Local file', exact: true }).click()
    await local.getByRole('button', { name: 'New text draft', exact: true }).click()
    const textDraft = local.getByRole('textbox', { name: 'Local draft', exact: true })
    await expect(local.getByTestId('local-file-name')).toHaveText(/^untitled-\d+\.txt$/)
    await expect(
      local.getByText('New text draft · not a file on disk', { exact: true }),
    ).toBeVisible()
    await expect(textDraft).toHaveValue('')
    await textDraft.fill('temporary new text')
    await local.getByRole('button', { name: 'Compare with empty draft', exact: true }).click()
    await expect(local.getByTestId('local-file-diff')).toContainText('+ temporary new text')
    await local.getByRole('button', { name: 'Clear draft text', exact: true }).click()
    await expect(textDraft).toHaveValue('')
    await local.getByRole('button', { name: 'Close draft', exact: true }).click()
    await expect(textDraft).toHaveCount(0)
    expect(await readdir(projectFolder)).toEqual([])
    expect(fileChoosers).toBe(0)
  } finally {
    page.off('filechooser', observeChooser)
  }
  await exerciseNamedDraftCopy(page, projectFolder, desktop)
}

async function exerciseNamedDraftCopy(
  page: Page,
  projectFolder: string,
  desktop: ElectronApplication,
) {
  // Synthetic sibling files only; this harness sets a path solely for its own isolated copy.
  const fixtureRoot = dirname(projectFolder),
    source = join(fixtureRoot, 'named-fixture.ts'),
    copy = join(fixtureRoot, 'named-output.ts')
  const original = 'const value = "😀";\r\nexport {};\r\n',
    edited = 'const value = "reviewed 😀";\nexport {};\n',
    raw = edited.replace(/\n/g, '\r\n')
  await writeFile(source, original)
  const win = await desktop.browserWindow(page)
  const gate = await win.evaluateHandle((win, path) => {
    const state = { armed: false, count: 0, result: 'waiting' }
    const contents: WebContents = win.webContents
    contents.session.on('will-download', (event, item, origin) => {
      state.count++
      if (
        !state.armed ||
        state.count !== 1 ||
        origin !== contents ||
        !item.getURL().startsWith('blob:') ||
        item.getFilename() !== 'named-reviewed.ts'
      ) {
        event.preventDefault()
        state.result = 'unexpected'
        return
      }
      item.setSavePath(path)
      item.once('done', (_event, result) => {
        state.result = result
      })
    })
    return state
  }, copy)
  const local = page.getByTestId('panel-local-file'),
    draft = local.getByRole('textbox', { name: 'Local draft', exact: true }),
    launch = () => local.getByRole('button', { name: 'Download draft copy as…', exact: true }),
    preview = local.getByRole('region', { name: 'Download named draft copy', exact: true }),
    field = preview.getByRole('textbox', { name: 'Suggested filename', exact: true }),
    confirm = preview.getByRole('button', { name: 'Request download', exact: true })
  try {
    const chooser = page.waitForEvent('filechooser')
    await local.getByLabel('Choose local text files', { exact: true }).click()
    await (await chooser).setFiles([source])
    await expect(local.getByTestId('local-file-name')).toHaveText('named-fixture.ts')
    await expect(draft).toHaveValue(original.replace(/\r\n/g, '\n'))
    await draft.fill(edited)
    await local.getByRole('button', { name: 'Compare draft', exact: true }).click()
    await expect(local.getByTestId('local-file-diff')).toContainText(
      '+ const value = "reviewed 😀";',
    )
    await launch().click()
    await expect(field).toHaveValue('named-fixture.copy.ts')
    await field.fill('../escape.ts')
    await expect(confirm).toBeDisabled()
    expect(await gate.evaluate((s) => s.count)).toBe(0)
    await preview.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(preview).toHaveCount(0)
    expect(await gate.evaluate((s) => s.count)).toBe(0)
    await launch().click()
    await expect(field).toHaveValue('named-fixture.copy.ts')
    await field.fill('named-fixture.ts')
    await expect(confirm).toBeDisabled()
    await field.fill('named-reviewed.ts')
    await expect(confirm).toBeEnabled()
    expect(await gate.evaluate((s) => s.count)).toBe(0)
    await gate.evaluate((s) => {
      s.armed = true
    })
    await confirm.click()
    await expect.poll(() => gate.evaluate((s) => s.result)).toBe('completed')
    expect(await gate.evaluate((s) => s.count)).toBe(1)
    expect(await readFile(copy)).toEqual(Buffer.from(raw, 'utf8'))
    expect(await readFile(source)).toEqual(Buffer.from(original, 'utf8'))
    await expect(draft).toHaveValue(edited)
    await expect(local.getByTestId('local-file-diff')).toContainText(
      '+ const value = "reviewed 😀";',
    )
    await local.getByRole('button', { name: 'Reset draft', exact: true }).click()
    await local.getByRole('button', { name: 'Clear file', exact: true }).click()
    await expect(draft).toHaveCount(0)
    expect(await readdir(projectFolder)).toEqual([])
    expect(await gate.evaluate((s) => s.count)).toBe(1)
  } finally {
    await gate.dispose()
    await win.dispose()
  }
}
