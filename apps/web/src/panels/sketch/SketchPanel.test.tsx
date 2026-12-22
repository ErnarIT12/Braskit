import { createI18n, resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, test, vi } from 'vitest'
import { WorkbenchProjectContext } from '../../providers.tsx'
import { SketchBoardsContext } from './context.ts'
import { createSketchBoards } from './model.ts'
import { sketchPanel } from './SketchPanel.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function setup(language: 'en' | 'ru' = 'en') {
  const boards = createSketchBoards()
  const i18n = createI18n(language)
  const Panel = sketchPanel.component
  function view(project: string | null) {
    return (
      <I18nextProvider i18n={i18n}>
        <SketchBoardsContext value={boards}>
          <WorkbenchProjectContext value={project}>
            <Panel
              key={project}
              panelId="sketch"
              params={{}}
              api={{ setTitle() {}, close() {}, updateParams() {} }}
            />
          </WorkbenchProjectContext>
        </SketchBoardsContext>
      </I18nextProvider>
    )
  }
  const { rerender } = render(view('alpha'))
  return { boards, choose: (project: string | null) => rerender(view(project)) }
}

test('draws before commit, cancels a draft, and keeps projects separate across remounts', () => {
  const { boards, choose } = setup()
  const canvas = () => screen.getByRole('group', { name: 'Sketch board' })
  function key(value: string) {
    fireEvent.keyDown(canvas(), { key: value })
  }
  key('Enter')
  key('ArrowDown')
  expect(canvas().querySelector('polyline')).not.toBeNull()
  expect(boards.get('alpha')).toEqual([])
  key('Escape')
  expect(canvas().querySelector('polyline')).toBeNull()
  key('Enter')
  key('ArrowRight')
  key('Enter')
  const alpha = canvas().querySelector('polyline')?.getAttribute('points')
  expect(alpha).toBeTruthy()

  choose('beta')
  expect(canvas().querySelector('polyline')).toBeNull()
  key('Enter')
  key('ArrowUp')
  key('Enter')
  expect(canvas().querySelector('polyline')?.getAttribute('points')).not.toBe(alpha)
  choose('alpha')
  expect(canvas().querySelector('polyline')?.getAttribute('points')).toBe(alpha)
})

test('clear confirmation discards drawing and redo only in the current board', async () => {
  const { boards } = setup()
  act(() => {
    boards.add('alpha', [{ x: 1, y: 2 }])
    boards.add('alpha', [{ x: 3, y: 4 }])
    boards.add('beta', [{ x: 5, y: 6 }])
    boards.undo('beta')
  })
  await userEvent.click(screen.getByRole('button', { name: 'Undo stroke' }))
  expect(boards.get('alpha')).toHaveLength(1)
  const trigger = screen.getByRole('button', { name: 'Clear board…' })
  await userEvent.click(trigger)
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
  await userEvent.keyboard('{Escape}')
  expect(document.activeElement).toBe(trigger)
  expect(boards.get('alpha')).toHaveLength(1)
  expect(boards.canRedo('alpha')).toBe(true)
  await userEvent.click(trigger)
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(boards.get('alpha')).toHaveLength(1)
  expect(boards.canRedo('alpha')).toBe(true)
  await userEvent.click(trigger)
  await userEvent.click(screen.getByRole('button', { name: 'Clear board and history' }))
  expect(boards.get('alpha')).toEqual([])
  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Sketch board' }))
  expect(boards.canRedo('alpha')).toBe(false)
  expect(boards.canRedo('beta')).toBe(true)
})

