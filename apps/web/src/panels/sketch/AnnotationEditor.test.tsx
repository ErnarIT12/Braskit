import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { stubDraftUrls } from '../local-file/download-test-urls.ts'
import { fixtureBlob, fixtureBytes, blobBytes } from './preview-png-fixture.ts'
import { setup, openSample, pickPng } from './sketch-test-host.tsx'
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const open = () => screen.getByRole('button', { name: 'Annotate selection' })
const editor = () => within(screen.getByRole('region', { name: 'Annotated selection' }))
const marked = () =>
  editor().getByRole('group', { name: 'Annotated selection canvas' }) as HTMLCanvasElement
const prepare = () => editor().getByRole('button', { name: 'Prepare annotated PNG' })
const download = () => editor().getByRole('button', { name: 'Download annotated PNG' })
const ready = () => screen.findByText('Annotated PNG ready (20 × 17 pixels).')
function drawMark() {
  const surface = marked()
  fireEvent.keyDown(surface, { key: 'Enter' })
  fireEvent.keyDown(surface, { key: 'ArrowRight', shiftKey: true })
  fireEvent.keyDown(surface, { key: 'ArrowDown', shiftKey: true })
  fireEvent.keyDown(surface, { key: 'Enter' })
}
async function crop(strict = false) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const h = setup('en', strict),
    close = vi.fn(),
    drawImage = vi.fn(),
    stroke = vi.fn()
  vi.stubGlobal(
    'createImageBitmap',
    vi
      .fn()
      .mockResolvedValueOnce({ width: 200, height: 100, close })
      .mockResolvedValue({ width: 20, height: 17, close }),
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return {
      canvas: this,
      drawImage,
      stroke,
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      strokeStyle: 'black',
      globalCompositeOperation: 'source-over',
      imageSmoothingEnabled: true,
      lineCap: 'round',
      lineJoin: 'round',
      lineWidth: 1,
    } as unknown as CanvasRenderingContext2D
  })
  const computed = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = computed(element, pseudo)
    if (element.getAttribute('data-testid') === 'sketch-annotation-raster') {
      const get = style.getPropertyValue.bind(style)
      Object.defineProperty(style, 'getPropertyValue', {
        configurable: true,
        value: (name: string) =>
          name === '--bk-color-annotation-outline'
            ? 'black'
            : name === '--bk-color-annotation-ink'
              ? 'white'
              : get(name),
      })
    }
    return style
  })
  await openSample()
  pickPng()
  const full = await screen.findByRole('group', { name: 'Local PNG preview' })
  full.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400)
  fireEvent.click(full, { clientX: 60, clientY: 60 })
  fireEvent.click(full, { clientX: 120, clientY: 110 })
  await userEvent.click(screen.getByRole('button', { name: 'Preview selection' }))
  const raw = (await screen.findByRole('img', { name: 'Selected region' })) as HTMLCanvasElement
  return { ...h, raw, drawImage, stroke }
}
test('annotates only a separate raster and resumes a fresh unmarked copy, with a distinct one-shot marked download', async () => {
  const h = await crop(),
    { create, revoke } = stubDraftUrls()
  create.mockReturnValue('blob:braskit-test')
  const links: HTMLAnchorElement[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    links.push(this)
  })
  const encode = vi
    .spyOn(HTMLCanvasElement.prototype, 'toBlob')
    .mockImplementation((callback) => callback(fixtureBlob(true)))
  await userEvent.click(screen.getByRole('button', { name: 'Prepare PNG copy' }))
  await screen.findByText('PNG copy ready (20 × 17 pixels).')
  const oldRaw = screen.getByRole('button', { name: 'Download preview PNG' })
  await userEvent.click(open())
  expect(marked()).not.toBe(h.raw)
  expect(marked().width).toBe(20)
  expect(marked().height).toBe(17)
  expect(h.drawImage).toHaveBeenCalledWith(h.raw, 0, 0)
  expect(prepare()).toHaveProperty('disabled', true)
  fireEvent.click(oldRaw)
  expect(create).not.toHaveBeenCalled()
  drawMark()
  expect(h.stroke).toHaveBeenCalled()
  expect(prepare()).toHaveProperty('disabled', false)
  expect(h.raw.width).toBe(20)
  expect(h.raw.height).toBe(17)
  let done: BlobCallback = () => {}
  encode.mockImplementationOnce((callback) => {
    done = callback
  })
  await userEvent.click(prepare())
  await screen.findByText('Preparing the marked PNG…')
  const stale = download()
  await userEvent.click(editor().getByRole('button', { name: 'Undo mark' }))
  expect(prepare()).toHaveProperty('disabled', true)
  const bytes = fixtureBlob()
  const read = vi.spyOn(bytes, 'arrayBuffer')
  await act(async () => done(bytes))
  fireEvent.click(stale)
  expect(read).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  await userEvent.click(editor().getByRole('button', { name: 'Redo mark' }))
  await userEvent.click(prepare())
  await ready()
  expect(create).not.toHaveBeenCalled()
  await userEvent.click(download())
  expect(links.map((link) => link.download)).toEqual(['braskit-annotated-selection.png'])
  expect(await blobBytes(create.mock.calls[0]![0] as Blob)).toEqual(fixtureBytes())
  await waitFor(() => expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:braskit-test'))
  const oldMarked = marked()
  await userEvent.click(editor().getByRole('button', { name: 'Back to unmarked preview' }))
  expect(oldMarked.width).toBe(1)
  expect(screen.queryByRole('region', { name: 'Annotated selection' })).toBeNull()
  expect(screen.getByRole('img', { name: 'Selected region' })).toBe(h.raw)
  expect(screen.getByRole('button', { name: 'Download preview PNG' })).toHaveProperty(
    'disabled',
    true,
  )
  expect(screen.getByRole('button', { name: 'Prepare PNG copy' })).toHaveProperty('disabled', false)
  expect(h.boards.get('alpha')).toEqual([])
  expect(h.call).toHaveBeenCalledTimes(1)
})
test.each(['visibility', 'connection', 'project', 'popout', 'back'] as const)(
  'retired %s annotation cannot use a late encode or old download',
  async (event) => {
    const h = await crop(),
      { create } = stubDraftUrls()
    await userEvent.click(open())
    drawMark()
    const surface = marked()
    let done: BlobCallback = () => {}
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
      done = callback
    })
    await userEvent.click(prepare())
    await screen.findByText('Preparing the marked PNG…')
    const oldDownload = download()
    if (event === 'visibility')
      act(() => {
        h.show(false)
        h.show(true)
      })
    else if (event === 'connection')
      act(() => {
        const old = h.connection.getState()
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(old, true)
      })
    else if (event === 'project') {
      h.choose('beta')
      h.choose('alpha')
    } else if (event === 'popout')
      act(() => {
        h.move(true)
        h.move(false)
      })
    else await userEvent.click(editor().getByRole('button', { name: 'Back to unmarked preview' }))
    const bytes = fixtureBlob(),
      read = vi.spyOn(bytes, 'arrayBuffer')
    await act(async () => done(bytes))
    fireEvent.click(oldDownload)
    expect(read).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(surface.width).toBe(1)
    expect(screen.queryByText('Annotated PNG ready (20 × 17 pixels).')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Annotated selection' })).toBeNull()
    if (event === 'visibility' || event === 'back') {
      await userEvent.click(open())
      expect(prepare()).toHaveProperty('disabled', true)
      expect(marked()).not.toBe(surface)
    }
  },
)
test('Clear marks retires a prepared copy without changing the raw crop or standalone drawing', async () => {
  const h = await crop(),
    { create } = stubDraftUrls()
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) =>
    callback(fixtureBlob()),
  )
  await userEvent.click(open())
  drawMark()
  await userEvent.click(prepare())
  await ready()
  const stale = download()
  await userEvent.click(editor().getByRole('button', { name: 'Clear marks' }))
  expect(prepare()).toHaveProperty('disabled', true)
  expect(download()).toHaveProperty('disabled', true)
  expect(stale.isConnected).toBe(false)
  fireEvent.click(stale)
  expect(create).not.toHaveBeenCalled()
  expect(h.raw.width).toBe(20)
  expect(h.raw.height).toBe(17)
  expect(h.boards.get('alpha')).toEqual([])
})
test('the built-in sample has no annotation editor', async () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  setup()
  const surface = await openSample()
  fireEvent.keyDown(surface, { key: 'Enter' })
  fireEvent.keyDown(surface, { key: 'ArrowLeft', shiftKey: true })
  fireEvent.keyDown(surface, { key: 'ArrowUp', shiftKey: true })
  fireEvent.keyDown(surface, { key: 'Enter' })
  await userEvent.click(screen.getByRole('button', { name: 'Preview selection' }))
  expect(screen.queryByRole('button', { name: 'Annotate selection' })).toBeNull()
})

