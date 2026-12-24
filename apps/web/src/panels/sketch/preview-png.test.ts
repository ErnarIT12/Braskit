import { afterEach, expect, test, vi } from 'vitest'
import { stubDraftUrls } from '../local-file/download-test-urls.ts'
import { preparePreviewPng, requestPreviewPngDownload } from './preview-png.ts'
import { blobBytes, fixtureBlob, fixtureBytes, PREVIEW_SIZE } from './preview-png-fixture.ts'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function surface(width = PREVIEW_SIZE.width, height = PREVIEW_SIZE.height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const encode = vi.spyOn(canvas, 'toBlob')
  return { canvas, encode }
}

test('encodes the exact bounded raster, strips metadata and holds no object URL', async () => {
  const f = surface()
  const { create } = stubDraftUrls()
  f.encode.mockImplementation((done) => done(fixtureBlob(true)))
  const result = await preparePreviewPng(f.canvas, PREVIEW_SIZE, () => true)
  expect(f.encode).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 'image/png')
  expect(create).not.toHaveBeenCalled()
  expect(result.state).toBe('ready')
  if (result.state !== 'ready') throw Error('Expected prepared fixture')
  expect(result.blob.type).toBe('image/png')
  expect(await blobBytes(result.blob)).toEqual(fixtureBytes())
})

test('checks output type, size, frame and preview dimensions before holding a copy', async () => {
  const f = surface()
  const oversized = new Blob([new Uint8Array(2 * 1024 * 1024 + 1)], { type: 'image/png' })
  const malformed = new Blob(['invalid'], { type: 'image/png' })
  Object.defineProperty(malformed, 'arrayBuffer', {
    value: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer),
  })
  for (const value of [null, oversized, new Blob(['not png']), malformed]) {
    f.encode.mockImplementationOnce((done) => done(value))
    expect(await preparePreviewPng(f.canvas, PREVIEW_SIZE, () => true)).toEqual({
      state: 'invalid',
    })
  }
  const mismatch = surface(19, 17)
  mismatch.encode.mockImplementationOnce((done) => done(fixtureBlob()))
  expect(await preparePreviewPng(mismatch.canvas, { width: 19, height: 17 }, () => true)).toEqual({
    state: 'invalid',
  })
  f.encode.mockClear()
  expect(await preparePreviewPng(f.canvas, { width: 641, height: 17 }, () => true)).toEqual({
    state: 'invalid',
  })
  expect(await preparePreviewPng(f.canvas, PREVIEW_SIZE, () => false)).toEqual({
    state: 'cancelled',
  })
  expect(f.encode).not.toHaveBeenCalled()
})

test('serializes native encoding and discards stale results before reading or holding bytes', async () => {
  const f = surface()
  let done: BlobCallback = () => {}
  let live = true
  f.encode.mockImplementation((callback) => {
    done = callback
  })
  const pending = preparePreviewPng(f.canvas, PREVIEW_SIZE, () => live)
  expect(await preparePreviewPng(f.canvas, PREVIEW_SIZE, () => true)).toEqual({ state: 'busy' })
  const blob = fixtureBlob()
  const read = vi.spyOn(blob, 'arrayBuffer')
  live = false
  done(blob)
  expect(await pending).toEqual({ state: 'cancelled' })
  expect(read).not.toHaveBeenCalled()

  // Also retire while the bounded encoded blob is being read.
  live = true
  let finish: (buffer: ArrayBuffer) => void = () => {}
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  f.encode.mockImplementationOnce((callback) => callback(blob))
  const reading = preparePreviewPng(f.canvas, PREVIEW_SIZE, () => live)
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
  live = false
  finish(fixtureBytes())
  expect(await reading).toEqual({ state: 'cancelled' })
})

test('requests only a local fixed-name Blob URL under current authority, revoking it once', () => {
  vi.useFakeTimers()
  const { create, revoke } = stubDraftUrls()
  create.mockReturnValue('blob:braskit-test')
  const links: HTMLAnchorElement[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    links.push(this)
    expect(revoke).not.toHaveBeenCalled()
  })
  expect(requestPreviewPngDownload(new Blob(['not png']), () => true)).toBe(false)
  expect(requestPreviewPngDownload(fixtureBlob(), () => false)).toBe(false)
  expect(create).not.toHaveBeenCalled()
  expect(requestPreviewPngDownload(fixtureBlob(), () => true)).toBe(true)
  expect(links.map((link) => [link.download, link.href])).toEqual([
    ['braskit-selection.png', 'blob:braskit-test'],
  ])
  vi.runAllTimers()
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:braskit-test')
})

test('a lost authority cancels before click and releases the URL', () => {
  vi.useFakeTimers()
  const { create, revoke } = stubDraftUrls()
  let live = true
  create.mockImplementation(() => {
    live = false
    return 'blob:braskit-test'
  })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  expect(requestPreviewPngDownload(fixtureBlob(), () => live)).toBe(false)
  expect(click).not.toHaveBeenCalled()
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:braskit-test')
  vi.runAllTimers()
  expect(revoke).toHaveBeenCalledTimes(1)
})
