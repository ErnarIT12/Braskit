import { projectsTopic } from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { PanelHostApi } from '@braskit/workbench'
import {
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { registration } from '../../project-switch/authority.ts'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { focusTextareaSurface } from './draft-surface.ts'
import { captureNewDraftControl, captureDraftFocus } from './new-draft-native.ts'
import type { LocalFile, State } from './local-draft-state.ts'
import type { LocalFileBatch } from './read-text.ts'
import { appendUntitledDraft, newUntitledDraft } from './untitled-draft.ts'
import { useDraftNavigationScope } from './use-draft-navigation-scope.ts'

type Pending = {
  token: object
  next: State
  previous: State | null
  file: LocalFile
  source: HTMLButtonElement
  root: HTMLElement
  focusOwned: boolean
  revoked: boolean
  permits(finalNative?: () => boolean): boolean
}
function displayed(element: HTMLElement) {
  if (
    !element.isConnected ||
    element.ownerDocument !== window.document ||
    element.closest('[hidden]') ||
    document.visibilityState !== 'visible'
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

/** Local creation is a synchronous reservation held through publication, not a native File import. */
export function useNewTextDraft(props: {
  owner: object
  view: State | null
  file: LocalFile | null
  root: RefObject<HTMLElement | null>
  draftRef: RefObject<HTMLTextAreaElement | null>
  picker: RefObject<object | null>
  active: RefObject<LocalFileBatch | null>
  downloadable: RefObject<LocalFile | null>
  nextFileId: RefObject<number>
  setState: Dispatch<SetStateAction<State | null>>
  location: PanelHostApi['windowLocation']
  visibility: PanelHostApi['panelVisibility']
  retireSource(): void
}) {
  const { t } = useTranslation()
  const client = useSession(),
    link = useConnection(),
    projectId = useWorkbenchProject()
  const route = useContext(ProjectSwitchContext),
    broker = useContext(ReviewHandoffContext)
  const store = client.collection(projectsTopic),
    rows = useStore(store)
  const project = projectId ? registration(rows, projectId) : null
  const button = useRef<HTMLButtonElement>(null)
  const committed = useRef<{ owner: object; view: State | null; file: LocalFile | null } | null>(
    null,
  )
  const attempt = useRef<object | null>(null),
    pending = useRef<Pending | null>(null)
  const [generation, setGeneration] = useState(0)
  const liveGeneration = useRef(generation)
  const picker = props.picker,
    setState = props.setState
  // A scope change may occur in a host callback after enqueueing state but before commit.
  // Retain the shared picker lease until the exact rollback/retirement is committed.
  const retire = useCallback(() => {
    setGeneration(++liveGeneration.current)
    const inFlight = attempt.current
    attempt.current = null
    const item = pending.current
    if (item && !item.revoked) {
      item.revoked = true
      setState((current) => (current === item.next ? item.previous : current))
    } else if (!item && inFlight && picker.current === inFlight) picker.current = null
  }, [picker, setState])
  const scope = useDraftNavigationScope(props.location, props.visibility, retire)
  useLayoutEffect(() => {
    committed.current = { owner: props.owner, view: props.view, file: props.file }
    return () => {
      committed.current = null
    }
  }, [props.owner, props.view, props.file])
  useLayoutEffect(
    () => () => {
      // Parent unmount clears the entire local panel. Never publish or release a foreign picker.
      const token = pending.current?.token ?? attempt.current
      attempt.current = null
      pending.current = null
      if (token && picker.current === token) picker.current = null
    },
    [picker],
  )
  const keyMap = useRef(new WeakMap<object, number>()),
    nextKey = useRef(0)
  const keyOwner = props.view ?? props.owner
  let key = keyMap.current.get(keyOwner)
  if (key === undefined) {
    key = ++nextKey.current
    keyMap.current.set(keyOwner, key)
  }
  function scopePermits(finalNative: () => boolean = () => true) {
    try {
      const element = props.root.current
      return (
        !!projectId &&
        typeof project === 'object' &&
        project !== null &&
        project.inspection.status === 'ok' &&
        !!route &&
        route.client === client &&
        route.value === projectId &&
        route.available &&
        broker?.matches(projectId, client) === true &&
        link.status === 'open' &&
        link.session.scopes.includes('read') &&
        client.connection.getState() === link &&
        registration(store.getState(), projectId) === project &&
        !!element &&
        displayed(element) &&
        scope.permits() &&
        props.root.current === element &&
        element.isConnected &&
        element.ownerDocument === window.document &&
        registration(store.getState(), projectId) === project &&
        client.connection.getState() === link &&
        finalNative() &&
        route.permitsScope() &&
        generation === liveGeneration.current &&
        props.root.current === element &&
        scope.current()
      )
    } catch {
      return false
    }
  }
  function nativeSource(source: HTMLButtonElement, root: HTMLElement) {
    return (
      button.current === source &&
      props.root.current === root &&
      root.isConnected &&
      source.isConnected &&
      source.ownerDocument === window.document &&
      root.ownerDocument === window.document &&
      root.contains(source) &&
      !source.disabled &&
      button.current === source &&
      props.root.current === root &&
      source.isConnected &&
      root.isConnected &&
      source.ownerDocument === window.document &&
      root.ownerDocument === window.document &&
      root.contains(source)
    )
  }
  const available =
    !!projectId &&
    typeof project === 'object' &&
    project !== null &&
    project.inspection.status === 'ok' &&
    route?.client === client &&
    route.value === projectId &&
    route.available &&
    broker?.matches(projectId, client) === true &&
    link.status === 'open' &&
    link.session.scopes.includes('read') &&
    props.location !== undefined &&
    props.visibility !== undefined &&
    scope.current() &&
    generation === liveGeneration.current &&
    props.view?.status !== 'loading' &&
    newUntitledDraft(props.nextFileId.current, props.view?.files ?? []) !== null
  function create(source: HTMLButtonElement) {
    const root = props.root.current,
      old = props.view,
      expected = props.file,
      currentId = props.nextFileId.current
    const sameView = () =>
      committed.current?.owner === props.owner &&
      committed.current.view === old &&
      committed.current.file === expected &&
      props.downloadable.current === expected &&
      props.active.current === null &&
      props.nextFileId.current === currentId
    if (
      !available ||
      !root ||
      button.current !== source ||
      !sameView() ||
      picker.current ||
      pending.current ||
      attempt.current
    )
      return
    const token = {}
    attempt.current = token
    picker.current = token
    let published = false
    try {
      const finalControl = captureNewDraftControl(root, source)
      const exact = () =>
        attempt.current === token &&
        picker.current === token &&
        !pending.current &&
        sameView() &&
        button.current === source &&
        props.root.current === root &&
        generation === liveGeneration.current &&
        scope.current()
      const permit = () =>
        exact() &&
        displayed(source) &&
        nativeSource(source, root) &&
        scopePermits(() => nativeSource(source, root)) &&
        finalControl() &&
        exact()
      if (!permit()) return
      const file = newUntitledDraft(currentId, old?.files ?? [])
      if (!file) return
      const next = appendUntitledDraft(props.owner, old, file),
        focusOwned = document.activeElement === source
      props.retireSource()
      if (!permit()) return
      const item: Pending = {
        token,
        next,
        previous: old,
        file,
        source,
        root,
        focusOwned,
        revoked: false,
        permits: scopePermits,
      }
      // No host call or read follows until reservation is visible to every competing entry.
      props.nextFileId.current = file.id + 1
      props.downloadable.current = null
      pending.current = item
      published = true
      setState(next)
    } catch {
      // A host callback or stale scope must not create a draft.
    } finally {
      if (attempt.current === token) attempt.current = null
      if (!published && picker.current === token) picker.current = null
    }
  }
  function afterCommit() {
    const item = pending.current
    if (!item) return
    if (picker.current !== item.token) {
      pending.current = null
      return
    }
    const field = props.draftRef.current
    const finalControl = field ? captureNewDraftControl(item.root, field) : () => false
    if (props.view === item.next) {
      const exact = () =>
        !item.revoked &&
        pending.current === item &&
        picker.current === item.token &&
        props.file === item.file &&
        props.downloadable.current === item.file &&
        props.root.current === item.root &&
        !props.active.current &&
        committed.current?.owner === props.owner &&
        committed.current.view === item.next &&
        committed.current.file === item.file
      if (!exact() || !item.permits() || !finalControl() || !exact()) {
        if (pending.current === item && !item.revoked) retire()
        // A queued rollback has not committed yet. Hold the shared reservation.
        return
      }
    }
    if (pending.current !== item || picker.current !== item.token) return
    pending.current = null
    picker.current = null
    if (
      item.revoked ||
      props.view !== item.next ||
      props.file !== item.file ||
      props.downloadable.current !== item.file ||
      !item.focusOwned
    )
      return
    if (!field || props.draftRef.current !== field) return
    const finalFocus = captureDraftFocus(item.source)
    const exactFocus = () =>
      props.root.current === item.root &&
      props.draftRef.current === field &&
      props.downloadable.current === item.file &&
      !picker.current &&
      !props.active.current &&
      committed.current?.owner === props.owner &&
      committed.current.view === item.next &&
      committed.current.file === item.file &&
      generation === liveGeneration.current
    const ownsFocus = () =>
      item.root.contains(field) &&
      field.isConnected &&
      field.ownerDocument === window.document &&
      (document.activeElement === item.source ||
        (document.activeElement === document.body && !item.source.isConnected))
    const permit = () =>
      exactFocus() &&
      ownsFocus() &&
      item.permits(ownsFocus) &&
      finalControl() &&
      finalFocus() &&
      exactFocus()
    focusTextareaSurface(field, '', permit)
  }
  return {
    retire,
    afterCommit,
    content: projectId && (
      <div className="grid min-w-0 gap-1">
        <Button
          key={`new:${scope.id}:${generation}:${key}`}
          ref={button}
          size="sm"
          variant="secondary"
          type="button"
          className="h-auto min-h-(--bk-row-height) max-w-full whitespace-normal wrap-anywhere"
          disabled={!available}
          onClick={(event) => create(event.currentTarget)}
        >
          {t('panel.localFile.untitled.create')}
        </Button>
        <p className="text-xs text-muted">{t('panel.localFile.untitled.hint')}</p>
      </div>
    ),
  }
}
