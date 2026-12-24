import { useCallback, useRef, useState, type RefObject } from 'react'
import type { Crop } from './CropPreview.tsx'
import { preparePreviewPng, requestPreviewPngDownload } from './preview-png.ts'
import { thumbnailSize } from './sample-region.ts'

export type ReadyCrop = {
  crop: Crop
  source: Blob
  surface: HTMLCanvasElement
  generation: number
}
type Phase = 'preparing' | 'ready' | 'invalid' | 'busy' | 'downloadFailed' | 'requested'

/** The Blob stays in a ref, not in the UI or the layout. Only a successfully painted crop
 * commits authority. Retire synchronously whenever the preview or selected source leaves. */
export function usePreviewPngExport({
  crop,
  source,
  raster,
  generation,
  live,
}: {
  crop: Crop | null
  source: Blob | undefined
  raster: RefObject<HTMLCanvasElement | null>
  generation: RefObject<number>
  live(): boolean
}) {
  const committed = useRef<ReadyCrop | null>(null)
  const suspended = useRef(false)
  const modeEpoch = useRef(0)
  const pending = useRef<{ ticket: ReadyCrop } | null>(null)
  const prepared = useRef<{ ticket: ReadyCrop; blob: Blob } | null>(null)
  const [status, setStatus] = useState<{ crop: Crop; phase: Phase } | null>(null)
  const retire = useCallback(() => {
    committed.current = null
    modeEpoch.current++
    suspended.current = false
    pending.current = null
    prepared.current = null
  }, [])
  const invalidateOutput = useCallback(() => {
    modeEpoch.current++
    pending.current = null
    prepared.current = null
    setStatus(null)
  }, [])
  const commit = useCallback(
    (ticket: ReadyCrop) => {
      retire()
      committed.current = ticket
    },
    [retire],
  )

  const sourceCurrent = useCallback(
    (ticket: ReadyCrop) => {
      const { surface } = ticket
      const thumb = thumbnailSize(ticket.crop.rect)
      const exact = () =>
        committed.current === ticket &&
        ticket.crop === crop &&
        ticket.crop.png &&
        ticket.crop.status === 'ready' &&
        ticket.source === source &&
        ticket.generation === generation.current &&
        raster.current === surface &&
        surface.isConnected &&
        surface.ownerDocument.defaultView === window &&
        surface.width === thumb.width &&
        surface.height === thumb.height
      return exact() && live() && exact()
    },
    [crop, source, raster, generation, live],
  )

  function current(ticket: ReadyCrop, button: HTMLButtonElement, epoch: number) {
    return (
      modeEpoch.current === epoch &&
      !suspended.current &&
      sourceCurrent(ticket) &&
      modeEpoch.current === epoch &&
      !suspended.current &&
      button.isConnected &&
      button.ownerDocument === ticket.surface.ownerDocument
    )
  }

  // Borrow the committed source raster, never a prepared raw download.
  function suspend(button: HTMLButtonElement): ReadyCrop | null {
    const ticket = committed.current
    const epoch = modeEpoch.current
    if (!ticket || !current(ticket, button, epoch) || button.disabled) return null
    modeEpoch.current++
    suspended.current = true
    pending.current = null
    prepared.current = null
    setStatus(null)
    return ticket
  }

  const permitsAnnotation = useCallback(
    (ticket: ReadyCrop) => {
      const epoch = modeEpoch.current
      return (
        suspended.current &&
        sourceCurrent(ticket) &&
        suspended.current &&
        modeEpoch.current === epoch
      )
    },
    [sourceCurrent],
  )

  const resume = useCallback(
    (ticket: ReadyCrop) => {
      if (!permitsAnnotation(ticket)) return false
      modeEpoch.current++
      suspended.current = false
      setStatus(null)
      return true
    },
    [permitsAnnotation],
  )

  async function prepare(button: HTMLButtonElement, permits: () => boolean) {
    const ticket = committed.current
    const epoch = modeEpoch.current
    if (
      !ticket ||
      !permits() ||
      !current(ticket, button, epoch) ||
      !permits() ||
      modeEpoch.current !== epoch ||
      button.disabled ||
      pending.current ||
      prepared.current
    )
      return
    // Each preparation is unique, including after an annotation mode transition with the same crop.
    const request = { ticket }
    pending.current = request
    setStatus({ crop: ticket.crop, phase: 'preparing' })
    const valid = () =>
      pending.current === request &&
      permits() &&
      current(ticket, button, epoch) &&
      permits() &&
      pending.current === request &&
      modeEpoch.current === epoch
    const result = await preparePreviewPng(ticket.surface, thumbnailSize(ticket.crop.rect), valid)
    const stillCurrent = valid()
    if (pending.current === request) pending.current = null
    if (!stillCurrent || result.state === 'cancelled') return
    if (result.state === 'ready') prepared.current = { ticket, blob: result.blob }
    setStatus({ crop: ticket.crop, phase: result.state })
  }

  function download(button: HTMLButtonElement, permits: () => boolean) {
    const copy = prepared.current
    const epoch = modeEpoch.current
    if (
      !copy ||
      !permits() ||
      !current(copy.ticket, button, epoch) ||
      !permits() ||
      modeEpoch.current !== epoch ||
      button.disabled ||
      prepared.current !== copy
    )
      return
    prepared.current = null
    const valid = () =>
      permits() && current(copy.ticket, button, epoch) && permits() && modeEpoch.current === epoch
    const ok = requestPreviewPngDownload(copy.blob, valid)
    if (valid()) setStatus({ crop: copy.ticket.crop, phase: ok ? 'requested' : 'downloadFailed' })
  }

  return {
    retire,
    invalidateOutput,
    commit,
    state: status && status.crop === crop ? status.phase : null,
    prepare,
    download,
    suspend,
    resume,
    permitsAnnotation,
  }
}
