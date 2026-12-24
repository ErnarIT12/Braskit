import { projectsTopic } from '@braskit/contracts'
import type { PanelHostApi, PanelWindowLocation } from '@braskit/workbench'
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { registration } from '../../project-switch/authority.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { textareaDisplayValue } from '../../review-handoff/model.ts'
import {
  draftOffsetAt,
  draftPositionAt,
  sameDraftRange,
  type DraftPosition,
  type DraftRange,
} from './draft-position.ts'
import { DraftPositionControls } from './DraftPositionControls.tsx'
import { invokePositionAction } from './draft-position-native.ts'
type Lease = { owner: object; id: number }
type Ticket = { lease: Lease; element: HTMLTextAreaElement; range: DraftRange }
type Form = { ticket: Ticket; line: string; column: string; invalid: boolean }
type Position = { lease: Lease; range: DraftRange; start: DraftPosition; end: DraftPosition }
const rangeOf = (element: HTMLTextAreaElement): DraftRange => ({
  start: element.selectionStart,
  end: element.selectionEnd,
})
/** Local selection navigation only. Never edits, submits or obtains another file. */
export function useDraftPosition({
  file,
  root,
  draftRef,
  location,
  visibility,
  sourceLive,
  findOpen,
  retireSelection,
  selectionChanged,
}: {
  file: { id: number; draft: string }
  root: RefObject<HTMLDivElement | null>
  draftRef: RefObject<HTMLTextAreaElement | null>
  location: PanelWindowLocation | undefined
  visibility: PanelHostApi['panelVisibility']
  sourceLive(): boolean
  findOpen: boolean
  retireSelection(): void
  selectionChanged(): void
}) {
  const { t } = useTranslation()
  const client = useSession(),
    connection = useConnection(),
    project = useWorkbenchProject()
  const broker = useContext(ReviewHandoffContext)
  const route = useContext(ProjectSwitchContext)
  const store = route && project ? client.collection(projectsTopic) : null
  const owner = useMemo(
    () => ({}),
    [
      file,
      client,
      connection,
      project,
      broker,
      location,
      visibility,
      findOpen,
      route?.client,
      route?.value,
      route?.available,
      store,
    ],
  )
  const nextId = useRef(0)
  const live = useRef<Lease | null>(null)
  const held = useRef<Form | null>(null)
  const composing = useRef(false)
  const lineRef = useRef<HTMLInputElement>(null),
    columnRef = useRef<HTMLInputElement>(null)
  const [lease, setLease] = useState<Lease>(() => ({ owner, id: 0 }))
  const [available, setAvailable] = useState(false)
  const [form, setForm] = useState<Form | null>(null)
  const [position, setPosition] = useState<Position | null>(null)
  const renew = useCallback(() => {
    held.current = null
    composing.current = false
    setForm(null)
    setPosition(null)
    const grant = { owner, id: ++nextId.current }
    live.current = grant
    setLease(grant)
    return grant
  }, [owner])
  useLayoutEffect(() => {
    let active = true
    function reset() {
      if (!active) return
      const grant = renew()
      let visible = false
      try {
        visible =
          location?.isPoppedOut() === false &&
          visibility?.isVisible() === true &&
          document.visibilityState === 'visible'
      } catch {
        /* unavailable */
      }
      if (active && live.current === grant) setAvailable(visible)
    }
    function unavailable() {
      if (!active) return
      renew()
      setAvailable(false)
    }
    const offLink = client.connection.subscribe(reset)
    const offDock = location?.onChange(reset)
    const offVisibility = visibility?.onChange(reset)
    const offRegistration =
      store && project
        ? store.subscribe((next, previous) => {
            if (registration(next, project) !== registration(previous, project)) reset()
          })
        : undefined
    const offBroker =
      project !== null
        ? broker?.subscribe(() => {
            if (!broker.matches(project, client)) unavailable()
          })
        : undefined
    document.addEventListener('visibilitychange', reset)
    window.addEventListener('pagehide', unavailable)
    window.addEventListener('pageshow', reset)
    window.addEventListener('blur', unavailable)
    window.addEventListener('focus', reset)
    reset()
    return () => {
      active = false
      if (live.current?.owner === owner) {
        live.current = null
        held.current = null
      }
      offLink()
      offDock?.()
      offVisibility?.()
      offRegistration?.()
      offBroker?.()
      document.removeEventListener('visibilitychange', reset)
      window.removeEventListener('pagehide', unavailable)
      window.removeEventListener('pageshow', reset)
      window.removeEventListener('blur', unavailable)
      window.removeEventListener('focus', reset)
    }
  }, [owner, renew, client, location, visibility, broker, project, store])
  const previousRoute = useRef(route)
  useLayoutEffect(() => {
    const prev = previousRoute.current
    previousRoute.current = route
    if (prev && prev !== route) {
      try {
        if (!route || !prev.permitsScope()) renew()
      } catch {
        renew()
      }
    }
  }, [route, renew])
  function permits(grant: Lease, control?: HTMLElement): HTMLTextAreaElement | null {
    const container = root.current,
      element = draftRef.current
    const current = () => live.current === grant && grant.owner === owner
    const mounted = () =>
      container !== null &&
      element !== null &&
      root.current === container &&
      draftRef.current === element &&
      container.isConnected &&
      element.isConnected &&
      container.ownerDocument === window.document &&
      element.ownerDocument === window.document &&
      container.contains(element) &&
      !element.closest('[hidden]') &&
      (!control ||
        (control.isConnected &&
          control.ownerDocument === window.document &&
          container.contains(control) &&
          !control.matches(':disabled')))
    if (!current() || !mounted() || element === null) return null
    try {
      if (
        location?.isPoppedOut() !== false ||
        visibility?.isVisible() !== true ||
        document.visibilityState !== 'visible' ||
        client.connection.getState() !== connection ||
        !sourceLive() ||
        (route &&
          (route.client !== client ||
            route.value !== (project ?? '') ||
            !route.available ||
            !route.permitsScope())) ||
        (store && project && !registration(store.getState(), project)) ||
        (project !== null && broker && !broker.matches(project, client))
      )
        return null
      if (element.value !== textareaDisplayValue(file.draft)) return null
    } catch {
      return null
    }
    return mounted() && current() ? element : null
  }
  function retire(grant = lease) {
    if (live.current === grant && grant.owner === owner) renew()
  }
  function exact(ticket: Ticket, control?: HTMLElement) {
    try {
      const element = permits(ticket.lease, control)
      return (
        element !== null &&
        element === ticket.element &&
        sameDraftRange(rangeOf(element), ticket.range) &&
        live.current === ticket.lease
      )
    } catch {
      return false
    }
  }
  function refresh() {
    if (live.current !== lease || !available) return
    try {
      const pending = held.current
      if (pending && !exact(pending.ticket)) {
        retire(pending.ticket.lease)
        return
      }
      const element = permits(lease)
      if (element && document.activeElement === element && document.hasFocus()) {
        const range = rangeOf(element)
        const start = draftPositionAt(element.value, range.start)
        const end = draftPositionAt(element.value, range.end)
        if (
          start &&
          end &&
          range.start <= range.end &&
          permits(lease) === element &&
          sameDraftRange(rangeOf(element), range) &&
          document.activeElement === element &&
          document.hasFocus() &&
          live.current === lease
        ) {
          setPosition((old) =>
            old?.lease === lease && sameDraftRange(old.range, range)
              ? old
              : { lease, range, start, end },
          )
          return
        }
      }
    } catch {}
    if (live.current === lease) setPosition(null)
  }
  // Run only on actual events/commits; no periodic status work.
  useEffect(() => {
    refresh()
    document.addEventListener('selectionchange', refresh)
    return () => document.removeEventListener('selectionchange', refresh)
  })
  function publish(item: Form) {
    held.current = item
    setForm(item)
  }
  function open(control: HTMLElement): boolean {
    if (!available || findOpen || live.current !== lease) return false
    const existing = held.current
    if (existing) {
      if (
        existing !== form ||
        !exact(existing.ticket, control) ||
        !lineRef.current ||
        !exact(existing.ticket, lineRef.current) ||
        held.current !== existing ||
        live.current !== existing.ticket.lease
      )
        return false
      const input = lineRef.current
      return invokePositionAction(
        input,
        () => input.focus,
        () =>
          held.current === existing && lineRef.current === input && exact(existing.ticket, input),
      )
    }
    const element = permits(lease, control)
    if (!element) return false
    const range = rangeOf(element)
    const start = draftPositionAt(element.value, range.start),
      end = draftPositionAt(element.value, range.end)
    if (
      !start ||
      !end ||
      range.start > range.end ||
      permits(lease, control) !== element ||
      !sameDraftRange(range, rangeOf(element)) ||
      live.current !== lease
    )
      return false
    const grant = renew()
    publish({
      ticket: { lease: grant, element, range },
      line: String(start.line),
      column: String(start.column),
      invalid: false,
    })
    return true
  }
  const focused = useRef<Ticket | null>(null)
  useLayoutEffect(() => {
    const ticket = form?.ticket,
      input = lineRef.current
    if (!ticket || focused.current === ticket) return
    focused.current = ticket
    if (!input || held.current?.ticket !== ticket || !exact(ticket, input)) {
      retire(ticket.lease)
      return
    }
    const allowed = () =>
      held.current?.ticket === ticket && lineRef.current === input && exact(ticket, input)
    if (!invokePositionAction(input, () => input.focus, allowed)) {
      retire(ticket.lease)
      return
    }
    if (
      !invokePositionAction(
        input,
        () => input.select,
        () => allowed() && document.activeElement === input,
      )
    )
      retire(ticket.lease)
  })
  function change(control: HTMLInputElement, key: 'line' | 'column') {
    const item = held.current
    if (
      !item ||
      item !== form ||
      (key === 'line' ? lineRef.current : columnRef.current) !== control
    )
      return
    if (!exact(item.ticket, control)) {
      retire(item.ticket.lease)
      return
    }
    const value = control.value
    if (value.length <= 5 && held.current === item && live.current === item.ticket.lease)
      publish({ ...item, [key]: value, invalid: false })
  }
  function cancel(control: HTMLElement): boolean {
    const item = held.current
    if (!item || item !== form) return false
    const ticket = item.ticket
    const allowed = exact(ticket, control)
    if (held.current !== item || live.current !== ticket.lease) return false
    held.current = null
    setForm(null)
    if (allowed)
      invokePositionAction(
        ticket.element,
        () => ticket.element.focus,
        () => exact(ticket, ticket.element),
      )
    retire(ticket.lease)
    return true
  }
  function jump(control: HTMLFormElement) {
    const item = held.current
    if (!item || item !== form || composing.current || findOpen) return
    const ticket = item.ticket,
      element = ticket.element
    const inputs = () =>
      lineRef.current?.isConnected === true &&
      columnRef.current?.isConnected === true &&
      control.contains(lineRef.current) &&
      control.contains(columnRef.current) &&
      lineRef.current.value === item.line &&
      columnRef.current.value === item.column
    if (
      !exact(ticket, control) ||
      !inputs() ||
      held.current !== item ||
      live.current !== ticket.lease
    ) {
      if (held.current === item) retire(ticket.lease)
      return
    }
    const offset = draftOffsetAt(element.value, item.line, item.column)
    if (
      !exact(ticket, control) ||
      !inputs() ||
      held.current !== item ||
      live.current !== ticket.lease
    ) {
      if (held.current === item) retire(ticket.lease)
      return
    }
    if (offset === null) {
      publish({ ...item, invalid: true })
      return
    }
    // Consume the form before callbacks. Retire only this grant after focus/selection.
    held.current = null
    setForm(null)
    try {
      if (ticket.range.start !== offset || ticket.range.end !== offset) retireSelection()
      const allowed = () => exact(ticket, element)
      if (!invokePositionAction(element, () => element.focus, allowed)) return
      const focused = () => allowed() && document.activeElement === element
      if (!invokePositionAction(element, () => element.setSelectionRange, focused, offset, offset))
        return
      if (
        permits(ticket.lease, element) === element &&
        sameDraftRange(rangeOf(element), { start: offset, end: offset }) &&
        document.activeElement === element &&
        live.current === ticket.lease
      )
        selectionChanged()
    } finally {
      retire(ticket.lease)
    }
  }
  function blur() {
    if (live.current === lease) setPosition(null)
  }
  const currentForm =
    available && form?.ticket.lease === lease && live.current === lease && lease.owner === owner
      ? form
      : null
  const shown =
    available && position?.lease === lease && live.current === lease && lease.owner === owner
      ? position
      : null
  const canGo =
    available &&
    lease.owner === owner &&
    live.current === lease &&
    !findOpen &&
    route?.available !== false
  const status =
    shown === null
      ? t('panel.localFile.position.inactive')
      : shown.range.start === shown.range.end
        ? t('panel.localFile.position.caret', shown.start)
        : t('panel.localFile.position.selection', {
            startLine: shown.start.line,
            startColumn: shown.start.column,
            endLine: shown.end.line,
            endColumn: shown.end.column,
          })
  return {
    open,
    cancel,
    retire,
    refresh,
    blur,
    content: (
      <DraftPositionControls
        leaseId={lease.id}
        status={status}
        canGo={canGo}
        form={
          currentForm
            ? {
                id: currentForm.ticket.lease.id,
                line: currentForm.line,
                column: currentForm.column,
                invalid: currentForm.invalid,
              }
            : null
        }
        lineRef={lineRef}
        columnRef={columnRef}
        open={open}
        cancel={cancel}
        change={change}
        jump={jump}
        compositionStart={() => {
          if (held.current === currentForm) composing.current = true
        }}
        compositionEnd={() => {
          if (held.current?.ticket === currentForm?.ticket) composing.current = false
        }}
      />
    ),
  }
}