test('redo buttons and focus recover when the last available action is used', async () => {
  const { boards, choose } = setup('ru')
  const user = userEvent.setup()
  const labels = resources.ru.translation.panel.sketch
  for (const label of [labels.undo, labels.redo, labels.clear, labels.clearPrompt, labels.clearYes])
    expect(label).toMatch(/\p{Script=Cyrillic}/u)
  const undo = () => screen.getByRole('button', { name: labels.undo }) as HTMLButtonElement
  const redo = () => screen.getByRole('button', { name: labels.redo }) as HTMLButtonElement
  const clear = () => screen.getByRole('button', { name: labels.clear }) as HTMLButtonElement
  const canvas = () => screen.getByTestId('sketch-canvas')
  const stroke = [{ x: 10, y: 20 }]
  expect(redo().disabled).toBe(true)
  act(() => boards.add('alpha', stroke))
  act(() => undo().focus())
  await user.keyboard('{Enter}')
  expect(undo().disabled).toBe(true)
  expect(redo().disabled).toBe(false)
  expect(clear().disabled).toBe(false)
  expect(document.activeElement).toBe(canvas())

  choose('beta')
  expect(redo().disabled).toBe(true)
  choose('alpha')
  expect(redo().disabled).toBe(false)
  act(() => redo().focus())
  await user.keyboard('{Enter}')
  expect(boards.get('alpha')).toEqual([stroke])
  expect(redo().disabled).toBe(true)
  expect(document.activeElement).toBe(canvas())

  await user.click(undo())
  await user.click(clear())
  expect(screen.getByRole('group', { name: labels.clearPrompt })).toBeTruthy()
  await user.click(screen.getByRole('button', { name: labels.clearYes }))
  expect(redo().disabled).toBe(true)
  expect(clear().disabled).toBe(true)
  expect(document.activeElement).toBe(canvas())
})

test('canvas shortcuts accept Russian physical keys and leave drafts and other controls alone', () => {
  const { boards } = setup()
  const canvas = screen.getByTestId('sketch-canvas')
  const tool = screen.getByRole('button', { name: 'Select a sample area' })
  const stroke = [{ x: 10, y: 20 }]
  act(() => boards.add('alpha', stroke))
  const undo = { key: '\u044f', code: 'KeyZ', ctrlKey: true }
  fireEvent.keyDown(tool, undo)
  fireEvent.keyDown(canvas, { ...undo, isComposing: true })
  fireEvent.keyDown(canvas, { ...undo, altKey: true })
  fireEvent.keyDown(canvas, { ...undo, repeat: true })
  expect(boards.get('alpha')).toEqual([stroke])

  fireEvent.keyDown(canvas, undo)
  expect(boards.get('alpha')).toEqual([])
  expect(boards.canRedo('alpha')).toBe(true)
  const redoOnMac = { key: '\u042f', code: 'KeyZ', shiftKey: true, metaKey: true }
  fireEvent.keyDown(canvas, { key: 'Enter' })
  fireEvent.keyDown(canvas, redoOnMac)
  expect(boards.get('alpha')).toEqual([])
  fireEvent.keyDown(canvas, { key: 'Escape' })
  expect(boards.canRedo('alpha')).toBe(true)
  fireEvent.keyDown(canvas, redoOnMac)
  expect(boards.get('alpha')).toEqual([stroke])

  fireEvent.keyDown(canvas, undo)
  fireEvent.keyDown(canvas, { key: '\u043d', code: 'KeyY', ctrlKey: true })
  expect(boards.get('alpha')).toEqual([stroke])
  fireEvent.keyDown(canvas, undo)
  fireEvent.keyDown(canvas, { key: 'Enter' })
  fireEvent.keyDown(canvas, { key: 'Enter' })
  expect(boards.get('alpha')).toEqual([[{ x: 600, y: 400 }]])
  expect(boards.canRedo('alpha')).toBe(false)
})

