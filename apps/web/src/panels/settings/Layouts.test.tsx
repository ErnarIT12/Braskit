import { cleanup, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { userPreset } from './fixtures.ts'
import { renderSettings, workbench } from './render.tsx'

// The context that the workbench gives its panels; the panel only reads it.
vi.mock('@braskit/workbench/react', async (importActual) => ({
  ...(await importActual<typeof import('@braskit/workbench/react')>()),
  useWorkbench: () => workbench.current,
}))

afterEach(cleanup)

const rows = () => screen.queryAllByTestId('preset-row')
const names = () =>
  rows().map((row) => row.querySelector('[data-testid="preset-name"]')!.textContent)

const FIRST = userPreset(1, 'Review')
const SECOND = userPreset(2, 'Focus on code')
const THIRD = userPreset(3, 'Wide')

test('lists the saved layouts, oldest first', () => {
  renderSettings({ presets: [THIRD, FIRST, SECOND] })
  expect(names()).toEqual(['Review', 'Focus on code', 'Wide'])
})

test('says so when there are no saved layouts', () => {
  renderSettings()
  expect(rows()).toEqual([])
  expect(screen.getByTestId('presets-empty')).toBeTruthy()
})

test('renaming keeps the other layouts and the layout itself', async () => {
  const { setUserPresets } = renderSettings({ presets: [FIRST, SECOND] })
  await userEvent.click(within(rows()[1]!).getByRole('button', { name: 'Rename' }))
  const field = screen.getByRole('textbox', { name: 'Layout name' })
  expect((field as HTMLInputElement).value).toBe('Focus on code')
  await userEvent.clear(field)
  await userEvent.type(field, '  Reading  {Enter}')
  expect(setUserPresets).toHaveBeenCalledExactlyOnceWith([FIRST, { ...SECOND, name: 'Reading' }])
})

test.each(['Review', '   '])('the name %j changes nothing', async (text) => {
  const { setUserPresets } = renderSettings({ presets: [FIRST] })
  await userEvent.click(screen.getByRole('button', { name: 'Rename' }))
  const field = screen.getByRole('textbox', { name: 'Layout name' })
  await userEvent.clear(field)
  await userEvent.type(field, `${text}{Enter}`)
  expect(setUserPresets).not.toHaveBeenCalled()
  expect(screen.queryByRole('textbox', { name: 'Layout name' })).toBeNull()
})

test('Escape leaves the editor without a change', async () => {
  const { setUserPresets } = renderSettings({ presets: [FIRST] })
  await userEvent.click(screen.getByRole('button', { name: 'Rename' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Layout name' }), 'x{Escape}')
  expect(screen.queryByRole('textbox', { name: 'Layout name' })).toBeNull()
  expect(setUserPresets).not.toHaveBeenCalled()
  expect(names()).toEqual(['Review'])
})

test('removing asks first and then drops only that layout', async () => {
  const { setUserPresets } = renderSettings({ presets: [FIRST, SECOND] })
  await userEvent.click(within(rows()[0]!).getByRole('button', { name: 'Remove' }))
  const dialog = screen.getByRole('alertdialog')
  expect(setUserPresets).not.toHaveBeenCalled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
  expect(setUserPresets).toHaveBeenCalledExactlyOnceWith([SECOND])
})

test('cancelling the question keeps the layout', async () => {
  const { setUserPresets } = renderSettings({ presets: [FIRST] })
  await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
  await userEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }),
  )
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(setUserPresets).not.toHaveBeenCalled()
})
