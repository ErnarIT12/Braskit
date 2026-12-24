import { useCallback, useRef, useState, type RefObject } from 'react'
import type { PngSize } from './local-png.ts'
import { preparePreviewPng, requestPreviewPngDownload } from './preview-png.ts'

type Painted = Readonly<{ surface: HTMLCanvasElement; revision: number }>
type Request = Readonly<{ ticket: Painted }>
type Phase = 'preparing' | 'ready' | 'invalid' | 'busy' | 'downloadFailed' | 'requested'
export function useAnnotatedPngExport({
  raster,
  size,
  revision,
  renderedRevision,
  live,
  canExport,
}: {
  raster: RefObject<HTMLCanvasElement | null>
  size: PngSize
  revision: RefObject<number>
  renderedRevision: number
  live(): boolean
  canExport(): boolean
}) {
  const ready = useRef<Painted | null>(null),
    pending = useRef<Request | null>(null),
    prepared = useRef<{ ticket: Painted; blob: Blob } | null>(null)
  const [status, setStatus] = useState<{ ticket: Painted; phase: Phase } | null>(null)
  const retire = useCallback((publish = true) => {
    ready.current = null
    pending.current = null
    prepared.current = null
    if (publish) setStatus(null)
  }, [])
  function exact(ticket: Painted) {
    const surface = ticket.surface
    return (
      ready.current === ticket &&
      revision.current === ticket.revision &&
      ticket.revision === renderedRevision &&
      raster.current === surface &&
      surface.isConnected &&
      surface.ownerDocument.defaultView === window &&
      surface.width === size.width &&
      surface.height === size.height &&
      canExport()
    )
  }
  function current(ticket: Painted, button: HTMLButtonElement) {
    const buttonLive = () =>
      button.isConnected && button.ownerDocument === ticket.surface.ownerDocument
    return exact(ticket) && buttonLive() && live() && exact(ticket) && buttonLive()
  }
  function commit(surface: HTMLCanvasElement, number: number) {
    retire()
    if (
      revision.current === number &&
      raster.current === surface &&
      surface.isConnected &&
      canExport()
    )
      ready.current = { surface, revision: number }
  }
  async function prepare(button: HTMLButtonElement) {
    const ticket = ready.current
    if (
      !ticket ||
      button.disabled ||
      !current(ticket, button) ||
      button.disabled ||
      pending.current ||
      prepared.current
    )
      return
    const request = { ticket }
    pending.current = request
    setStatus({ ticket, phase: 'preparing' })
    const valid = () =>
      pending.current === request && current(ticket, button) && pending.current === request
    const result = await preparePreviewPng(ticket.surface, size, valid)
    const stillCurrent = valid()
    if (pending.current === request) pending.current = null
    if (!stillCurrent || result.state === 'cancelled') return
    if (result.state === 'ready') prepared.current = { ticket, blob: result.blob }
    setStatus({ ticket, phase: result.state })
  }
  function download(button: HTMLButtonElement) {
    const copy = prepared.current
    if (
      !copy ||
      button.disabled ||
      !current(copy.ticket, button) ||
      button.disabled ||
      prepared.current !== copy
    )
      return
    prepared.current = null
    const valid = () => current(copy.ticket, button)
    const ok = requestPreviewPngDownload(copy.blob, valid, 'braskit-annotated-selection.png')
    if (valid()) setStatus({ ticket: copy.ticket, phase: ok ? 'requested' : 'downloadFailed' })
  }
  return {
    retire,
    commit,
    state: status && status.ticket === ready.current ? status.phase : null,
    prepare,
    download,
  }
}
