import { thumbnailSize, type SampleRegion } from './sample-region.ts'

export const MAX_PNG_BYTES = 8 * 1024 * 1024
const MAX_SIDE = 8192
const MAX_PIXELS = 12_000_000
const MAX_CHUNKS = 4096
const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]
const DEPTHS = new Map([
  [0, [1, 2, 4, 8, 16]],
  [2, [8, 16]],
  [3, [1, 2, 4, 8]],
  [4, [8, 16]],
  [6, [8, 16]],
])
const CRC_TABLE = Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
  return value
})

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0xffffffff
  for (let i = start; i < end; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]!) & 0xff]!
  return (crc ^ 0xffffffff) >>> 0
}

export type PngSize = Readonly<{ width: number; height: number }>

/** Frame only, before native decode. Ancillary metadata never reaches the decoder. */
export function validateLocalPng(buffer: ArrayBuffer): (PngSize & { blob: Blob }) | null {
  if (buffer.byteLength < 45 || buffer.byteLength > MAX_PNG_BYTES) return null
  const bytes = new Uint8Array(buffer)
  if (!SIGNATURE.every((byte, index) => byte === bytes[index])) return null
  const view = new DataView(buffer)
  if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return null
  const width = view.getUint32(16)
  const height = view.getUint32(20)
  if (!width || !height || width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS)
    return null
  const depth = bytes[24]!
  const color = bytes[25]!
  if (!DEPTHS.get(color)?.includes(depth) || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28]! > 1)
    return null

  const chunks = [bytes.subarray(0, SIGNATURE.length)]
  let offset = SIGNATURE.length
  let palette = 0
  let transparency = false
  let data = 0
  let sawData = false
  let dataEnded = false
  for (let count = 0; count < MAX_CHUNKS && offset + 12 <= bytes.length; count++) {
    const size = view.getUint32(offset)
    const end = offset + 12 + size
    if (end > bytes.length) return null
    const code = bytes.subarray(offset + 4, offset + 8)
    if (
      !code.every((c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122)) ||
      code[2]! >= 97 ||
      view.getUint32(end - 4) !== crc32(bytes, offset + 4, end - 4)
    )
      return null

    const name = String.fromCharCode(...code)
    if (sawData && name !== 'IDAT') dataEnded = true
    switch (name) {
      case 'IHDR':
        if (count !== 0) return null
        break
      case 'PLTE':
        if (
          palette ||
          transparency ||
          sawData ||
          color === 0 ||
          color === 4 ||
          size % 3 ||
          !size ||
          size > 768 ||
          (color === 3 && size / 3 > 2 ** depth)
        )
          return null
        palette = size / 3
        break
      case 'tRNS':
        if (
          transparency ||
          sawData ||
          !(color === 0
            ? size === 2
            : color === 2
              ? size === 6
              : color === 3 && size > 0 && size <= palette)
        )
          return null
        transparency = true
        break
      case 'IDAT':
        if (dataEnded || (color === 3 && !palette)) return null
        data += size
        sawData = true
        break
      case 'IEND':
        if (size !== 0 || !data || end !== bytes.length) return null
        chunks.push(bytes.subarray(offset, end))
        return { width, height, blob: new Blob(chunks, { type: 'image/png' }) }
      case 'acTL':
      case 'fcTL':
      case 'fdAT':
        return null
      default:
        if (code[0]! < 97) return null
        offset = end
        continue
    }
    chunks.push(bytes.subarray(offset, end))
    offset = end
  }
  return null
}

type LoadResult =
  | { state: 'ready'; size: PngSize; blob: Blob; bitmap: ImageBitmap }
  | { state: 'invalid' | 'tooLarge' | 'busy' | 'cancelled' }

// Limit transient decoder allocation across dock/popout instances in this renderer.
let importing = false

export async function readLocalPng(file: Blob, isCurrent: () => boolean): Promise<LoadResult> {
  if (file.size > MAX_PNG_BYTES) return { state: 'tooLarge' }
  if (importing) return { state: 'busy' }
  importing = true
  try {
    const buffer = await file.arrayBuffer()
    if (!isCurrent()) return { state: 'cancelled' }
    const png = validateLocalPng(buffer)
    if (!png) return { state: 'invalid' }
    const bitmap = await createImageBitmap(png.blob)
    if (!isCurrent()) {
      bitmap.close()
      return { state: 'cancelled' }
    }
    if (bitmap.width !== png.width || bitmap.height !== png.height) {
      bitmap.close()
      return { state: 'invalid' }
    }
    return {
      state: 'ready',
      size: { width: png.width, height: png.height },
      blob: png.blob,
      bitmap,
    }
  } catch {
    return { state: isCurrent() ? 'invalid' : 'cancelled' }
  } finally {
    importing = false
  }
}

/** Crop the validated original, not the contain-fitted selection canvas. Shares its decode slot. */
export async function readLocalCrop(
  source: PngSize & { blob: Blob },
  rect: SampleRegion,
  isCurrent: () => boolean,
): Promise<{ state: 'ready'; bitmap: ImageBitmap } | { state: 'invalid' | 'cancelled' | 'busy' }> {
  if (!isCurrent()) return { state: 'cancelled' }
  if (importing) return { state: 'busy' }
  if (
    source.blob.type !== 'image/png' ||
    source.blob.size > MAX_PNG_BYTES ||
    ![source.width, source.height, rect.x, rect.y, rect.width, rect.height].every(
      Number.isSafeInteger,
    ) ||
    source.width < 1 ||
    source.height < 1 ||
    source.width > MAX_SIDE ||
    source.height > MAX_SIDE ||
    source.width * source.height > MAX_PIXELS ||
    rect.x < 0 ||
    rect.y < 0 ||
    rect.width < 1 ||
    rect.height < 1 ||
    rect.x + rect.width > source.width ||
    rect.y + rect.height > source.height
  )
    return { state: 'invalid' }
  importing = true
  try {
    const size = thumbnailSize(rect)
    const bitmap = await createImageBitmap(source.blob, rect.x, rect.y, rect.width, rect.height, {
      resizeWidth: size.width,
      resizeHeight: size.height,
      resizeQuality: 'high',
    })
    if (!isCurrent()) {
      bitmap.close()
      return { state: 'cancelled' }
    }
    if (bitmap.width !== size.width || bitmap.height !== size.height) {
      bitmap.close()
      return { state: 'invalid' }
    }
    return { state: 'ready', bitmap }
  } catch {
    return { state: isCurrent() ? 'invalid' : 'cancelled' }
  } finally {
    importing = false
  }
}
