import { validateLocalPng, type PngSize } from './local-png.ts'
import { MAX_THUMBNAIL_SIDE } from './sample-region.ts'

const MAX_COPY_BYTES = 2 * 1024 * 1024

type Preparation = { state: 'ready'; blob: Blob } | { state: 'invalid' | 'busy' | 'cancelled' }

function bounded(size: PngSize): boolean {
  return [size.width, size.height].every(
    (side) => Number.isSafeInteger(side) && side >= 1 && side <= MAX_THUMBNAIL_SIDE,
  )
}

function pngFits(blob: Blob): boolean {
  return blob.type === 'image/png' && blob.size > 0 && blob.size <= MAX_COPY_BYTES
}

// One bounded native encode at a time, even if an old panel closes while it is in flight.
let encoding = false

/** Encode only the ready visible raster; never the original file or the selection overview. */
export async function preparePreviewPng(
  canvas: HTMLCanvasElement,
  size: PngSize,
  isCurrent: () => boolean,
): Promise<Preparation> {
  const authorized = () => {
    try {
      return isCurrent()
    } catch {
      return false
    }
  }
  if (!authorized()) return { state: 'cancelled' }
  const matches = () =>
    bounded(size) && canvas.width === size.width && canvas.height === size.height
  if (!matches()) return { state: 'invalid' }
  if (encoding) return { state: 'busy' }
  encoding = true
  const current = () => matches() && authorized() && matches()
  try {
    const encode = canvas.toBlob
    if (!current()) return { state: 'cancelled' }
    let released = false
    const blob = await new Promise<Blob | null>((resolve) => {
      if (!current()) {
        released = true
        resolve(null)
      } else Reflect.apply(encode, canvas, [resolve, 'image/png'])
    })
    if (released || !current()) return { state: 'cancelled' }
    if (!blob || !pngFits(blob)) return { state: 'invalid' }
    const read = blob.arrayBuffer
    if (!current()) return { state: 'cancelled' }
    const buffer: ArrayBuffer = await Reflect.apply(read, blob, [])
    if (!current()) return { state: 'cancelled' }
    if (buffer.byteLength !== blob.size || buffer.byteLength > MAX_COPY_BYTES)
      return { state: 'invalid' }
    // Retain only canonical bounded, still-PNG chunks and the expected preview dimensions.
    const clean = validateLocalPng(buffer)
    if (
      !clean ||
      clean.width !== size.width ||
      clean.height !== size.height ||
      !pngFits(clean.blob)
    )
      return { state: 'invalid' }
    if (!current()) return { state: 'cancelled' }
    return { state: 'ready', blob: clean.blob }
  } catch {
    return { state: current() ? 'invalid' : 'cancelled' }
  } finally {
    encoding = false
  }
}

export type PreviewPngFilename = 'braskit-selection.png' | 'braskit-annotated-selection.png'

/** Only called during a distinct user download gesture with the sanitized, prepared Blob. */
export function requestPreviewPngDownload(
  blob: Blob,
  isCurrent: () => boolean,
  filename: PreviewPngFilename = 'braskit-selection.png',
): boolean {
  if (
    (filename !== 'braskit-selection.png' && filename !== 'braskit-annotated-selection.png') ||
    !pngFits(blob) ||
    !isCurrent()
  )
    return false
  let url: string | undefined
  let timer: number | undefined
  const release = () => {
    const address = url
    url = undefined
    if (address !== undefined) URL.revokeObjectURL(address)
  }
  try {
    const makeUrl = URL.createObjectURL
    if (!isCurrent()) return false
    url = Reflect.apply(makeUrl, URL, [blob])
    const link = document.createElement('a')
    link.download = filename
    link.href = url
    timer = window.setTimeout(release, 0)
    const click = link.click
    if (!isCurrent()) {
      window.clearTimeout(timer)
      release()
      return false
    }
    Reflect.apply(click, link, [])
    return true
  } catch {
    if (timer !== undefined) window.clearTimeout(timer)
    release()
    return false
  }
}