test('focuses a valid primary stroke for shortcuts, shows its draft, and ignores other pointers', () => {
  const { boards } = setup()
  const canvas = screen.getByRole('group', { name: 'Sketch board' })
  let captured: number | null = null
  Object.assign(canvas, {
    setPointerCapture(pointerId: number) {
      captured = pointerId
    },
    hasPointerCapture(pointerId: number) {
      return captured === pointerId
    },
    releasePointerCapture() {
      captured = null
    },
    getBoundingClientRect() {
      return new DOMRect(0, 0, 600, 400)
    },
  })
  const tool = screen.getByRole('button', { name: 'Select a sample area' })
  act(() => tool.focus())
  fireEvent.pointerDown(canvas, {
    pointerId: 2,
    isPrimary: false,
    button: 0,
    clientX: 10,
    clientY: 10,
  })
  fireEvent.pointerDown(canvas, {
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: -10,
    clientY: 10,
  })
  expect(document.activeElement).toBe(tool)
  expect(captured).toBeNull()
  fireEvent.pointerDown(canvas, {
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: 10,
    clientY: 10,
  })
  expect(document.activeElement).toBe(canvas)
  fireEvent.pointerMove(canvas, { pointerId: 1, isPrimary: true, clientX: 20, clientY: 15 })
  expect(canvas.querySelector('polyline')?.getAttribute('points')).toBe('20,20 40,30')
  fireEvent.pointerUp(canvas, { pointerId: 2, isPrimary: false, clientX: 500, clientY: 300 })
  expect(captured).toBe(1)
  expect(boards.get('alpha')).toHaveLength(0)
  fireEvent.pointerUp(canvas, { pointerId: 1, isPrimary: true, clientX: 30, clientY: 20 })
  expect(captured).toBeNull()
  expect(boards.get('alpha')).toEqual([
    [
      { x: 20, y: 20 },
      { x: 40, y: 30 },
      { x: 60, y: 40 },
    ],
  ])
  fireEvent.keyDown(canvas, { key: 'z', code: 'KeyZ', ctrlKey: true })
  expect(boards.get('alpha')).toEqual([])
  expect(boards.canRedo('alpha')).toBe(true)
  fireEvent.keyDown(canvas, { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true })
  expect(boards.get('alpha')).toHaveLength(1)
  fireEvent.pointerDown(canvas, {
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: 30,
    clientY: 30,
  })
  fireEvent.pointerCancel(canvas, { pointerId: 1, isPrimary: true })
  expect(captured).toBeNull()
  expect(boards.get('alpha')).toHaveLength(1)
  fireEvent.pointerDown(canvas, {
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: 30,
    clientY: 30,
  })
  fireEvent.lostPointerCapture(canvas, { pointerId: 2, isPrimary: false })
  expect(captured).toBe(1)
  captured = null
  fireEvent.lostPointerCapture(canvas, { pointerId: 1, isPrimary: true })
  expect(boards.get('alpha')).toHaveLength(1)
})

async function openSample() {
  await userEvent.click(screen.getByRole('button', { name: 'Select a sample area' }))
  return screen.getByRole('group', { name: 'Sample area preview' })
}

test('selects and clears an area from the keyboard and returns focus to the sketch board', async () => {
  setup()
  const sample = await openSample()
  expect(document.activeElement).toBe(sample)
  fireEvent.keyDown(sample, { key: 'Enter' })
  expect(screen.getByRole('status').textContent).toContain('First corner set')
  fireEvent.keyDown(sample, { key: 'ArrowRight', shiftKey: true })
  fireEvent.keyDown(sample, { key: 'ArrowDown', shiftKey: true })
  fireEvent.keyDown(sample, { key: 'Enter' })
  expect(screen.getByTestId('sample-region-selected').getAttribute('x')).toBe('600')
  expect(screen.getByRole('status').textContent).toContain('32 × 32 preview units')

  fireEvent.keyDown(sample, { key: 'Enter' })
  fireEvent.keyDown(sample, { key: 'ArrowLeft', shiftKey: true })
  await userEvent.click(screen.getByRole('button', { name: 'Cancel selection' }))
  expect(screen.getByTestId('sample-region-selected').getAttribute('x')).toBe('600')
  expect(screen.queryByTestId('sample-region-draft')).toBeNull()

  fireEvent.keyDown(sample, { key: 'Enter' })
  fireEvent.keyDown(sample, { key: 'Escape' })
  expect(screen.getByRole('status').textContent).toContain('32 × 32 preview units')

  await userEvent.click(screen.getByRole('button', { name: 'Clear area' }))
  expect(screen.queryByTestId('sample-region-selected')).toBeNull()
  expect(document.activeElement).toBe(sample)
  await userEvent.click(screen.getByRole('button', { name: 'Back to drawing' }))
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Select a sample area' }))
})