test('strict effect remount can draw and prepare a distinct marked preview', async () => {
  await crop(true)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) =>
    callback(fixtureBlob()),
  )
  await userEvent.click(open())
  drawMark()
  expect(prepare()).toHaveProperty('disabled', false)
  await userEvent.click(prepare())
  await ready()
})

test('raw Back control from before annotation cannot close the new raw view', async () => {
  const h = await crop()
  const before = screen.getByRole('button', { name: 'Back to selection' })
  await userEvent.click(open())
  await userEvent.click(editor().getByRole('button', { name: 'Back to unmarked preview' }))
  expect(before.isConnected).toBe(false)
  fireEvent.click(before)
  expect(screen.getByRole('img', { name: 'Selected region' })).toBe(h.raw)
  expect(screen.getByRole('button', { name: 'Back to selection' })).not.toBe(before)
})

test('hiding and restoring the raw crop revokes pending and prepared output without losing the raster', async () => {
  const h = await crop()
  const { create } = stubDraftUrls()
  let done: BlobCallback = () => {}
  const encode = vi
    .spyOn(HTMLCanvasElement.prototype, 'toBlob')
    .mockImplementationOnce((callback) => {
      done = callback
    })
  const rawPrepare = () => screen.getByRole('button', { name: 'Prepare PNG copy' })
  const rawDownload = () => screen.getByRole('button', { name: 'Download preview PNG' })
  await userEvent.click(rawPrepare())
  const oldPrepare = rawPrepare()
  await act(async () => {
    h.show(false)
    h.show(true)
  })
  const blob = fixtureBlob()
  const read = vi.spyOn(blob, 'arrayBuffer')
  await act(async () => done(blob))
  expect(read).not.toHaveBeenCalled()
  expect(oldPrepare.isConnected).toBe(false)
  expect(rawPrepare()).toHaveProperty('disabled', false)
  expect(rawDownload()).toHaveProperty('disabled', true)
  expect(screen.getByRole('img', { name: 'Selected region' })).toBe(h.raw)
  encode.mockImplementation((callback) => callback(fixtureBlob()))
  await userEvent.click(rawPrepare())
  await screen.findByText('PNG copy ready (20 × 17 pixels).')
  const oldDownload = rawDownload()
  act(() => {
    h.show(false)
    h.show(true)
  })
  expect(oldDownload.isConnected).toBe(false)
  fireEvent.click(oldDownload)
  expect(create).not.toHaveBeenCalled()
  expect(rawPrepare()).toHaveProperty('disabled', false)
  expect(rawDownload()).toHaveProperty('disabled', true)
  await userEvent.click(rawPrepare())
  await screen.findByText('PNG copy ready (20 × 17 pixels).')
  expect(rawDownload()).toHaveProperty('disabled', false)
  expect(h.raw.width).toBe(20)
  expect(h.raw.height).toBe(17)
})
