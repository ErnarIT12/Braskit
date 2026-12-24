import { projectsTopic } from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { PanelHostApi } from '@braskit/workbench'
import {
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'
import { registration } from '../../project-switch/authority.ts'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { captureNewDraftControl } from './new-draft-native.ts'
import { requestDraftDownload } from './download-draft.ts'
import {
  DEFAULT_DRAFT_COPY_NAME,
  DRAFT_COPY_NAME_LIMIT,
  permitsDraftCopyName,
  suggestedDraftCopyName,
} from './draft-copy-name.ts'
import type { LocalFile } from './local-draft-state.ts'
import { useDraftNavigationScope } from './use-draft-navigation-scope.ts'

// A native download request is synchronous, but retirement callbacks can reenter it.
// Keep the physical lease across component/visibility retirement until its own stack unwinds.
const inFlight = new WeakMap<object, object>()
function claimDownload(client: object, token: object) {
  if (inFlight.has(client)) return false
  inFlight.set(client, token)
  return true
}
function releaseDownload(client: object, token: object) {
  if (inFlight.get(client) === token) inFlight.delete(client)
}

type Preview = {
  id: number
  revision: number
  file: LocalFile
  files: readonly LocalFile[]
  raw: string
  root: HTMLElement
  name: string
  permits(native: () => boolean): boolean
  current(): boolean
}
function captureInputValue(input: HTMLInputElement): () => string | null {
  const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.get
  return () => {
    try {
      return value ? (Reflect.apply(value, input, []) as string) : null
    } catch {
      return null
    }
  }
}

export function useNamedDraftCopy(props: {
  owner: object
  file: LocalFile | null
  files: readonly LocalFile[] | undefined
  root: RefObject<HTMLElement | null>
  location: PanelHostApi['windowLocation']
  visibility: PanelHostApi['panelVisibility']
  exact(file: LocalFile): boolean
  sourceLive(file: LocalFile): boolean
  reportFixed(ok: boolean): void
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
  const { owner, file, root } = props
  const openButton = useRef<HTMLButtonElement>(null),
    confirmButton = useRef<HTMLButtonElement>(null),
    input = useRef<HTMLInputElement>(null)
  const inputId = useId(),
    helpId = useId(),
    errorId = useId()
  const committed = useRef<{
    owner: object
    file: LocalFile | null
    files: readonly LocalFile[] | undefined
  } | null>(null)
  const held = useRef<Preview | null>(null),
    opening = useRef<object | null>(null),
    confirming = useRef<object | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [notice, setNotice] = useState<'requested' | 'failed' | null>(null)
  const [generation, setGeneration] = useState(0),
    liveGeneration = useRef(0),
    ids = useRef(0)
  const fileKeys = useRef(new WeakMap<LocalFile, number>()),
    nextKey = useRef(0)
  let fileKey = file ? fileKeys.current.get(file) : 0
  if (file && fileKey === undefined) {
    fileKey = ++nextKey.current
    fileKeys.current.set(file, fileKey)
  }
  const retire = useCallback(() => {
    opening.current = null
    confirming.current = null
    held.current = null
    setPreview(null)
    setNotice(null)
    setGeneration(++liveGeneration.current)
  }, [])
  const scope = useDraftNavigationScope(props.location, props.visibility, retire)
  useLayoutEffect(() => {
    committed.current = { owner, file, files: props.files }
    retire()
    return () => {
      committed.current = null
      opening.current = null
      confirming.current = null
      held.current = null
    }
  }, [owner, file, props.files, retire])
  const ready =
    !!file &&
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
    !!props.location &&
    !!props.visibility &&
    scope.current() &&
    generation === liveGeneration.current
  // Pure local identity fence for the last check after every native/host read.
  function exactFile(expected: LocalFile, raw: string, panel: HTMLElement) {
    return (
      committed.current?.owner === owner &&
      committed.current.file === expected &&
      committed.current.files === props.files &&
      root.current === panel &&
      expected.draft === raw &&
      props.exact(expected) &&
      scope.current() &&
      generation === liveGeneration.current
    )
  }
  function scopePermit(
    expected: LocalFile,
    raw: string,
    panel: HTMLElement,
    native: () => boolean,
  ) {
    try {
      return (
        ready &&
        exactFile(expected, raw, panel) &&
        !!projectId &&
        !!route &&
        !!broker &&
        registration(store.getState(), projectId) === project &&
        client.connection.getState() === link &&
        broker.matches(projectId, client) &&
        scope.permits() &&
        registration(store.getState(), projectId) === project &&
        client.connection.getState() === link &&
        route.permitsScope() &&
        native() &&
        exactFile(expected, raw, panel)
      )
    } catch {
      return false
    }
  }
  function open(source: HTMLButtonElement) {
    if (
      !ready ||
      !file ||
      inFlight.has(client) ||
      opening.current ||
      confirming.current ||
      held.current ||
      openButton.current !== source
    )
      return
    const panel = root.current,
      expected = file,
      raw = file.draft
    if (!panel) return
    const token = {}
    opening.current = token
    const exact = () =>
      opening.current === token &&
      !held.current &&
      !confirming.current &&
      openButton.current === source &&
      exactFile(expected, raw, panel)
    try {
      const native = captureNewDraftControl(panel, source)
      if (!exact() || !scopePermit(expected, raw, panel, native) || !native() || !exact()) return
      const files = props.files ?? []
      const name = suggestedDraftCopyName(expected, files)
      if (
        !name ||
        !permitsDraftCopyName(name, expected, files) ||
        !scopePermit(expected, raw, panel, native) ||
        !native() ||
        !exact()
      )
        return
      const p: Preview = {
        id: ++ids.current,
        revision: 0,
        file: expected,
        files,
        raw,
        root: panel,
        name,
        permits: (probe) => scopePermit(expected, raw, panel, probe),
        current: () => exactFile(expected, raw, panel),
      }
      held.current = p
      setPreview(p)
      setNotice(null)
    } finally {
      if (opening.current === token) opening.current = null
    }
  }
  function update(source: HTMLInputElement, p: Preview) {
    if (held.current !== p || input.current !== source || confirming.current || !p.current()) return
    const native = captureNewDraftControl(p.root, source),
      read = captureInputValue(source)
    const value = read()
    if (
      value === null ||
      value.length > DRAFT_COPY_NAME_LIMIT ||
      !p.permits(native) ||
      !native() ||
      read() !== value ||
      held.current !== p ||
      input.current !== source ||
      inFlight.has(client) ||
      confirming.current ||
      !p.current()
    )
      return
    const next = { ...p, name: value, revision: p.revision + 1 }
    held.current = next
    setPreview(next)
  }
  function confirm(source: HTMLButtonElement, p: Preview) {
    const field = input.current
    if (
      !field ||
      held.current !== p ||
      inFlight.has(client) ||
      confirming.current ||
      opening.current ||
      confirmButton.current !== source ||
      !p.current() ||
      !permitsDraftCopyName(p.name, p.file, p.files)
    )
      return
    const token = {}
    if (!claimDownload(client, token)) return
    confirming.current = token
    const exact = () =>
      confirming.current === token &&
      inFlight.get(client) === token &&
      held.current === p &&
      input.current === field &&
      confirmButton.current === source &&
      p.current()
    try {
      const read = captureInputValue(field),
        inputNative = captureNewDraftControl(p.root, field),
        buttonNative = captureNewDraftControl(p.root, source)
      const native = () => inputNative() && buttonNative() && read() === p.name
      const permits = () => exact() && p.permits(native) && native() && exact()
      if (!permits()) return
      const ok = requestDraftDownload(p.raw, p.name, { permits, current: exact })
      // A real system save dialog can blur/revoke the grant. Never publish into a newer preview.
      if (exact()) {
        held.current = null
        confirming.current = null
        setPreview(null)
        setNotice(ok ? 'requested' : 'failed')
      }
    } finally {
      if (confirming.current === token) confirming.current = null
      releaseDownload(client, token)
    }
  }
  // Retain old fixed .txt behavior in existing Shared/standalone contexts. A second
  // source/DOM check also protects the final anchor click from URL/setup reentry.
  function fixed(source: HTMLButtonElement) {
    const expected = file,
      panel = root.current
    if (
      !expected ||
      !panel ||
      inFlight.has(client) ||
      confirming.current ||
      opening.current ||
      generation !== liveGeneration.current
    )
      return
    const token = {}
    if (!claimDownload(client, token)) return
    confirming.current = token
    try {
      const exact = () =>
        confirming.current === token &&
        inFlight.get(client) === token &&
        generation === liveGeneration.current &&
        root.current === panel &&
        props.exact(expected)
      const native = captureNewDraftControl(panel, source)
      const permits = () => exact() && props.sourceLive(expected) && native() && exact()
      if (!permits()) return
      const ok = requestDraftDownload(expected.draft, DEFAULT_DRAFT_COPY_NAME, {
        permits,
        current: exact,
      })
      if (exact()) props.reportFixed(ok)
    } finally {
      if (confirming.current === token) confirming.current = null
      releaseDownload(client, token)
    }
  }
  const valid = preview !== null && permitsDraftCopyName(preview.name, preview.file, preview.files)
  return {
    retire,
    fixed,
    content: projectId && file && (
      <div className="grid w-full min-w-0 gap-2">
        {!preview ? (
          <Button
            key={`copy:${scope.id}:${generation}:${fileKey}`}
            ref={openButton}
            type="button"
            size="sm"
            variant="secondary"
            className="h-auto min-h-(--bk-row-height) max-w-full whitespace-normal wrap-anywhere"
            disabled={!ready}
            onClick={(event) => open(event.currentTarget)}
          >
            {t('panel.localFile.namedCopy.open')}
          </Button>
        ) : (
          <section
            key={preview.id}
            aria-label={t('panel.localFile.namedCopy.title')}
            className="grid min-w-0 gap-2 rounded-(--bk-radius) border border-border p-2"
          >
            <p className="font-medium">{t('panel.localFile.namedCopy.title')}</p>
            <p id={helpId} className="text-xs text-muted">
              {t('panel.localFile.namedCopy.help')}
            </p>
            <label htmlFor={inputId}>{t('panel.localFile.namedCopy.filename')}</label>
            <input
              ref={input}
              id={inputId}
              value={preview.name}
              maxLength={DRAFT_COPY_NAME_LIMIT}
              type="text"
              dir="auto"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!valid}
              aria-describedby={valid ? helpId : `${helpId} ${errorId}`}
              className="min-w-0 max-w-full rounded-(--bk-radius) border border-border bg-bg p-1 text-fg"
              onChange={(event) => update(event.currentTarget, preview)}
            />
            {!valid && (
              <p id={errorId} role="alert" className="text-error">
                {t('panel.localFile.namedCopy.invalid')}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                key={`${preview.id}:${preview.revision}`}
                ref={confirmButton}
                type="button"
                size="sm"
                disabled={!valid}
                onClick={(event) => confirm(event.currentTarget, preview)}
              >
                {t('panel.localFile.namedCopy.confirm')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  if (held.current === preview) retire()
                }}
              >
                {t('panel.localFile.namedCopy.cancel')}
              </Button>
            </div>
          </section>
        )}
        {notice && (
          <p
            role={notice === 'failed' ? 'alert' : 'status'}
            className={notice === 'failed' ? 'text-error' : 'text-muted'}
          >
            {t(`panel.localFile.namedCopy.${notice}`)}
          </p>
        )}
      </div>
    ),
  }
}
