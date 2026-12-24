import type { ConnectionState } from '@braskit/client-core'
import { projectsTopic, type Project } from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { PanelWindowLocation, PanelVisibility } from '@braskit/workbench'
import {
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type ChangeEvent,
  type MouseEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { registration } from '../../project-switch/authority.ts'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { LOCAL_FILE_MAX_BYTES } from './read-text.ts'
import type { LocalImport } from './local-file-import.ts'
import {
  catalogCanOpen,
  catalogEntryMatches,
  selectedFileCatalog,
  type CatalogEntry,
  type OpenBudget,
} from './selected-file-catalog.ts'
const labels = 'panel.localFile.catalog' as const
const wrap = 'h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere'
type Scope = {
  owner: object
  epoch: number
  root: HTMLElement
  connection: ConnectionState
  project: Project | null
}
type Catalog = { id: number; scope: Scope; entries: readonly CatalogEntry[] }
type Pick = { scope: Scope; input: HTMLInputElement; token: object; generation: number }
type Opening = { scope: Scope; handle: LocalImport | null }
type Feedback = 'limit' | 'invalid' | 'unavailable' | null
function visible(element: HTMLElement) {
  if (
    !element.isConnected ||
    element.ownerDocument !== window.document ||
    element.closest('[hidden]') ||
    document.visibilityState === 'hidden'
  )
    return false
  if (typeof element.checkVisibility === 'function')
    return element.checkVisibility({ visibilityProperty: true })
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    )
      return false
  }
  return true
}
/** The catalog owns only one-time browser File grants, never a directory or a path. */
export function useSelectedFileCatalog(props: {
  owner: object
  draftRevision: object | null
  root: RefObject<HTMLElement | null>
  location: PanelWindowLocation | undefined
  visibility: PanelVisibility | undefined
  blocked: boolean
  budget: OpenBudget
  canUse(): boolean
  beginPicker(): object | null
  finishPicker(token: object): boolean
  open(file: File, permits: () => boolean): LocalImport | null
}) {
  const { t, i18n } = useTranslation()
  const client = useSession()
  const connection = useConnection()
  const projectId = useWorkbenchProject()
  const context = useContext(ReviewHandoffContext)
  const handoff = context?.matches(projectId, client) ? context : null
  const route = useContext(ProjectSwitchContext)
  const store = client.collection(projectsTopic)
  const rows = useStore(store)
  const project = projectId ? registration(rows, projectId) : null
  const input = useRef<HTMLInputElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const buttons = useRef(new Map<CatalogEntry, HTMLButtonElement>())
  const beginning = useRef<object | null>(null)
  const picking = useRef<Pick | null>(null)
  const selecting = useRef<Pick | null>(null)
  const opening = useRef<Opening | null>(null)
  const held = useRef<Catalog | null>(null)
  const nextCatalogId = useRef(0)
  // Local weak render identities prevent stale row nodes surviving an edit/switch commit.
  const draftKeys = useRef(new WeakMap<object, number>())
  const nextDraftKey = useRef(0)
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [epoch, setEpoch] = useState(0)
  const liveEpoch = useRef(epoch)
  const [inputEpoch, setInputEpoch] = useState(0)
  const liveInputEpoch = useRef(inputEpoch)
  const rotateInput = useCallback(() => setInputEpoch(++liveInputEpoch.current), [])
  const inputId = useId()
  const hintId = useId()
  const finishPicker = props.finishPicker
  const ready =
    connection.status === 'open' &&
    connection.session.scopes.includes('read') &&
    props.location?.isPoppedOut() === false &&
    props.visibility?.isVisible() === true &&
    (projectId === null ||
      (typeof project === 'object' &&
        project !== null &&
        project.inspection.status === 'ok' &&
        handoff?.matches(projectId, client) === true)) &&
    (!route ||
      (route.client === client && route.value === (projectId ?? '') && route.permitsScope()))
  const retire = useCallback(() => {
    const pick = picking.current
    const selection = selecting.current
    const pending = opening.current
    beginning.current = null
    picking.current = null
    selecting.current = null
    opening.current = null
    held.current = null
    if (pick) finishPicker(pick.token)
    if (selection) finishPicker(selection.token)
    pending?.handle?.cancel()
  }, [finishPicker])
  const clear = useCallback(() => {
    liveEpoch.current++
    retire()
    setEpoch(liveEpoch.current)
    setCatalog(null)
    setFeedback(null)
  }, [retire])
  useLayoutEffect(() => {
    clear()
    const offLink = client.connection.subscribe(clear)
    const offRows = store.subscribe(clear)
    const offProject = handoff?.subscribe(() => {
      if (!handoff.matches(projectId, client)) clear()
    })
    const offLocation = props.location?.onChange(clear)
    const offVisibility = props.visibility?.onChange(clear)
    window.document.addEventListener('visibilitychange', clear)
    window.addEventListener('pagehide', clear)
    window.addEventListener('pageshow', clear)
    // A native file chooser itself may shift focus; blur/focus are not a new selection.
    return () => {
      liveEpoch.current++
      offLink()
      offRows()
      offProject?.()
      offLocation?.()
      offVisibility?.()
      window.document.removeEventListener('visibilitychange', clear)
      window.removeEventListener('pagehide', clear)
      window.removeEventListener('pageshow', clear)
      retire()
    }
  }, [
    props.owner,
    props.location,
    props.visibility,
    projectId,
    client,
    store,
    handoff,
    clear,
    retire,
  ])
  useLayoutEffect(() => {
    const control = input.current
    if (!control) return
    function cancel() {
      const pending = picking.current
      if (pending?.input !== control || pending.generation !== liveInputEpoch.current) return
      picking.current = null
      selecting.current = null
      rotateInput()
      finishPicker(pending.token)
    }
    control.addEventListener('cancel', cancel)
    return () => control.removeEventListener('cancel', cancel)
  }, [epoch, inputEpoch, ready, finishPicker, rotateInput])
  function permits(scope: Scope) {
    const current = client.connection.getState()
    return (
      scope.owner === props.owner &&
      scope.epoch === liveEpoch.current &&
      scope.root === props.root.current &&
      visible(scope.root) &&
      current === scope.connection &&
      current.status === 'open' &&
      current.session.scopes.includes('read') &&
      props.location?.isPoppedOut() === false &&
      props.visibility?.isVisible() === true &&
      (projectId === null ||
        (scope.project !== null &&
          registration(store.getState(), projectId) === scope.project &&
          handoff?.matches(projectId, client) === true)) &&
      (!route ||
        (route.client === client && route.value === (projectId ?? '') && route.permitsScope())) &&
      scope.root === props.root.current &&
      visible(scope.root) &&
      client.connection.getState() === current &&
      scope.epoch === liveEpoch.current
    )
  }
  function inside(control: HTMLElement) {
    return !!props.root.current && props.root.current.contains(control) && visible(control)
  }
  function publish(next: Catalog | null) {
    held.current = next
    setCatalog(next)
  }
  function begin(event: MouseEvent<HTMLInputElement>) {
    const control = event.currentTarget
    const root = props.root.current
    if (
      !ready ||
      props.blocked ||
      !root ||
      !inside(control) ||
      !props.canUse() ||
      control !== input.current ||
      epoch !== liveEpoch.current ||
      inputEpoch !== liveInputEpoch.current ||
      beginning.current ||
      picking.current ||
      opening.current
    ) {
      event.preventDefault()
      return
    }
    const scope: Scope = {
      owner: props.owner,
      epoch,
      root,
      connection,
      project: typeof project === 'object' ? project : null,
    }
    const lease = {}
    beginning.current = lease
    if (!permits(scope) || beginning.current !== lease) {
      if (beginning.current === lease) beginning.current = null
      event.preventDefault()
      return
    }
    // A new authorized picker retires any earlier metadata continuation before callbacks.
    selecting.current = null
    publish(null)
    setFeedback(null)
    const token = props.beginPicker()
    if (
      !token ||
      !permits(scope) ||
      beginning.current !== lease ||
      control !== input.current ||
      inputEpoch !== liveInputEpoch.current
    ) {
      if (beginning.current === lease) beginning.current = null
      if (token) finishPicker(token)
      event.preventDefault()
      return
    }
    beginning.current = null
    picking.current = { scope, input: control, token, generation: inputEpoch }
  }
  function select(event: ChangeEvent<HTMLInputElement>) {
    const control = event.currentTarget
    const grant = picking.current
    if (
      !grant ||
      grant.input !== control ||
      control !== input.current ||
      grant.generation !== liveInputEpoch.current
    ) {
      control.value = ''
      return
    }
    const allowed = inside(control) && permits(grant.scope)
    if (picking.current !== grant || grant.generation !== liveInputEpoch.current) {
      control.value = ''
      return
    }
    // Retire the input node before metadata access. Only this exact selection may publish.
    picking.current = null
    selecting.current = grant
    const files = control.files
    if (selecting.current !== grant) {
      control.value = ''
      return
    }
    rotateInput()
    const released = finishPicker(grant.token)
    if (
      !released ||
      !allowed ||
      !props.canUse() ||
      !permits(grant.scope) ||
      selecting.current !== grant
    ) {
      if (selecting.current === grant) selecting.current = null
      control.value = ''
      return
    }
    const result = files ? selectedFileCatalog(files) : { kind: 'empty' as const }
    control.value = ''
    if (!props.canUse() || !permits(grant.scope) || selecting.current !== grant) {
      if (selecting.current === grant) selecting.current = null
      return
    }
    selecting.current = null
    if (result.kind === 'ready')
      publish({ id: ++nextCatalogId.current, scope: grant.scope, entries: result.entries })
    else if (result.kind !== 'empty') setFeedback(result.kind)
  }
  function open(captured: Catalog, entry: CatalogEntry, source: HTMLButtonElement) {
    if (
      held.current !== captured ||
      !captured.entries.includes(entry) ||
      buttons.current.get(entry) !== source ||
      !inside(source) ||
      !permits(captured.scope) ||
      !props.canUse() ||
      opening.current ||
      beginning.current ||
      picking.current ||
      selecting.current ||
      !catalogCanOpen(entry, props.budget) ||
      !catalogEntryMatches(entry)
    )
      return
    // A hostile metadata getter or synchronous notification cannot remint a retired selection.
    if (
      !props.canUse() ||
      !permits(captured.scope) ||
      held.current !== captured ||
      beginning.current ||
      picking.current ||
      selecting.current ||
      opening.current
    )
      return
    // Consume the row synchronously. The still-live one-use operation may finish even after
    // the selected row is removed; an unrelated gesture cannot reuse its browser File handle.
    const attempt: Opening = { scope: captured.scope, handle: null }
    opening.current = attempt
    publish({ ...captured, entries: captured.entries.filter((row) => row !== entry) })
    let handle: LocalImport | null
    try {
      handle = props.open(
        entry.file,
        () => opening.current === attempt && permits(attempt.scope) && opening.current === attempt,
      )
    } catch {
      handle = null
    }
    if (opening.current !== attempt) {
      handle?.cancel()
      return
    }
    if (!handle) {
      opening.current = null
      setFeedback('unavailable')
      return
    }
    attempt.handle = handle
    void handle.result.then(
      () => {
        if (opening.current === attempt) opening.current = null
      },
      () => {
        if (opening.current !== attempt) return
        opening.current = null
        setFeedback('unavailable')
      },
    )
  }
  function draftKey(revision: object | null) {
    if (!revision) return 0
    let key = draftKeys.current.get(revision)
    if (key === undefined) {
      key = ++nextDraftKey.current
      draftKeys.current.set(revision, key)
    }
    return key
  }
  const shown =
    ready && epoch === liveEpoch.current && catalog && held.current === catalog ? catalog : null
  const number = new Intl.NumberFormat(i18n.resolvedLanguage)
  return {
    clear,
    content: (
      <section
        aria-label={t(`${labels}.title`)}
        className="grid min-w-0 gap-2 rounded-(--bk-radius) border border-border p-2"
      >
        <h3 className="font-semibold">{t(`${labels}.title`)}</h3>
        <p id={hintId} className="text-muted">
          {t(`${labels}.disclosure`)}
        </p>
        <label htmlFor={inputId}>{t(`${labels}.browse`)}</label>
        <input
          key={`${epoch}:${inputEpoch}`}
          ref={input}
          id={inputId}
          type="file"
          multiple
          aria-describedby={hintId}
          disabled={!ready || props.blocked}
          className="min-w-0 max-w-full"
          onClick={begin}
          onChange={select}
        />
        {!ready && <p className="text-muted">{t(`${labels}.scopeUnavailable`)}</p>}
        {feedback && (
          <p role="alert" className="text-error">
            {t(`${labels}.${feedback}`)}
          </p>
        )}
        {shown && (
          <>
            <p role="status" className="text-muted">
              {shown.entries.length
                ? t(`${labels}.remaining`, { count: shown.entries.length })
                : t(`${labels}.empty`)}
            </p>
            <ul aria-label={t(`${labels}.files`)} className="grid min-w-0 gap-1">
              {shown.entries.map((entry) => {
                const allowed = catalogCanOpen(entry, props.budget)
                return (
                  <li
                    key={`${shown.id}:${draftKey(props.draftRevision)}:${entry.ordinal}`}
                    className="grid min-w-0 gap-1 rounded-(--bk-radius) border border-border p-1"
                  >
                    <p className="text-muted">
                      {t(`${labels}.bytes`, { size: number.format(entry.size) })}
                    </p>
                    <Button
                      ref={(button) => {
                        if (button) buttons.current.set(entry, button)
                        else buttons.current.delete(entry)
                      }}
                      type="button"
                      size="sm"
                      variant="secondary"
                      className={wrap}
                      disabled={props.blocked || !allowed}
                      onClick={(event) => open(shown, entry, event.currentTarget)}
                    >
                      {t(`${labels}.open`, { number: entry.ordinal, name: entry.name })}
                    </Button>
                    {!allowed && (
                      <p className="text-muted">
                        {t(
                          entry.size > LOCAL_FILE_MAX_BYTES
                            ? `${labels}.tooLarge`
                            : `${labels}.draftLimit`,
                        )}
                      </p>
                    )}
                  </li>
                )
              })}
            </ul>
            <Button
              key={`close:${shown.id}`}
              ref={close}
              type="button"
              size="sm"
              variant="secondary"
              className={wrap}
              onClick={(event) => {
                if (
                  close.current === event.currentTarget &&
                  held.current === shown &&
                  inside(event.currentTarget)
                )
                  clear()
              }}
            >
              {t(`${labels}.close`)}
            </Button>
          </>
        )}
      </section>
    ),
  }
}
