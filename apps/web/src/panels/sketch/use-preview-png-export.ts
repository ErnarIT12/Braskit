import { useCallback, useRef, useState, type RefObject } from 'react'
import type { Crop } from './CropPreview.tsx'
import { preparePreviewPng, requestPreviewPngDownload } from './preview-png.ts'
import { thumbnailSize } from './sample-region.ts'

type ReadyCrop = {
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
  const pending = useRef<ReadyCrop | null>(null)
  const prepared = useRef<{ ticket: ReadyCrop; blob: Blob } | null>(null)
  const [status, setStatus] = useState<{ crop: Crop; phase: Phase } | null>(null)
  const retire = useCallback(() => {
    committed.current = null
    pending.current = null
    prepared.current = null
  }, [])
  const commit = useCallback(
    (ticket: ReadyCrop) => {
      retire()
      committed.current = ticket
    },
    [retire],
  )

  function current(ticket: ReadyCrop, button: HTMLButtonElement): boolean {
    const { surface } = ticket
    const thumb = thumbnailSize(ticket.crop.rect)
    return (
      committed.current === ticket &&
      ticket.crop === crop &&
      ticket.crop.png &&
      ticket.crop.status === 'ready' &&
      ticket.source === source &&
      ticket.generation === generation.current &&
      live() &&
      raster.current === surface &&
      surface.isConnected &&
      button.isConnected &&
      surface.ownerDocument.defaultView === window &&
      button.ownerDocument === surface.ownerDocument &&
      surface.width === thumb.width &&
      surface.height === thumb.height
    )
  }

  async function prepare(button: HTMLButtonElement) {
    const ticket = committed.current
    if (
      !ticket ||
      !current(ticket, button) ||
      button.disabled ||
      pending.current ||
      prepared.current
    )
      return
    pending.current = ticket
    setStatus({ crop: ticket.crop, phase: 'preparing' })
    const valid = () => pending.current === ticket && current(ticket, button)
    const result = await preparePreviewPng(ticket.surface, thumbnailSize(ticket.crop.rect), valid)
    const stillCurrent = valid()
    if (pending.current === ticket) pending.current = null
    if (!stillCurrent) return
    if (result.state === 'cancelled') return
    if (result.state === 'ready') prepared.current = { ticket, blob: result.blob }
    setStatus({ crop: ticket.crop, phase: result.state })
  }

  function download(button: HTMLButtonElement) {
    const copy = prepared.current
    if (!copy || !current(copy.ticket, button) || button.disabled) return
    // Consume the one prepared copy before a download can be dispatched, including reentrancy.
    prepared.current = null
    const ok = requestPreviewPngDownload(copy.blob, () => current(copy.ticket, button))
    if (current(copy.ticket, button))
      setStatus({ crop: copy.ticket.crop, phase: ok ? 'requested' : 'downloadFailed' })
  }

  return {
    retire,
    commit,
    state: status && status.crop === crop ? status.phase : null,
    prepare,
    download,
  }
}
