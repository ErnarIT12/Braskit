import { afterEach, expect, test, vi } from 'vitest'
import { MAX_PNG_BYTES, readLocalCrop, readLocalPng, validateLocalPng } from './local-png.ts'

const header = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])
const headerData = (width: number, height: number) => {
  const data = new Uint8Array(13)
  const view = new DataView(data.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  data.set([8, 2], 8)
  return data
}
function chunk(type: string, data = new Uint8Array()) {
  const result = new Uint8Array(12 + data.length)
  const view = new DataView(result.buffer)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) result[4 + i] = type.charCodeAt(i)
  result.set(data, 8)
  let crc = 0xffffffff
  for (const value of result.subarray(4, -4)) {
    crc ^= value
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  view.setUint32(result.length - 4, crc ^ 0xffffffff)
  return result
}
const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((part) => [...part])).buffer
const start = chunk('IHDR', headerData(1, 1))
// The zlib stream for one RGB scanline with the None filter and a solid pixel.
const idat = chunk('IDAT', Uint8Array.from([120, 156, 99, 248, 223, 192, 0, 0, 4, 1, 1, 128]))
const end = chunk('IEND')
const fixture = () => join(header, start, idat, end)

afterEach(() => vi.unstubAllGlobals())

test('validates static PNG bytes and strips textual and color metadata before decoding', async () => {
  const png = validateLocalPng(
    join(header, start, chunk('tEXt', new TextEncoder().encode('Note\0Local')), idat, end),
  )
  expect(png).toMatchObject({ width: 1, height: 1 })
  expect(png?.blob.type).toBe('image/png')
  expect(await png?.blob.arrayBuffer()).toEqual(fixture())
})

test('rejects non-PNG, excess dimensions or pixels, broken structure and APNG', () => {
  const badCrc = idat.slice()
  badCrc[8] = 0
  for (const bytes of [
    new TextEncoder().encode('<svg></svg>').buffer,
    join(header, chunk('IHDR', headerData(0, 1)), idat, end),
    join(header, chunk('IHDR', headerData(8193, 1)), idat, end),
    join(header, chunk('IHDR', headerData(4096, 4096)), idat, end),
    join(header, start, badCrc, end),
    join(header, start, idat),
    join(header, start, idat, end, new Uint8Array([0])),
    join(header, start, chunk('IDAT'), chunk('tEXt'), idat, end),
    ...['acTL', 'fcTL', 'fdAT'].map((name) =>
      join(header, start, chunk(name, new Uint8Array(8)), idat, end),
    ),
  ]) {
    expect(validateLocalPng(bytes)).toBeNull()
  }
})

test('prevents file reads for oversized input and decode for invalid bytes', async () => {
  const file = new Blob([new Uint8Array(MAX_PNG_BYTES + 1)])
  const read = vi.spyOn(file, 'arrayBuffer')
  const decode = vi.fn()
  vi.stubGlobal('createImageBitmap', decode)
  expect(await readLocalPng(file, () => true)).toEqual({ state: 'tooLarge' })
  expect(read).not.toHaveBeenCalled()
  expect(await readLocalPng(new Blob(['invalid'], { type: 'image/png' }), () => true)).toEqual({
    state: 'invalid',
  })
  expect(decode).not.toHaveBeenCalled()
})

test('serializes native decode, disposes stale bitmap, and rejects a dimension mismatch', async () => {
  const file = new Blob([fixture()], { type: 'text/plain' })
  let resolve: (bitmap: object) => void = () => {}
  const decode = vi.fn().mockImplementationOnce(
    () =>
      new Promise<object>((done) => {
        resolve = done
      }),
  )
  vi.stubGlobal('createImageBitmap', decode)
  let current = true
  const load = readLocalPng(file, () => current)
  await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(1))
  expect(decode.mock.calls[0]?.[0]).toMatchObject({ type: 'image/png' })
  expect(await readLocalPng(file, () => true)).toEqual({ state: 'busy' })
  current = false
  const first = { width: 1, height: 1, close: vi.fn() }
  resolve(first)
  expect(await load).toEqual({ state: 'cancelled' })
  expect(first.close).toHaveBeenCalledTimes(1)

  const mismatch = { width: 2, height: 2, close: vi.fn() }
  decode.mockResolvedValueOnce(mismatch).mockRejectedValueOnce(new Error('decoder failed'))
  expect(await readLocalPng(file, () => true)).toEqual({ state: 'invalid' })
  expect(mismatch.close).toHaveBeenCalledTimes(1)
  expect(await readLocalPng(file, () => true)).toEqual({ state: 'invalid' })
  const bitmap = { width: 1, height: 1, close: vi.fn() }
  decode.mockResolvedValueOnce(bitmap)
  expect(await readLocalPng(file, () => true)).toMatchObject({ state: 'ready', bitmap })
  expect(bitmap.close).not.toHaveBeenCalled()
})

test('shares the bounded decode slot, rejects out-of-bounds crops, and closes stale or wrong-sized results', async () => {
  const source = { width: 8192, height: 100, blob: new Blob([fixture()], { type: 'image/png' }) }
  const rect = { x: 0, y: 0, width: 8192, height: 100 }
  const decode = vi.fn()
  vi.stubGlobal('createImageBitmap', decode)
  expect(await readLocalCrop(source, { ...rect, x: 1 }, () => true)).toEqual({ state: 'invalid' })
  expect(await readLocalCrop(source, rect, () => false)).toEqual({ state: 'cancelled' })
  expect(decode).not.toHaveBeenCalled()
  let done: (image: object) => void = () => {}
  let live = true
  decode.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve
      }),
  )
  const task = readLocalCrop(source, rect, () => live)
  expect(decode).toHaveBeenCalledWith(source.blob, 0, 0, 8192, 100, {
    resizeWidth: 640,
    resizeHeight: 8,
    resizeQuality: 'high',
  })
  expect(await readLocalPng(source.blob, () => true)).toEqual({ state: 'busy' })
  expect(await readLocalCrop(source, rect, () => true)).toEqual({ state: 'busy' })
  live = false
  const late = { width: 640, height: 8, close: vi.fn() }
  done(late)
  expect(await task).toEqual({ state: 'cancelled' })
  expect(late.close).toHaveBeenCalledTimes(1)
  const wrong = { width: 641, height: 8, close: vi.fn() }
  decode.mockResolvedValueOnce(wrong)
  expect(await readLocalCrop(source, rect, () => true)).toEqual({ state: 'invalid' })
  expect(wrong.close).toHaveBeenCalledTimes(1)
})