test('two clicks select reversed corners; a tiny replacement and a fresh scope cannot inherit it', async () => {
  const { choose, boards } = setup()
  const sample = await openSample()
  sample.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400)
  fireEvent.click(sample, { clientX: 500, clientY: 300 })
  fireEvent.pointerMove(sample, {
    clientX: -10,
    clientY: 410,
    pointerType: 'mouse',
    isPrimary: true,
  })
  const draft = screen.getByTestId('sample-region-draft')
  expect(draft.getAttribute('x')).toBe('0')
  expect(draft.getAttribute('height')).toBe('200')
  fireEvent.click(sample, { clientX: 100, clientY: 50 })
  const selected = () => screen.getByTestId('sample-region-selected')
  expect(selected().getAttribute('x')).toBe('200')
  expect(selected().getAttribute('y')).toBe('100')
  expect(selected().getAttribute('width')).toBe('800')
  expect(selected().getAttribute('height')).toBe('500')
  fireEvent.click(sample, { clientX: 110, clientY: 55 })
  fireEvent.click(sample, { clientX: 111, clientY: 56 })
  expect(screen.getByRole('status').textContent).toContain('too small')
  expect(selected().getAttribute('width')).toBe('800')
  expect(boards.get('alpha')).toEqual([])

  await userEvent.click(screen.getByRole('button', { name: 'Back to drawing' }))
  await openSample()
  expect(screen.queryByTestId('sample-region-selected')).toBeNull()
  choose('beta')
  await openSample()
  expect(screen.getByRole('status').textContent).toBe('No area selected.')
  choose('alpha')
  await openSample()
  expect(screen.queryByTestId('sample-region-selected')).toBeNull()
})

// Offline generated 200×100 still PNG with solid RGB pixels; no user file or filename.
const SOLID_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAMgAAABkCAIAAABM5OhcAAABG0lEQVR4nO3SQQkAIADAQLsZ0nw2sYRDkIMLsMfGXhOuG88L+JKxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLxAH6YDlK7VHCmAAAAABJRU5ErkJggg=='

function pickPng(valid = true) {
  const input = screen.getByLabelText('Choose local PNG…')
  const bytes = valid
    ? Uint8Array.from(atob(SOLID_PNG), (c) => c.charCodeAt(0))
    : new Uint8Array(24)
  const file = new File([bytes], 'should-not-be-displayed.png', { type: 'image/png' })
  // jsdom has no Blob.arrayBuffer in some versions. The offline fixture supplies exact bytes.
  Object.defineProperty(file, 'arrayBuffer', { value: () => Promise.resolve(bytes.buffer) })
  fireEvent.change(input, { target: { files: [file] } })
}

