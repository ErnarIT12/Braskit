import { resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { setup, openSample, pickPng } from './sketch-test-host.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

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

test('selects real keyboard markup tools and preserves mixed history and project scope', async () => {
  const { boards, choose } = setup()
  const canvas = () => screen.getByRole('group', { name: 'Sketch board' })
  const key = (value: string, shiftKey = false) =>
    fireEvent.keyDown(canvas(), { key: value, shiftKey })
  const pen = () => screen.getByRole('button', { name: 'Freehand' })
  const rectangle = () => screen.getByRole('button', { name: 'Rectangle' })
  const arrow = () => screen.getByRole('button', { name: 'Arrow' })
  const undo = () => screen.getByRole('button', { name: 'Undo stroke' })
  const redo = () => screen.getByRole('button', { name: 'Redo stroke' })
  expect(pen().getAttribute('aria-pressed')).toBe('true')
  key('Enter')
  key('Enter')
  await userEvent.click(rectangle())
  expect(rectangle().getAttribute('aria-pressed')).toBe('true')
  expect(pen().getAttribute('aria-pressed')).toBe('false')
  key('Enter')
  key('ArrowRight', true)
  key('ArrowDown', true)
  const mark = '600,400 632,400 632,432 600,432 600,400'
  expect(canvas().querySelector('polyline')?.getAttribute('points')).toBe(mark)
  expect(boards.get('alpha')).toHaveLength(1)
  key('Enter')
  expect(boards.get('alpha')).toHaveLength(2)
  await userEvent.click(arrow())
  key('Enter')
  key('ArrowRight', true)
  key('Escape')
  expect(boards.get('alpha')).toHaveLength(2)
  key('Enter')
  key('ArrowRight', true)
  key('Enter')
  const all = boards.get('alpha')
  expect(all).toHaveLength(3)
  await userEvent.click(undo())
  expect(boards.get('alpha')).toHaveLength(2)
  key('Enter')
  key('Enter')
  // A zero-length arrow is not committed, so it must not discard redo history.
  expect(boards.canRedo('alpha')).toBe(true)
  await userEvent.click(redo())
  expect(boards.get('alpha')).toEqual(all)
  key('Enter')
  key('ArrowRight', true)
  choose('beta')
  expect(canvas().querySelector('polyline')).toBeNull()
  expect(pen().getAttribute('aria-pressed')).toBe('true')
  key('Enter')
  key('Enter')
  choose('alpha')
  expect(boards.get('alpha')).toEqual(all)
  expect(boards.get('beta')).toHaveLength(1)
  expect(canvas().querySelectorAll('polyline')).toHaveLength(2)
})

test('rectangle pointer draft stays normalized through resize and is cancelled safely', async () => {
  const { boards } = setup()
  const canvas = screen.getByRole('group', { name: 'Sketch board' })
  await userEvent.click(screen.getByRole('button', { name: 'Rectangle' }))
  let size = new DOMRect(0, 0, 600, 400)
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
      return size
    },
  })
  const down = () =>
    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      isPrimary: true,
      button: 0,
      clientX: 10,
      clientY: 10,
    })
  down()
  size = new DOMRect(0, 0, 1200, 800)
  const end = { pointerId: 1, isPrimary: true, clientX: 80, clientY: 60 }
  fireEvent.pointerMove(canvas, end)
  expect(canvas.querySelector('polyline')?.getAttribute('points')).toBe(
    '20,20 80,20 80,60 20,60 20,20',
  )
  fireEvent.keyDown(canvas, { key: 'Escape' })
  expect(captured).toBeNull()
  fireEvent.pointerUp(canvas, end)
  expect(boards.get('alpha')).toEqual([])
  expect(canvas.querySelector('polyline')).toBeNull()
  down()
  fireEvent.pointerMove(canvas, end)
  fireEvent.pointerCancel(canvas, end)
  expect(boards.get('alpha')).toEqual([])
  down()
  fireEvent.pointerUp(canvas, end)
  expect(boards.get('alpha')).toHaveLength(1)
  expect(canvas.querySelector('polyline')?.getAttribute('points')).toBe(
    '10,10 80,10 80,60 10,60 10,10',
  )
})

test('markup tool names are localized and current selection is accessible in Russian', async () => {
  setup('ru')
  const labels = resources.ru.translation.panel.sketch.tools
  const group = screen.getByRole('group', { name: labels.label })
  expect(group).toBeTruthy()
  for (const label of [labels.pen, labels.rectangle, labels.arrow])
    expect(label).toMatch(/\p{Script=Cyrillic}/u)
  const rectangle = screen.getByRole('button', { name: labels.rectangle })
  await userEvent.click(rectangle)
  expect(rectangle.getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('button', { name: labels.pen }).getAttribute('aria-pressed')).toBe(
    'false',
  )
})
