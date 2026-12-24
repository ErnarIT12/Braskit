import { readdir } from 'node:fs/promises'
import { expect, type Page } from '@playwright/test'

/** A registered main workbench creates only an in-memory text draft. */
export async function exercisePackagedNewTextDraft(page: Page, projectFolder: string) {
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
}
