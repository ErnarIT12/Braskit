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
  if (!isCurrent()) return { state: 'cancelled' }
  if (!bounded(size) || canvas.width !== size.width || canvas.height !== size.height)
    return { state: 'invalid' }
  if (encoding) return { state: 'busy' }
  encoding = true
  const current = () => isCurrent() && canvas.width === size.width && canvas.height === size.height
  try {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!current()) return { state: 'cancelled' }
    if (!blob || !pngFits(blob)) return { state: 'invalid' }
    const buffer = await blob.arrayBuffer()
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
    return { state: 'ready', blob: clean.blob }
  } catch {
    return { state: current() ? 'invalid' : 'cancelled' }
  } finally {
    encoding = false
  }
}

/** Only called during a distinct user download gesture with the sanitized, prepared Blob. */
export function requestPreviewPngDownload(blob: Blob, isCurrent: () => boolean): boolean {
  if (!pngFits(blob) || !isCurrent()) return false
  let url: string | undefined
  let timer: number | undefined
  const release = () => {
    const address = url
    url = undefined
    if (address !== undefined) URL.revokeObjectURL(address)
  }
  try {
    url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.download = 'braskit-selection.png'
    link.href = url
    timer = window.setTimeout(release, 0)
    if (!isCurrent()) {
      window.clearTimeout(timer)
      release()
      return false
    }
    link.click()
    return true
  } catch {
    if (timer !== undefined) window.clearTimeout(timer)
    release()
    return false
  }
}
