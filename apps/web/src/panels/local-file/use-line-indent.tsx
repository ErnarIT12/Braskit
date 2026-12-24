import { projectsTopic } from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { PanelHostApi, PanelWindowLocation } from '@braskit/workbench'
import {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'
import { registration } from '../../project-switch/authority.ts'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { textareaDisplayValue } from '../../review-handoff/model.ts'
import { sameDraftRange, type DraftRange } from './draft-position.ts'
import {
  focusTextareaSurface,
  readTextareaSurface,
  sameDraftSurface,
  selectTextareaSurface,
  type DraftDirection,
} from './draft-surface.ts'
import { indentDraftLines, type IndentMode } from './line-indent.ts'
import { duplicateDraftLines } from './line-duplicate.ts'

type LineMode = IndentMode | 'duplicate'

type Draft = { id: number; original: string; draft: string }
type Lease = { scope: object; epoch: object; file: Draft; id: number }
type Restore = {
  epoch: object
  expected: Draft
  element: HTMLTextAreaElement
  trigger: HTMLButtonElement
  range: DraftRange
  direction: DraftDirection
  beforeDisplay: string
  beforeRange: DraftRange
  beforeDirection: DraftDirection
}
type Feedback = 'unchanged' | 'draftLimit' | 'draftInvalid' | 'draftLineBreaks' | 'unavailable'
const wrap = 'h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere'

/** One local edit transaction, then optionally restore its exact selection after the parent commits. */
export function useLineIndent({
  file,
  root,
  draftRef,
  afterCommit,
  location,
  visibility,
  findOpen,
  findClosed,
  sourceLive,
  retirePosition,
  edit,
  selectionChanged,
}: {
  file: Draft
  root: RefObject<HTMLDivElement | null>
  draftRef: RefObject<HTMLTextAreaElement | null>
  afterCommit: RefObject<(() => void) | null>
  location: PanelWindowLocation | undefined
  visibility: PanelHostApi['panelVisibility']
  findOpen: boolean
  findClosed(): boolean
  sourceLive(): boolean
  retirePosition(): void
  edit(text: string, displayed: boolean, permit: () => boolean): Draft | null
  selectionChanged(): void
}) {
  const { t } = useTranslation()
  const client = useSession(),
    connection = useConnection(),
    project = useWorkbenchProject()
  const broker = useContext(ReviewHandoffContext),
    route = useContext(ProjectSwitchContext)
  const store = route && project ? client.collection(projectsTopic) : null
  // Any committed route transition is conservative. Same-turn changes have subscriptions below.
  const scope = useMemo(
    () => ({}),
    [client, connection, project, broker, route, store, location, visibility, findOpen],
  )
  const epoch = useRef<object>({}),
    nextId = useRef(0)
  const currentFile = useRef(file),
    live = useRef<Lease | null>(null)
  const attempt = useRef<object | null>(null),
    restoration = useRef<object | null>(null)
  const pending = useRef<Restore | null>(null),
    composing = useRef(false)
  const [lease, setLease] = useState<Lease>(() => ({ scope, epoch: epoch.current, file, id: 0 }))
  const [available, setAvailable] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const issue = useCallback(
    (target: Draft) => {
      const grant = { scope, epoch: epoch.current, file: target, id: ++nextId.current }
      live.current = grant
      setLease(grant)
      setFeedback(null)
      return grant
    },
    [scope],
  )
  useLayoutEffect(() => {
    let active = true
    function reset(forceUnavailable = false) {
      if (!active) return
      epoch.current = {}
      attempt.current = null
      restoration.current = null
      pending.current = null
      if (forceUnavailable) composing.current = false
      const grant = issue(currentFile.current)
      let visible = false
      try {
        visible =
          !forceUnavailable &&
          location?.isPoppedOut() === false &&
          visibility?.isVisible() === true &&
          document.visibilityState === 'visible'
      } catch {
        /* unavailable */
      }
      if (active && live.current === grant) setAvailable(visible)
    }
    const changed = () => reset()
    const unavailable = () => reset(true)
    const offLink = client.connection.subscribe(changed)
    const offDock = location?.onChange(changed)
    const offVisibility = visibility?.onChange(changed)
    const offBroker =
      project !== null
        ? broker?.subscribe(() => {
            if (!broker.matches(project, client)) unavailable()
          })
        : undefined
    const offRegistration =
      store && project
        ? store.subscribe((next, previous) => {
            if (registration(next, project) !== registration(previous, project)) changed()
          })
        : undefined
    document.addEventListener('visibilitychange', changed)
    window.addEventListener('pagehide', unavailable)
    window.addEventListener('pageshow', changed)
    window.addEventListener('blur', unavailable)
    window.addEventListener('focus', changed)
    changed()
    return () => {
      active = false
      if (live.current?.scope === scope) {
        live.current = null
        pending.current = null
        attempt.current = null
        restoration.current = null
      }
      offLink()
      offDock?.()
      offVisibility?.()
      offBroker?.()
      offRegistration?.()
      document.removeEventListener('visibilitychange', changed)
      window.removeEventListener('pagehide', unavailable)
      window.removeEventListener('pageshow', changed)
      window.removeEventListener('blur', unavailable)
      window.removeEventListener('focus', changed)
    }
  }, [scope, issue, client, location, visibility, broker, project, store])
  useLayoutEffect(() => {
    currentFile.current = file
    // A successful own commit produces a new exact object; any other file clears restoration.
    if (
      pending.current &&
      (pending.current.expected !== file || pending.current.epoch !== epoch.current)
    )
      pending.current = null
    issue(file)
  }, [file, issue])

  function permits(grant: Lease, control?: HTMLElement): HTMLTextAreaElement | null {
    const container = root.current,
      element = draftRef.current
    const exact = () =>
      live.current === grant &&
      grant.scope === scope &&
      grant.epoch === epoch.current &&
      grant.file === file &&
      currentFile.current === file &&
      !findOpen &&
      findClosed() &&
      !composing.current &&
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
    if (!exact() || element === null) return null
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
        (project !== null && broker && !broker.matches(project, client)) ||
        element.value !== textareaDisplayValue(file.draft)
      )
        return null
    } catch {
      return null
    }
    return exact() ? element : null
  }
  function noteGesture() {
    pending.current = null
    attempt.current = null
    restoration.current = null
  }
  function noteSelection() {
    attempt.current = null
    const item = pending.current
    if (!item || currentFile.current === item.expected) return
    // A newer explicit selection while the old displayed text is still present
    // supersedes the queued local restoration. React's committed value change is not an old selection.
    try {
      if (item.element.value === item.beforeDisplay) {
        const reading = readTextareaSurface(item.element, item.beforeDisplay)
        if (
          !reading ||
          !sameDraftRange(reading.range, item.beforeRange) ||
          reading.direction !== item.beforeDirection
        )
          pending.current = null
      }
    } catch {
      pending.current = null
    }
  }
  function retireFindTransition() {
    noteGesture()
    epoch.current = {}
    if (live.current?.scope === scope) issue(file)
  }
  function composition(started: boolean) {
    noteGesture()
    composing.current = started
    if (live.current?.scope === scope) issue(file)
  }
  function run(mode: LineMode, trigger: HTMLButtonElement) {
    if (attempt.current || composing.current || !available) return
    const element = permits(lease, trigger)
    if (!element) return
    const reading = readTextareaSurface(element, textareaDisplayValue(file.draft))
    if (!reading) {
      if (permits(lease, trigger) === element && live.current === lease) setFeedback('draftInvalid')
      return
    }
    const { range, direction, display } = reading
    const exactSelection = () => {
      if (permits(lease, trigger) !== element) return false
      const current = readTextareaSurface(element, display)
      return (
        current !== null &&
        sameDraftSurface(reading, current) &&
        draftRef.current === element &&
        live.current === lease
      )
    }
    const result =
      mode === 'duplicate'
        ? duplicateDraftLines(file.original, file.draft, display, range)
        : indentDraftLines(file.original, file.draft, display, range, mode)
    if (!exactSelection()) return
    if (result.kind !== 'ready') {
      setFeedback(result.kind)
      return
    }
    if (!result.changed) {
      setFeedback('unchanged')
      return
    }
    const operation = {}
    attempt.current = operation
    const permit = () =>
      attempt.current === operation && exactSelection() && attempt.current === operation
    try {
      if (!permit()) return
      retirePosition()
      if (!permit()) return
      const changed = edit(result.draft, false, permit)
      if (!changed) {
        if (permit()) setFeedback('unavailable')
        return
      }
      if (
        changed.id !== file.id ||
        changed.original !== file.original ||
        changed.draft !== result.draft ||
        live.current !== lease ||
        epoch.current !== lease.epoch ||
        attempt.current !== operation
      )
        return
      pending.current = {
        epoch: lease.epoch,
        expected: changed,
        element,
        trigger,
        range: result.range,
        direction,
        beforeDisplay: display,
        beforeRange: range,
        beforeDirection: direction,
      }
    } finally {
      if (attempt.current === operation) attempt.current = null
    }
  }
  function restore() {
    const item = pending.current
    if (!item) return
    pending.current = null
    const grant = live.current
    if (
      !grant ||
      item.epoch !== epoch.current ||
      item.expected !== file ||
      grant.file !== file ||
      draftRef.current !== item.element
    )
      return
    const token = {}
    restoration.current = token
    const element = item.element,
      trigger = item.trigger
    const display = textareaDisplayValue(item.expected.draft)
    function focusOwned() {
      const focused = document.activeElement
      return (
        focused === element ||
        focused === trigger ||
        (focused === document.body && (!trigger.isConnected || trigger.disabled))
      )
    }
    const permit = () =>
      restoration.current === token &&
      item.epoch === epoch.current &&
      permits(grant) === element &&
      focusOwned() &&
      restoration.current === token
    const focused = () => permit() && document.activeElement === element
    try {
      if (!focusTextareaSurface(element, display, permit)) return
      if (!selectTextareaSurface(element, display, item.range, focused, item.direction)) return
      if (focused()) {
        const reading = readTextareaSurface(element, display)
        if (
          reading &&
          sameDraftRange(reading.range, item.range) &&
          draftRef.current === element &&
          document.activeElement === element &&
          restoration.current === token
        )
          selectionChanged()
      }
    } finally {
      if (restoration.current === token) restoration.current = null
    }
  }
  // Child layout publishes callback; parent invokes it only after installing committed file.
  useLayoutEffect(() => {
    afterCommit.current = restore
    return () => {
      if (afterCommit.current === restore) afterCommit.current = null
    }
  })
  const enabled =
    available &&
    lease.scope === scope &&
    lease.file === file &&
    live.current === lease &&
    !findOpen &&
    !composing.current &&
    route?.available !== false
  const shownFeedback =
    lease.scope === scope && lease.file === file && live.current === lease ? feedback : null
  return {
    noteGesture,
    noteSelection,
    retireFindTransition,
    composition,
    content: (
      <div
        key={'indent-lease:' + lease.id}
        role="group"
        aria-label={t('panel.localFile.indent.group')}
        className="grid min-w-0 gap-1"
      >
        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className={wrap}
            disabled={!enabled}
            onClick={(event) => run('indent', event.currentTarget)}
          >
            {t('panel.localFile.indent.indent')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className={wrap}
            disabled={!enabled}
            onClick={(event) => run('outdent', event.currentTarget)}
          >
            {t('panel.localFile.indent.outdent')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className={wrap}
            disabled={!enabled}
            onClick={(event) => run('duplicate', event.currentTarget)}
          >
            {t('panel.localFile.indent.duplicate')}
          </Button>
          <span className="text-xs text-muted wrap-anywhere">
            {t('panel.localFile.indent.hint')}
          </span>
        </div>
        {shownFeedback && (
          <p
            role={shownFeedback === 'unchanged' ? 'status' : 'alert'}
            className="text-xs text-muted"
          >
            {t(`panel.localFile.indent.${shownFeedback}`)}
          </p>
        )}
      </div>
    ),
  }
}
