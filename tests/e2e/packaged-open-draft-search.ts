import { expect, type Locator } from '@playwright/test'

/** Exercise the local search against an inactive, edited draft, before any replacement. */
export async function exercisePackagedOpenDraftSearch(panel: Locator) {
  const page = panel.page()
  const draft = panel.getByRole('textbox', { name: 'Local draft' })
  const switcher = panel.getByRole('combobox', { name: 'Open files' })
  let chooserRequests = 0
  const observeChooser = () => {
    chooserRequests++
  }
  page.on('filechooser', observeChooser)
  try {
    await switcher.focus()
    await switcher.press('Home')
    await expect(panel.getByTestId('local-file-name')).toHaveText('fixture text.txt')
    await expect(draft).toHaveValue('edited locally\nend')
    await expect(switcher.locator('option')).toHaveCount(2)
    await expect(page.getByTestId('panel-agent')).toHaveCount(0)

    await panel.getByRole('button', { name: 'Search open drafts', exact: true }).click()
    const search = panel.getByRole('region', { name: 'Open draft search', exact: true })
    const query = search.getByRole('textbox', { name: 'Search literal text in open drafts' })
    await expect(query).toBeFocused()
    await query.fill('temporary')
    await expect(search.getByRole('listitem')).toHaveCount(1)
    const hit = search.getByRole('button', { name: /^2\. second\.txt · Line 1, column 8/ })
    await expect(hit.getByText('second temporary 😀', { exact: true })).toBeVisible()
    // Searching by itself neither switches the selected file nor edits its draft.
    await expect(panel.getByTestId('local-file-name')).toHaveText('fixture text.txt')
    await expect(draft).toHaveValue('edited locally\nend')
    await hit.click()
    await expect(panel.getByTestId('local-file-name')).toHaveText('second.txt')
    await expect(draft).toHaveValue('second temporary 😀\nend')
    await expect(draft).toBeFocused()
    const selection = () =>
      draft.evaluate((node) => {
        const area = node as unknown as {
          value: string
          selectionStart: number
          selectionEnd: number
        }
        return {
          start: area.selectionStart,
          end: area.selectionEnd,
          text: area.value.slice(area.selectionStart, area.selectionEnd),
        }
      })
    const expected = { start: 7, end: 16, text: 'temporary' }
    await expect.poll(selection).toEqual(expected)

    await search.getByRole('button', { name: 'Close draft search', exact: true }).click()
    await expect(search).toHaveCount(0)
    await expect(draft).toBeFocused()
    await expect.poll(selection).toEqual(expected)
    await expect(draft).toHaveValue('second temporary 😀\nend')
    const wrapping = panel.getByRole('checkbox', { name: 'Wrap long lines', exact: true })
    const nativeDraft = await draft.elementHandle()
    try {
      await expect(wrapping).toBeChecked()
      await expect(draft).toHaveAttribute('wrap', 'soft')
      await wrapping.uncheck()
      await expect(draft).toHaveAttribute('wrap', 'off')
      expect(await draft.evaluate((node, original) => node === original, nativeDraft)).toBe(true)
      await expect.poll(selection).toEqual(expected)
      await expect(draft).toHaveValue('second temporary 😀\nend')
      await wrapping.check()
      await expect(draft).toHaveAttribute('wrap', 'soft')
      expect(await draft.evaluate((node, original) => node === original, nativeDraft)).toBe(true)
      await expect.poll(selection).toEqual(expected)
    } finally {
      await nativeDraft?.dispose()
    }
    await draft.focus()
    const position = panel.getByRole('status', { name: 'Draft position' })
    await expect(position).toHaveText('Selection 1:8 to 1:17 (end exclusive, UTF-16)')
    await draft.press('Control+g')
    const go = panel.getByRole('form', { name: 'Go to draft position' })
    const line = go.getByRole('textbox', { name: 'Line', exact: true })
    const column = go.getByRole('textbox', { name: 'Column (UTF-16)' })
    await expect(line).toBeFocused()
    await expect(line).toHaveValue('1')
    await column.fill('19')
    await column.press('Enter')
    await expect(go.getByRole('alert')).toHaveText(
      'Choose an existing line and a valid column. Nothing changed.',
    )
    await expect.poll(selection).toEqual(expected)
    await line.fill('2')
    await column.fill('1')
    await column.press('Enter')
    await expect(go).toHaveCount(0)
    await expect(draft).toBeFocused()
    await expect.poll(selection).toEqual({ start: 20, end: 20, text: '' })
    await expect(position).toHaveText('Line 2, column 1 (UTF-16)')
    await expect(draft).toHaveValue('second temporary 😀\nend')
    await panel.getByRole('button', { name: 'Indent lines', exact: true }).click()
    await expect(draft).toHaveValue('second temporary 😀\n  end')
    await expect(draft).toBeFocused()
    await expect.poll(selection).toEqual({ start: 22, end: 22, text: '' })
    await panel.getByRole('button', { name: 'Outdent lines', exact: true }).click()
    await expect(draft).toHaveValue('second temporary 😀\nend')
    await expect(draft).toBeFocused()
    await expect.poll(selection).toEqual({ start: 20, end: 20, text: '' })
    await panel.getByRole('button', { name: 'Duplicate lines', exact: true }).click()
    await expect(draft).toHaveValue('second temporary 😀\nend\nend')
    await expect(draft).toBeFocused()
    await expect.poll(selection).toEqual({ start: 24, end: 24, text: '' })
    await expect(position).toHaveText('Line 3, column 1 (UTF-16)')
    await expect(switcher.locator('option')).toHaveCount(2)
    await expect(page.getByTestId('panel-agent')).toHaveCount(0)
    expect(chooserRequests).toBe(0)
  } finally {
    page.off('filechooser', observeChooser)
  }
}
