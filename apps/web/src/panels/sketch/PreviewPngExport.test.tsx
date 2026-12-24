import { resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { stubDraftUrls } from '../local-file/download-test-urls.ts'
import { blobBytes, fixtureBlob, fixtureBytes } from './preview-png-fixture.ts'
import { openSample, pickPng, setup } from './sketch-test-host.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function openCrop() {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const close = vi.fn()
  vi.stubGlobal(
    'createImageBitmap',
    vi
      .fn()
      .mockResolvedValueOnce({ width: 200, height: 100, close })
      .mockResolvedValue({ width: 20, height: 17, close }),
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  await openSample()
  pickPng()
  const full = await screen.findByRole('group', { name: 'Local PNG preview' })
  full.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400)
  fireEvent.click(full, { clientX: 60, clientY: 60 })
  fireEvent.click(full, { clientX: 120, clientY: 110 })
  await userEvent.click(screen.getByRole('button', { name: 'Preview selection' }))
  return await screen.findByRole('img', { name: 'Selected region' })
}

const prepare = () => screen.getByRole('button', { name: 'Prepare PNG copy' })
const download = () => screen.getByRole('button', { name: 'Download preview PNG' })
const ready = () => screen.findByText('PNG copy ready (20 × 17 pixels).')

test('two explicit clicks copy only the shown local raster, without original metadata', async () => {
  const h = setup()
  const { create, revoke } = stubDraftUrls()
  create.mockReturnValue('blob:braskit-test')
  const links: HTMLAnchorElement[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    links.push(this)
  })
  const raster = await openCrop()
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
  ) {
    expect(this).toBe(raster)
    callback(fixtureBlob(true))
  })
  const region = within(screen.getByRole('region', { name: 'Selected region' }))
  expect(region.getByText(/Only the shown 20 × 17 pixel preview is copied/)).toBeTruthy()
  expect(download()).toHaveProperty('disabled', true)
  expect(create).not.toHaveBeenCalled()
  await userEvent.click(prepare())
  await ready()
  expect(encode).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 'image/png')
  expect(create).not.toHaveBeenCalled()
  expect(download()).toHaveProperty('disabled', false)
  await userEvent.click(download())
  expect(links.map((link) => [link.download, link.href])).toEqual([
    ['braskit-selection.png', 'blob:braskit-test'],
  ])
  expect(await blobBytes(create.mock.calls[0]![0] as Blob)).toEqual(fixtureBytes())
  expect(
    await screen.findByText('Download requested. Check your save dialog or downloads.'),
  ).toBeTruthy()
  expect(download()).toHaveProperty('disabled', true)
  await waitFor(() => expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:braskit-test'))
  expect(h.call).toHaveBeenCalledTimes(1) // Existing configuration check only.
  expect(h.boards.get('alpha')).toEqual([])
})

test('the built-in sample has no PNG export controls', async () => {
  setup()
  const surface = await openSample()
  fireEvent.keyDown(surface, { key: 'Enter' })
  fireEvent.keyDown(surface, { key: 'ArrowLeft', shiftKey: true })
  fireEvent.keyDown(surface, { key: 'ArrowUp', shiftKey: true })
  fireEvent.keyDown(surface, { key: 'Enter' })
  await userEvent.click(screen.getByRole('button', { name: 'Preview selection' }))
  expect(screen.queryByRole('button', { name: 'Prepare PNG copy' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Download preview PNG' })).toBeNull()
})

test('failed preparation leaves the selected preview, and no download is requested', async () => {
  setup()
  const { create } = stubDraftUrls()
  const raster = await openCrop()
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => callback(null))
  await userEvent.click(prepare())
  expect(
    await screen.findByText('Could not prepare the PNG copy. Try again or go back to selection.'),
  ).toBeTruthy()
  expect(screen.getByRole('img', { name: 'Selected region' })).toBe(raster)
  expect(download()).toHaveProperty('disabled', true)
  expect(create).not.toHaveBeenCalled()
})

test('Back retires even a prepared copy before any same-turn stale download gesture', async () => {
  setup()
  const { create } = stubDraftUrls()
  await openCrop()
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) =>
    callback(fixtureBlob()),
  )
  await userEvent.click(prepare())
  await ready()
  const stale = download()
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: 'Back to selection' }))
    fireEvent.click(stale)
  })
  expect(create).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Preview selection' }))
  await screen.findByRole('img', { name: 'Selected region' })
  expect(download()).toHaveProperty('disabled', true)
  expect(screen.queryByText('PNG copy ready (20 × 17 pixels).')).toBeNull()
})

test.each(['project', 'connection', 'popout', 'unmount', 'back'])(
  'late encoded bytes after %s cannot prepare a stale download',
  async (change) => {
    const h = setup()
    const { create } = stubDraftUrls()
    await openCrop()
    let done: BlobCallback = () => {}
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
      done = callback
    })
    await userEvent.click(prepare())
    expect(await screen.findByText('Preparing a local PNG copy…')).toBeTruthy()
    const stale = download()
    if (change === 'project') {
      h.choose('beta')
      h.choose('alpha')
    } else if (change === 'connection') {
      act(() => {
        const old = h.connection.getState()
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(old, true)
      })
    } else if (change === 'popout') {
      act(() => {
        h.move(true)
        h.move(false)
      })
    } else if (change === 'back') {
      await userEvent.click(screen.getByRole('button', { name: 'Back to selection' }))
    } else h.unmount()
    const blob = fixtureBlob()
    const read = vi.spyOn(blob, 'arrayBuffer')
    await act(async () => {
      done(blob)
    })
    fireEvent.click(stale)
    expect(read).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(screen.queryByText('PNG copy ready (20 × 17 pixels).')).toBeNull()
  },
)

test('Russian copy labels and disclosure use the same placeholders', () => {
  const en = resources.en.translation.panel.sketch.sample.crop.copy
  const ru = resources.ru.translation.panel.sketch.sample.crop.copy
  expect(Object.keys(ru).sort()).toEqual(Object.keys(en).sort())
  expect(ru.prepare).toMatch(/\p{Script=Cyrillic}/u)
  expect(ru.download).toMatch(/\p{Script=Cyrillic}/u)
  for (const key of ['disclosure', 'ready'] as const)
    expect(ru[key].match(/\{\{\w+\}\}/g)?.sort()).toEqual(en[key].match(/\{\{\w+\}\}/g)?.sort())
})

test('keeps explicitly requested raw PNG export available in visible shared web without a project route', async () => {
  setup('en', false, false)
  await openCrop()
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) =>
    callback(fixtureBlob()),
  )
  expect(prepare()).toHaveProperty('disabled', false)
  expect(screen.getByRole('button', { name: 'Annotate selection' })).toHaveProperty(
    'disabled',
    true,
  )
  await userEvent.click(prepare())
  await ready()
  expect(download()).toHaveProperty('disabled', false)
})