test('loads only the chosen PNG, fits it inside the preview, and discards it on reset', async () => {
  const { boards } = setup()
  const image = { width: 200, height: 100, close: vi.fn() }
  const decode = vi.fn().mockResolvedValue(image)
  const drawImage = vi.fn()
  const context = { drawImage, globalCompositeOperation: 'source-over' }
  drawImage.mockImplementation(() => {
    expect(context.globalCompositeOperation).toBe('copy')
  })
  vi.stubGlobal('createImageBitmap', decode)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  )

  await openSample()
  pickPng(false)
  expect(await screen.findByText(/Could not preview this PNG/)).toBeTruthy()
  expect(decode).not.toHaveBeenCalled()
  pickPng()
  const preview = await screen.findByRole('group', { name: 'Local PNG preview' })
  expect(decode).toHaveBeenCalledTimes(1)
  expect(drawImage).toHaveBeenCalledWith(image, 0, 100, 1200, 600)
  expect(context.globalCompositeOperation).toBe('source-over')
  expect(image.close).toHaveBeenCalledTimes(1)
  expect(document.body.textContent).not.toContain('should-not-be-displayed.png')
  expect(screen.queryByText('Sample screen')).toBeNull()

  preview.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400)
  fireEvent.click(preview, { clientX: 10, clientY: 30 })
  expect(screen.getByRole('status').textContent).toBe('No area selected.')
  fireEvent.click(preview, { clientX: 60, clientY: 60 })
  fireEvent.click(preview, { clientX: 120, clientY: 110 })
  expect(screen.getByRole('status').textContent).toBe('Selected area: 20 × 17 image pixels.')

  pickPng(false)
  expect(await screen.findByText(/The previous PNG stays visible/)).toBeTruthy()
  expect(screen.getByRole('group', { name: 'Local PNG preview' })).toBe(preview)
  expect(screen.getByRole('status').textContent).toBe('Selected area: 20 × 17 image pixels.')
  expect(drawImage).toHaveBeenCalledTimes(1)

  let complete: (bitmap: object) => void = () => {}
  decode.mockImplementationOnce(
    () =>
      new Promise<object>((done) => {
        complete = done
      }),
  )
  drawImage.mockImplementationOnce(() => {
    throw new Error('Canvas paint failed')
  })
  pickPng()
  expect(await screen.findByText(/Selection is paused/)).toBeTruthy()
  fireEvent.keyDown(preview, { key: 'Enter' })
  fireEvent.click(preview, { clientX: 140, clientY: 110 })
  expect(screen.getByRole('status').textContent).toBe('Selected area: 20 × 17 image pixels.')
  const failed = { width: 200, height: 100, close: vi.fn() }
  await act(async () => {
    complete(failed)
  })
  expect(await screen.findByText(/Could not preview this PNG/)).toBeTruthy()
  expect(screen.getByRole('status').textContent).toBe('Selected area: 20 × 17 image pixels.')
  expect(failed.close).toHaveBeenCalledTimes(1)

  const replacement = { width: 200, height: 100, close: vi.fn() }
  decode.mockResolvedValueOnce(replacement)
  pickPng()
  expect(await screen.findByText(/Local PNG loaded/)).toBeTruthy()
  expect(screen.queryByTestId('sample-region-selected')).toBeNull()
  expect(replacement.close).toHaveBeenCalledTimes(1)

  await userEvent.click(screen.getByRole('button', { name: 'Use built-in sample' }))
  expect(screen.getByText('Sample screen')).toBeTruthy()
  expect(screen.queryByTestId('sample-region-selected')).toBeNull()
  expect(boards.get('alpha')).toEqual([])
  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Sample area preview' }))
})

test('a slow PNG never paints or changes another project after the preview remounts', async () => {
  const { choose } = setup()
  let resolve: (bitmap: object) => void = () => {}
  const decode = vi.fn().mockImplementationOnce(
    () =>
      new Promise<object>((done) => {
        resolve = done
      }),
  )
  const drawImage = vi.fn()
  vi.stubGlobal('createImageBitmap', decode)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D)
  await openSample()
  pickPng()
  await waitFor(() => expect(decode).toHaveBeenCalledTimes(1))
  const old = { width: 200, height: 100, close: vi.fn() }
  choose('beta')
  await openSample()
  pickPng()
  expect(await screen.findByText(/Another PNG is still loading/)).toBeTruthy()
  await act(async () => {
    resolve(old)
  })
  await waitFor(() => expect(old.close).toHaveBeenCalledTimes(1))
  expect(drawImage).not.toHaveBeenCalled()
  expect(screen.getByText('Sample screen')).toBeTruthy()

  const current = { width: 200, height: 100, close: vi.fn() }
  decode.mockResolvedValueOnce(current)
  pickPng()
  expect(await screen.findByText(/Local PNG loaded/)).toBeTruthy()
  expect(drawImage).toHaveBeenCalledTimes(1)
  expect(current.close).toHaveBeenCalledTimes(1)
  choose('alpha')
  await openSample()
  expect(screen.getByText('Sample screen')).toBeTruthy()
  expect(screen.queryByText(/Local PNG loaded/)).toBeNull()
})
