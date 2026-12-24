import {
  getParallelDraftCodingProjectCapacity,
  projectsTopic,
  type Project,
} from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { PanelHostApi } from '@braskit/workbench'
import {
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { registration } from '../../project-switch/authority.ts'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'
import { writableCodingConnection } from '../local-file/draft-coding-common.ts'
import { useDraftNavigationScope } from '../local-file/use-draft-navigation-scope.ts'
import type { RunsViewMode } from './RunsStatusView.tsx'
import { SharedPairRow } from './SharedPairRow.tsx'
import { readGate, visible } from './runs-read-gate.ts'
import type { Entry, Workspace } from './shared-pair-model.ts'

const labels = 'panel.runs.sharedPairs' as const
const wrap = 'h-auto min-h-(--bk-row-height) max-w-full whitespace-normal wrap-anywhere'
type View = 'closed' | 'checking' | 'unavailable' | 'one' | 'open'

/** Shared has no project handoff: only its live main-shell route and explicit registration selections grant access. */
export function SharedPairComposer({
  api,
  permitsMode,
  overviewActive,
}: {
  api: PanelHostApi
  permitsMode(mode: RunsViewMode): boolean
  overviewActive(): boolean
}) {
  const { t } = useTranslation()
  const client = useSession(),
    link = useConnection(),
    projectId = useWorkbenchProject()
  const route = useContext(ProjectSwitchContext)
  const store = client.collection(projectsTopic),
    rows = useStore(store)
  const root = useRef<HTMLElement>(null),
    open = useRef<HTMLButtonElement>(null),
    close = useRef<HTMLButtonElement>(null),
    picker = useRef<HTMLSelectElement>(null),
    add = useRef<HTMLButtonElement>(null)
  const [view, setView] = useState<View>('closed')
  const [selection, setSelection] = useState('')
  const [entries, setEntries] = useState<readonly Entry[]>([])
  const currentEntries = useRef(entries),
    selectionRef = useRef(''),
    token = useRef<object | null>(null)
  const gate = readGate(client)
  const busy = useSyncExternalStore(gate.subscribe, gate.busy, gate.busy)
  const reset = useCallback(() => {
    token.current = null
    const previous = currentEntries.current
    currentEntries.current = []
    selectionRef.current = ''
    for (const entry of previous) entry.revoke?.()
    setEntries(currentEntries.current)
    setSelection('')
    setView('closed')
  }, [])
  const scope = useDraftNavigationScope(api.windowLocation, api.panelVisibility, reset)
  useLayoutEffect(() => {
    // A shared route's registration revision is a whole-snapshot grant. Never inherit it after ABA.
    const off = store.subscribe(reset)
    return () => {
      off()
      token.current = null
      const previous = currentEntries.current
      currentEntries.current = []
      for (const entry of previous) entry.revoke?.()
    }
  }, [store, reset])
  // Only synchronous local ownership checks here, after native/host probes.
  function currentScope() {
    return (
      overviewActive() &&
      projectId === null &&
      !!route &&
      route.client === client &&
      route.value === '' &&
      route.available &&
      writableCodingConnection(link) &&
      client.connection.getState() === link &&
      store.getState() === rows &&
      route.permitsScope() &&
      scope.current() &&
      overviewActive()
    )
  }
  function permitted() {
    try {
      return (
        projectId === null &&
        !!route &&
        route.client === client &&
        route.value === '' &&
        route.available &&
        writableCodingConnection(link) &&
        client.connection.getState() === link &&
        rows.status === 'ready' &&
        store.getState() === rows &&
        scope.permits() &&
        route.permitsScope() &&
        permitsMode('overview') &&
        currentScope()
      )
    } catch {
      return false
    }
  }
  function contains(source: HTMLElement) {
    const box = root.current
    return (
      !!box &&
      box.isConnected &&
      box.ownerDocument === window.document &&
      source.isConnected &&
      source.ownerDocument === window.document &&
      box.contains(source)
    )
  }
  function exact(source: HTMLElement, expected: HTMLElement | null) {
    return (
      source === expected && contains(source) && visible(source) && permitted() && contains(source)
    )
  }
  async function check(source: HTMLButtonElement) {
    if (token.current || busy || !exact(source, open.current)) return
    const grant = {}
    token.current = grant
    const exactGrant = () =>
      token.current === grant && exact(source, open.current) && token.current === grant
    if (!gate.claim(grant)) {
      if (token.current === grant) token.current = null
      return
    }
    setView('checking')
    try {
      const rpc = client.rpc,
        call = rpc.call
      if (!exactGrant()) {
        if (token.current === grant) reset()
        return
      }
      const value = await Reflect.apply(call, rpc, [getParallelDraftCodingProjectCapacity, {}])
      const result = getParallelDraftCodingProjectCapacity.result.safeParse(value)
      if (!exactGrant()) {
        if (token.current === grant) reset()
        return
      }
      if (result.success && result.data.kind === 'configured' && result.data.maxGroups === 2) {
        setView('open')
        return
      }
      setView(result.success && result.data.kind === 'configured' ? 'one' : 'unavailable')
      token.current = null
    } catch {
      if (exactGrant()) {
        token.current = null
        setView('unavailable')
      }
    } finally {
      gate.release(grant)
    }
  }
  const grant = token.current
  const workspace: Workspace | null =
    view === 'open' && grant && writableCodingConnection(link)
      ? {
          client,
          connection: link,
          current: () => token.current === grant && currentScope() && token.current === grant,
          local: () => token.current === grant && overviewActive() && scope.current(),
          permits: () => token.current === grant && permitted() && token.current === grant,
          contains,
        }
      : null
  const projects: Project[] = []
  if (workspace)
    for (const id of new Set(rows.ids)) {
      const p = registration(rows, id)
      if (typeof p === 'object' && p && p.inspection.status === 'ok') projects.push(p)
    }
  function choose(source: HTMLSelectElement) {
    if (!workspace || !exact(source, picker.current)) return
    const value = source.value
    if (value && !projects.some((p) => p.id === value)) return
    if (!workspace.permits() || !contains(source) || source !== picker.current) return
    selectionRef.current = value
    setSelection(value)
  }
  function addRow(source: HTMLButtonElement) {
    const select = picker.current
    if (!workspace || !select || !exact(source, add.current) || !contains(select)) return
    const value = select.value
    const project = projects.find((p) => p.id === value)
    const list = currentEntries.current
    if (
      !project ||
      selection !== value ||
      selectionRef.current !== value ||
      list.length >= 2 ||
      list.some((e) => e.project.id === value) ||
      registration(store.getState(), value) !== project ||
      !workspace.permits() ||
      select !== picker.current ||
      !contains(select) ||
      source !== add.current ||
      !contains(source) ||
      list !== currentEntries.current ||
      selectionRef.current !== value
    )
      return
    const number = list.some((e) => e.number === 1) ? 2 : 1
    const next = [...list, { project, number, revoke: null }]
    currentEntries.current = next
    setEntries(next)
    selectionRef.current = ''
    setSelection('')
  }
  function remove(entry: Entry) {
    const next = currentEntries.current.filter((e) => e !== entry)
    if (next.length === currentEntries.current.length) return
    currentEntries.current = next
    entry.revoke?.()
    setEntries(next)
  }
  return (
    <section
      ref={root}
      aria-label={t(`${labels}.title`)}
      className="grid min-w-0 gap-3 rounded-(--bk-radius) border border-border p-3"
    >
      <h3 className="font-semibold">{t(`${labels}.title`)}</h3>
      <p className="text-sm text-muted">{t(`${labels}.disclosure`)}</p>
      <p role="status" aria-label={t(`${labels}.capacity`)} className="text-sm">
        {t(`${labels}.view.${view}`)}
      </p>
      {view !== 'open' && (
        <Button
          ref={open}
          key={scope.id}
          type="button"
          size="sm"
          variant="secondary"
          className={wrap}
          disabled={!permitted() || busy || view === 'checking'}
          onClick={(e) => void check(e.currentTarget)}
        >
          {t(`${labels}.open`)}
        </Button>
      )}
      {workspace && (
        <>
          <label className="grid min-w-0 gap-1">
            {t(`${labels}.project`)}
            <select
              ref={picker}
              value={selection}
              disabled={entries.length >= 2}
              onChange={(e) => choose(e.currentTarget)}
              className="min-w-0 rounded-(--bk-radius) border border-border bg-surface p-1"
            >
              <option value="">{t(`${labels}.placeholder`)}</option>
              {projects.map((p, i) => (
                <option
                  key={p.id}
                  value={p.id}
                  disabled={entries.some((e) => e.project.id === p.id)}
                >
                  {i + 1}. {p.name}
                </option>
              ))}
            </select>
          </label>
          <Button
            ref={add}
            type="button"
            size="sm"
            variant="secondary"
            className={wrap}
            disabled={!selection || entries.length >= 2}
            onClick={(e) => addRow(e.currentTarget)}
          >
            {t(`${labels}.add`)}
          </Button>
          {!projects.length && <p className="text-muted">{t(`${labels}.empty`)}</p>}
          {entries.map((entry) => (
            <SharedPairRow
              key={entry.project.id}
              entry={entry}
              workspace={workspace}
              permitsEntry={() =>
                currentEntries.current.includes(entry) &&
                registration(store.getState(), entry.project.id) === entry.project
              }
              remove={() => remove(entry)}
            />
          ))}
          <Button
            ref={close}
            type="button"
            size="sm"
            variant="secondary"
            className={wrap}
            onClick={(e) => {
              if (exact(e.currentTarget, close.current) && workspace.permits()) reset()
            }}
          >
            {t(`${labels}.close`)}
          </Button>
        </>
      )}
    </section>
  )
}
