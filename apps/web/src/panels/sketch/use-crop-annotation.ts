import type { PanelVisibility } from '@braskit/workbench'
import { useCallback, useContext, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'
import { annotationSizeFits } from './annotation-model.ts'
import type { Crop } from './CropPreview.tsx'
import { thumbnailSize } from './sample-region.ts'
import type { ReadyCrop, usePreviewPngExport } from './use-preview-png-export.ts'

export type AnnotationCopy = Pick<
  ReturnType<typeof usePreviewPngExport>,
  'state' | 'prepare' | 'download' | 'suspend' | 'resume' | 'permitsAnnotation' | 'invalidateOutput'
>
type Grant = Readonly<{ ticket: ReadyCrop; epoch: number }>

export function useCropAnnotation({
  crop,
  copy,
  visibility,
  parentScrub,
}: {
  crop: Crop | null
  copy: AnnotationCopy
  visibility: PanelVisibility | undefined
  parentScrub: RefObject<(() => void) | null>
}) {
  const client = useSession(),
    connection = useConnection(),
    project = useWorkbenchProject(),
    route = useContext(ProjectSwitchContext)
  const [grant, setGrant] = useState<Grant | null>(null),
    active = useRef<Grant | null>(null),
    beginning = useRef<object | null>(null)
  const childScrub = useRef<(() => void) | null>(null),
    trigger = useRef<HTMLButtonElement>(null),
    restore = useRef(false)
  const liveEpoch = useRef(0),
    [epoch, setEpoch] = useState(0)
  const [backEpoch, setBackEpoch] = useState(0)
  const [visible, setVisible] = useState(() => visibility?.isVisible() === true),
    [pageVisible, setPageVisible] = useState(() => document.visibilityState === 'visible')
  const rotate = useCallback(() => {
    const next = ++liveEpoch.current
    setEpoch(next)
    return next
  }, [])
  const resume = copy.resume
  const invalidateOutput = copy.invalidateOutput
  const retire = useCallback(
    (resumeRaw: boolean, publish = true) => {
      const old = active.current
      active.current = null
      beginning.current = null
      childScrub.current?.()
      if (old && resumeRaw) resume(old.ticket)
      if (publish) {
        if (old) setBackEpoch((n) => n + 1)
        setGrant(null)
      }
    },
    [resume],
  )
  useLayoutEffect(() => {
    retire(false)
    rotate()
    setVisible(visibility?.isVisible() === true)
    setPageVisible(document.visibilityState === 'visible')
    const wipe = () => {
      restore.current = false
      rotate()
      invalidateOutput()
      retire(false)
    }
    const update = (next: boolean) => {
      restore.current = false
      rotate()
      invalidateOutput()
      retire(true)
      setVisible(next)
    }
    const page = (event: Event) => {
      restore.current = false
      rotate()
      invalidateOutput()
      retire(true)
      setPageVisible(event.type !== 'pagehide' && document.visibilityState === 'visible')
    }
    parentScrub.current = wipe
    const offVisibility = visibility?.onChange(update),
      offLink = client.connection.subscribe(wipe)
    document.addEventListener('visibilitychange', page)
    window.addEventListener('pagehide', page)
    window.addEventListener('pageshow', page)
    return () => {
      liveEpoch.current++
      retire(false, false)
      if (parentScrub.current === wipe) parentScrub.current = null
      offVisibility?.()
      offLink()
      document.removeEventListener('visibilitychange', page)
      window.removeEventListener('pagehide', page)
      window.removeEventListener('pageshow', page)
    }
  }, [crop, client, connection, project, visibility, parentScrub, rotate, retire, invalidateOutput])
  useLayoutEffect(() => {
    if (!grant && restore.current) {
      restore.current = false
      if (trigger.current?.isConnected && !trigger.current.disabled) trigger.current.focus()
    }
  }, [grant])
  const routeMatches = route !== null && route.client === client && route.value === (project ?? '')
  function authority(expected: number) {
    return (
      liveEpoch.current === expected &&
      visible &&
      pageVisible &&
      visibility?.isVisible() === true &&
      document.visibilityState === 'visible' &&
      route !== null &&
      routeMatches &&
      connection.status === 'open' &&
      connection.session.scopes.includes('read') &&
      client.connection.getState() === connection &&
      route.permitsScope() &&
      liveEpoch.current === expected
    )
  }
  // The original local-only raw preview also works in the shared browser workbench.
  // It needs visibility and the same connection identity, but never a provider/read grant.
  const rawRoute = route === null ? project === null : routeMatches && route.available
  const rawMode = () =>
    liveEpoch.current === epoch && active.current === null && beginning.current === null
  const canRawOutput = visible && pageVisible && rawRoute
  function rawAuthority() {
    return (
      rawMode() &&
      canRawOutput &&
      visibility?.isVisible() === true &&
      document.visibilityState === 'visible' &&
      client.connection.getState() === connection &&
      (route === null ? project === null : routeMatches && route.permitsScope()) &&
      rawMode()
    )
  }
  function permits(item: Grant) {
    const exact = () =>
      active.current === item && item.epoch === liveEpoch.current && item.ticket.crop === crop
    return exact() && copy.permitsAnnotation(item.ticket) && authority(item.epoch) && exact()
  }
  const size = crop ? thumbnailSize(crop.rect) : null
  const canOpen =
    !!crop?.png &&
    crop.status === 'ready' &&
    !!size &&
    annotationSizeFits(size) &&
    visible &&
    pageVisible &&
    routeMatches &&
    route?.available === true &&
    connection.status === 'open' &&
    connection.session.scopes.includes('read')
  function open(button: HTMLButtonElement) {
    if (
      !canOpen ||
      active.current ||
      beginning.current ||
      trigger.current !== button ||
      button.disabled
    )
      return
    const attempt = {}
    beginning.current = attempt
    const exact = () =>
      beginning.current === attempt &&
      active.current === null &&
      trigger.current === button &&
      button.isConnected &&
      button.ownerDocument.defaultView === window &&
      !button.disabled
    try {
      if (!exact() || !authority(epoch) || !exact()) return
      const ticket = copy.suspend(button)
      if (!ticket) return
      if (!exact() || !authority(epoch) || !exact() || ticket.crop !== crop) {
        if (!active.current) copy.resume(ticket)
        return
      }
      const next = { ticket, epoch: rotate() }
      active.current = next
      setBackEpoch((n) => n + 1)
      setGrant(next)
    } finally {
      if (beginning.current === attempt) beginning.current = null
    }
  }
  function close(item: Grant) {
    if (active.current !== item) return
    restore.current = true
    rotate()
    retire(true)
  }
  return {
    view: grant && active.current === grant && grant.ticket.crop === crop ? grant : null,
    permitsRaw: rawMode,
    permitsRawOutput: rawAuthority,
    canRawOutput,
    canOpen,
    epoch,
    backEpoch,
    trigger,
    childScrub,
    permits,
    open,
    close,
  }
}
