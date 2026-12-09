import { UserPreset } from '@braskit/workbench'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { userPreset } from './fixtures.ts'
import { renderSettings, workbench } from './render.tsx'

// The context that the workbench gives its panels; the panel only reads it.
vi.mock('@braskit/workbench/react', async (importActual) => ({
  ...(await importActual<typeof import('@braskit/workbench/react')>()),
  useWorkbench: () => workbench.current,
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const rows = () => screen.queryAllByTestId('preset-row')
const names = () =>
  rows().map((row) => row.querySelector('[data-testid="preset-name"]')!.textContent)

/** What the section announces: the live region inside the area of the saved layouts. */
const status = () =>
  within(screen.getByRole('region', { name: 'Saved layouts' })).getByRole('status').textContent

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

/** Clicks the export button and returns what the page handed to the download: name and text. */
async function exportedFile(): Promise<{
  name: string
  text: string
  revoked: ReturnType<typeof vi.fn>
}> {
  let blob: Blob | undefined
  const revoked = vi.fn()
  vi.spyOn(URL, 'createObjectURL').mockImplementation((object) => {
    blob = object as Blob
    return 'blob:braskit-test'
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoked)
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  // The address must outlive the click: the release is queued, not run at once.
  let release: (() => void) | undefined
  vi.spyOn(window, 'setTimeout').mockImplementation(((callback: () => void) => {
    release = callback
    return 0
  }) as unknown as typeof window.setTimeout)
  fireEvent.click(screen.getByRole('button', { name: 'Export' }))
  vi.mocked(window.setTimeout).mockRestore()
  const link = click.mock.contexts[0] as HTMLAnchorElement | undefined
  expect(link?.href).toBe('blob:braskit-test')
  expect(revoked).not.toHaveBeenCalled()
  release?.()
  return { name: link?.download ?? '', text: (await blob?.text()) ?? '', revoked }
}

const importFile = (content: string | Blob, name = 'layouts.json') =>
  userEvent.upload(
    screen.getByLabelText('Import layouts from a file'),
    new File([content], name, { type: 'application/json' }),
  )

test('exporting hands the layouts over as a JSON file and frees the address', async () => {
  renderSettings({ presets: [FIRST, SECOND] })
  const { name, text, revoked } = await exportedFile()
  expect(name).toBe('braskit-layouts.json')
  expect(UserPreset.array().parse(JSON.parse(text))).toEqual([FIRST, SECOND])
  expect(revoked).toHaveBeenCalledExactlyOnceWith('blob:braskit-test')
})

test('there is nothing to export without saved layouts', () => {
  renderSettings()
  expect((screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(true)
})

test('importing an exported file adds copies with new ids', async () => {
  const { setUserPresets } = renderSettings({ presets: [FIRST, SECOND] })
  const { text } = await exportedFile()
  await importFile(text)

  await waitFor(() => expect(setUserPresets).toHaveBeenCalledTimes(1))
  const next = setUserPresets.mock.calls[0]![0] as UserPreset[]
  expect(next).toHaveLength(4)
  expect(next.slice(0, 2)).toEqual([FIRST, SECOND])
  const [copyOfFirst, copyOfSecond] = next.slice(2) as [UserPreset, UserPreset]
  expect({ ...copyOfFirst, id: FIRST.id }).toEqual(FIRST)
  expect({ ...copyOfSecond, id: SECOND.id }).toEqual(SECOND)
  const ids = next.map((preset) => preset.id)
  expect(new Set(ids).size).toBe(4)
  expect(UserPreset.shape.id.safeParse(copyOfFirst.id).success).toBe(true)
  await waitFor(() => expect(status()).toBe('Imported 2 layouts.'))
})

test('a layout whose id is new keeps it', async () => {
  const { setUserPresets } = renderSettings({ presets: [FIRST] })
  await importFile(JSON.stringify([THIRD]))
  await waitFor(() => expect(setUserPresets).toHaveBeenCalledExactlyOnceWith([FIRST, THIRD]))
  await waitFor(() => expect(status()).toBe('Imported 1 layout.'))
})

test('an id that gets taken while the file is read gets a new one', async () => {
  const { setUserPresets, changePresets } = renderSettings({ presets: [FIRST] })
  const read = Promise.withResolvers<string>()
  const file = new File(['[]'], 'layouts.json', { type: 'application/json' })
  vi.spyOn(file, 'text').mockReturnValue(read.promise)
  await userEvent.upload(screen.getByLabelText('Import layouts from a file'), file)

  act(() => changePresets([FIRST, THIRD]))
  await act(async () => read.resolve(JSON.stringify([THIRD])))

  expect(setUserPresets).toHaveBeenCalledTimes(1)
  const next = setUserPresets.mock.calls[0]![0] as UserPreset[]
  expect(next.slice(0, 2)).toEqual([FIRST, THIRD])
  expect(next).toHaveLength(3)
  expect(next[2]!.id).not.toBe(THIRD.id)
  expect({ ...next[2], id: THIRD.id }).toEqual(THIRD)
})

test('the same id twice in one file gets a new id the second time', async () => {
  const { setUserPresets } = renderSettings()
  await importFile(JSON.stringify([THIRD, { ...THIRD, name: 'Again' }]))
  await waitFor(() => expect(setUserPresets).toHaveBeenCalledTimes(1))
  const [one, two] = setUserPresets.mock.calls[0]![0] as UserPreset[]
  expect(one).toEqual(THIRD)
  expect(two!.name).toBe('Again')
  expect(two!.id).not.toBe(THIRD.id)
})

test.each([
  ['text that is not JSON', '{"broken"', 'The file is not valid JSON.'],
  ['JSON that is not a list', '{"presets":[]}', 'The file does not contain Braskit layouts.'],
  [
    'a layout without a name',
    JSON.stringify([{ ...FIRST, name: '' }]),
    'The file does not contain Braskit layouts.',
  ],
  [
    'one bad layout among good ones',
    JSON.stringify([FIRST, { id: 'x' }]),
    'The file does not contain Braskit layouts.',
  ],
])('%s is refused with a message and nothing changes', async (_label, content, message) => {
  const { setUserPresets } = renderSettings({ presets: [SECOND] })
  await importFile(content)
  expect((await screen.findByRole('alert')).textContent).toBe(message)
  expect(setUserPresets).not.toHaveBeenCalled()
  expect(names()).toEqual(['Focus on code'])
})

test('a file over the limit is refused before it is read', async () => {
  const { setUserPresets } = renderSettings()
  const big = new File([new Uint8Array(1024 * 1024 + 1)], 'big.json', { type: 'application/json' })
  const read = vi.spyOn(big, 'text')
  await userEvent.upload(screen.getByLabelText('Import layouts from a file'), big)
  expect((await screen.findByRole('alert')).textContent).toBe('The file is larger than 1 MB.')
  expect(read).not.toHaveBeenCalled()
  expect(setUserPresets).not.toHaveBeenCalled()
})

test('a file that cannot be read is refused', async () => {
  const { setUserPresets } = renderSettings()
  const file = new File(['[]'], 'layouts.json', { type: 'application/json' })
  vi.spyOn(file, 'text').mockRejectedValue(new Error('disk gone'))
  await userEvent.upload(screen.getByLabelText('Import layouts from a file'), file)
  expect((await screen.findByRole('alert')).textContent).toBe('The file could not be read.')
  expect(setUserPresets).not.toHaveBeenCalled()
})

test('an empty list changes nothing and says so', async () => {
  const { setUserPresets } = renderSettings()
  await importFile('[]')
  await waitFor(() => expect(status()).toBe('The file has no layouts.'))
  expect(setUserPresets).not.toHaveBeenCalled()
})

test('the same file can be chosen again after an error', async () => {
  const { setUserPresets } = renderSettings()
  await importFile('{"broken"')
  await screen.findByRole('alert')
  await importFile(JSON.stringify([THIRD]))
  await waitFor(() => expect(setUserPresets).toHaveBeenCalledTimes(1))
  expect(screen.queryByRole('alert')).toBeNull()
})
