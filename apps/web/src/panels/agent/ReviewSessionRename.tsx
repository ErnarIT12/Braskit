import { RpcCallError, type CollectionState, type CollectionStore } from '@braskit/client-core'
import {
  MAX_REVIEW_SESSION_TITLE_UNITS,
  RenameReviewSessionInput,
  RenameReviewSessionResult,
  ReviewSessionTitle,
  projectsTopic,
  renameReviewSession,
  reviewSessionRenamable,
  type AgentSession,
  type Project,
} from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { PanelHostApi } from '@braskit/workbench'
import { useCallback, useContext, useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'
import { registration } from '../../project-switch/authority.ts'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { useDraftNavigationScope } from '../local-file/use-draft-navigation-scope.ts'

type Editor = {
  row: AgentSession
  expectedTitle: string | null
  expectedTitleRevision: number
  text: string
}
type Result = 'saved' | 'committed' | 'conflict' | 'unavailable' | 'uncertain'
const labels = 'panel.agent.rename' as const
function selectedRow(rows: CollectionState<AgentSession>, id: string) {
  const row = rows.byId[id]
  return rows.status === 'ready' && rows.ids.includes(id) && row?.id === id ? row : null
}
export function ReviewSessionRename({
  row,
  project,
  sessions,
  host,
  selectionEpoch,
  blocked,
  permitsSelection,
  selectionCurrent,
}: {
  row: AgentSession
  project: Project
  sessions: CollectionStore<AgentSession>
  host: Pick<PanelHostApi, 'windowLocation' | 'panelVisibility'>
  selectionEpoch: object
  blocked: boolean
  permitsSelection(): boolean
  selectionCurrent(): boolean
}) {
  const { t } = useTranslation()
  const labelId = useId()
  const client = useSession(),
    connection = useConnection(),
    projectId = useWorkbenchProject()
  const projects = client.collection(projectsTopic),
    route = useContext(ProjectSwitchContext),
    broker = useContext(ReviewHandoffContext)
  const root = useRef<HTMLDivElement>(null),
    opener = useRef<HTMLButtonElement>(null),
    field = useRef<HTMLInputElement>(null),
    save = useRef<HTMLButtonElement>(null),
    cancel = useRef<HTMLButtonElement>(null)
  const [editor, setEditor] = useState<Editor | null>(null),
    held = useRef<Editor | null>(null)
  const [generation, setGeneration] = useState(0),
    live = useRef(0)
  const [message, setMessage] = useState<Result | null>(null)
  const [busy, setBusy] = useState(false),
    request = useRef<object | null>(null),
    gesture = useRef(false),
    mounted = useRef(false)
  const clear = useCallback(() => {
    held.current = null
    setEditor(null)
    setGeneration(++live.current)
  }, [])
  const retireScope = useCallback(() => {
    if (request.current) setMessage('uncertain')
    clear()
  }, [clear])
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      held.current = null
      live.current++
    }
  }, [])
  const scope = useDraftNavigationScope(host.windowLocation, host.panelVisibility, retireScope)
  const previousSelection = useRef(selectionEpoch)
  useLayoutEffect(() => {
    if (previousSelection.current !== selectionEpoch) {
      previousSelection.current = selectionEpoch
      retireScope()
    }
  }, [selectionEpoch, retireScope])
  useLayoutEffect(() => {
    if (blocked && held.current) clear()
  }, [blocked, clear])
  useLayoutEffect(() => {
    const id = row.id
    return sessions.subscribe((next, prev) => {
      if (selectedRow(next, id) !== selectedRow(prev, id)) {
        const editing = held.current !== null
        clear()
        if (editing && !request.current) setMessage('conflict')
      }
    })
  }, [sessions, row.id, clear])
  const eligible =
    projectId === project.id &&
    row.projectId === project.id &&
    project.inspection.status === 'ok' &&
    reviewSessionRenamable(row) &&
    connection.status === 'open' &&
    connection.session.scopes.includes('read') &&
    connection.session.scopes.includes('write') &&
    !!host.windowLocation &&
    !!host.panelVisibility &&
    route?.available === true &&
    route.client === client &&
    route.value === project.id &&
    broker !== null &&
    !blocked &&
    scope.current()
  function rendered() {
    return mounted.current && live.current === generation && scope.current() && selectionCurrent()
  }
  // The acknowledgement is not bound to the old row; the authoritative collection may deliver the committed delta first.
  function panelPermit() {
    try {
      return (
        mounted.current &&
        projectId === project.id &&
        project.inspection.status === 'ok' &&
        connection.status === 'open' &&
        connection.session.scopes.includes('read') &&
        connection.session.scopes.includes('write') &&
        route?.client === client &&
        route.value === project.id &&
        route.available &&
        broker !== null &&
        scope.permits() &&
        permitsSelection() &&
        client.connection.getState() === connection &&
        registration(projects.getState(), project.id) === project &&
        broker.matches(project.id, client) &&
        scope.current() &&
        selectionCurrent() &&
        mounted.current
      )
    } catch {
      return false
    }
  }
  function rowPermit() {
    try {
      return (
        eligible &&
        rendered() &&
        panelPermit() &&
        selectedRow(sessions.getState(), row.id) === row &&
        reviewSessionRenamable(row) &&
        rendered()
      )
    } catch {
      return false
    }
  }
  function owns(node: HTMLElement | null, ref: { readonly current: HTMLElement | null }) {
    const box = root.current
    return (
      !!node &&
      !!box &&
      ref.current === node &&
      node.isConnected &&
      box.isConnected &&
      node.ownerDocument === window.document &&
      box.ownerDocument === window.document &&
      box.contains(node) &&
      !node.closest('[hidden],[aria-hidden="true"]')
    )
  }
  function begin(source: HTMLButtonElement) {
    if (gesture.current || request.current || held.current) return
    gesture.current = true
    try {
      if (
        !owns(source, opener) ||
        source.disabled ||
        !rowPermit() ||
        !owns(source, opener) ||
        source.disabled ||
        !rendered() ||
        held.current ||
        request.current
      )
        return
      const next: Editor = {
        row,
        expectedTitle: row.title,
        expectedTitleRevision: row.titleRevision ?? 0,
        text: row.title ?? '',
      }
      held.current = next
      setEditor(next)
      setMessage(null)
    } catch {
      // A native accessor may retire this gesture. Never fall back to another source.
    } finally {
      gesture.current = false
    }
  }
  function same(edit: Editor) {
    return (
      rendered() &&
      held.current === edit &&
      edit.row === row &&
      row.title === edit.expectedTitle &&
      (row.titleRevision ?? 0) === edit.expectedTitleRevision &&
      !request.current
    )
  }
  function change(source: HTMLInputElement, edit: Editor) {
    if (gesture.current || !same(edit)) return
    gesture.current = true
    try {
      const text = source.value
      if (
        !owns(source, field) ||
        source.disabled ||
        !rowPermit() ||
        !owns(source, field) ||
        source.disabled ||
        source.value !== text ||
        !same(edit)
      )
        return
      const next = { ...edit, text }
      held.current = next
      setEditor(next)
    } catch {
      // A native accessor may retire this gesture. Never fall back to another source.
    } finally {
      gesture.current = false
    }
  }
  function close(source: HTMLButtonElement, edit: Editor) {
    if (gesture.current || !same(edit)) return
    gesture.current = true
    try {
      if (
        owns(source, cancel) &&
        !source.disabled &&
        rowPermit() &&
        owns(source, cancel) &&
        !source.disabled &&
        same(edit)
      ) {
        clear()
        setMessage(null)
      }
    } catch {
      // A native accessor may retire this gesture. Never fall back to another source.
    } finally {
      gesture.current = false
    }
  }
  function commit(source: HTMLButtonElement, edit: Editor) {
    if (gesture.current || !same(edit)) return
    gesture.current = true
    try {
      const input = field.current,
        text = input?.value
      const parsed = RenameReviewSessionInput.safeParse({
        projectId: project.id,
        sessionId: row.id,
        expectedTitle: edit.expectedTitle,
        expectedTitleRevision: edit.expectedTitleRevision,
        title: text,
      })
      const rpc = client.rpc,
        invoke = rpc.call
      if (
        !parsed.success ||
        text !== edit.text ||
        text === edit.expectedTitle ||
        typeof invoke !== 'function' ||
        !input ||
        !owns(source, save) ||
        source.disabled ||
        !owns(input, field) ||
        input.disabled ||
        !rowPermit() ||
        input.value !== text ||
        !same(edit) ||
        !rowPermit() ||
        !owns(source, save) ||
        source.disabled ||
        !owns(input, field) ||
        input.disabled ||
        input.value !== text ||
        !same(edit)
      )
        return
      const token = {}
      request.current = token
      // Consume the exact editor before any asynchronous reply. No optimistic local projection.
      clear()
      setBusy(true)
      setMessage(null)
      void finish(token, parsed.data, () =>
        Reflect.apply(invoke, rpc, [renameReviewSession, parsed.data]),
      )
    } catch {
      // A native accessor may retire this gesture. Never fall back to another source.
    } finally {
      gesture.current = false
    }
  }
  async function finish(token: object, input: RenameReviewSessionInput, invoke: () => unknown) {
    const pending = () => mounted.current && request.current === token
    try {
      const parsed = RenameReviewSessionResult.safeParse(await invoke())
      if (!pending()) return
      if (
        !panelPermit() ||
        !parsed.success ||
        parsed.data.projectId !== input.projectId ||
        parsed.data.sessionId !== input.sessionId ||
        parsed.data.title !== input.title ||
        parsed.data.position <= input.expectedTitleRevision
      ) {
        if (pending()) setMessage('uncertain')
        return
      }
      const actual = selectedRow(sessions.getState(), input.sessionId)
      if (!pending()) return
      if (!panelPermit() || !pending()) {
        if (pending()) setMessage('uncertain')
        return
      }
      setMessage(
        selectedRow(sessions.getState(), input.sessionId) === actual &&
          actual?.projectId === input.projectId &&
          actual.provider === 'openai-review' &&
          actual.title === input.title &&
          actual.titleRevision === parsed.data.position
          ? 'saved'
          : 'committed',
      )
    } catch (error) {
      if (!pending()) return
      if (!panelPermit()) {
        if (pending()) setMessage('uncertain')
        return
      }
      if (!pending()) return
      setMessage(
        error instanceof RpcCallError
          ? error.code === 'unknown_method'
            ? 'unavailable'
            : ['rejected', 'bad_request', 'forbidden'].includes(error.code)
              ? 'conflict'
              : 'uncertain'
          : 'uncertain',
      )
    } finally {
      if (request.current === token) {
        request.current = null
        if (mounted.current) setBusy(false)
      }
    }
  }
  const valid =
    editor !== null &&
    ReviewSessionTitle.safeParse(editor.text).success &&
    editor.text !== editor.expectedTitle
  const enabled = eligible && rowPermit()
  return (
    <div ref={root} className="flex min-w-0 flex-wrap items-center gap-2">
      {!editor ? (
        <Button
          ref={opener}
          key={`rename:${scope.id}:${generation}`}
          type="button"
          variant="secondary"
          disabled={!enabled || busy}
          onClick={(e) => begin(e.currentTarget)}
        >
          {t(`${labels}.open`)}
        </Button>
      ) : (
        <div
          key={`editor:${scope.id}:${generation}`}
          className="flex min-w-0 flex-wrap items-center gap-2"
        >
          <label htmlFor={labelId}>{t(`${labels}.name`)}</label>
          <input
            id={labelId}
            ref={field}
            className="min-w-0 flex-1 rounded-(--bk-radius) border border-border bg-surface p-1"
            value={editor.text}
            aria-invalid={editor.text.length > 0 && editor.text !== editor.expectedTitle && !valid}
            maxLength={MAX_REVIEW_SESSION_TITLE_UNITS}
            disabled={!enabled || busy}
            onChange={(e) => change(e.currentTarget, editor)}
          />
          <Button
            ref={save}
            type="button"
            disabled={!enabled || !valid || busy}
            onClick={(e) => commit(e.currentTarget, editor)}
          >
            {t(`${labels}.save`)}
          </Button>
          <Button
            ref={cancel}
            type="button"
            variant="secondary"
            onClick={(e) => close(e.currentTarget, editor)}
          >
            {t(`${labels}.cancel`)}
          </Button>
          <p className="basis-full text-xs text-muted">
            {t(`${labels}.hint`, { limit: MAX_REVIEW_SESSION_TITLE_UNITS })}
          </p>
        </div>
      )}
      {(message || busy) && (
        <p role="status" className="basis-full text-xs text-muted">
          {t(`${labels}.${message ?? 'saving'}`)}
        </p>
      )}
    </div>
  )
}
