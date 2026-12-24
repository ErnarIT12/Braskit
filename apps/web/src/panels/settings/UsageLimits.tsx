import {
  DRAFT_CODING_MAX_INSTRUCTION_UNITS,
  DRAFT_CODING_MAX_TEXT_UNITS,
  MAX_AGENT_MESSAGE_TEXT,
  MAX_REVIEW_BATCH_TEXT,
  MAX_REVIEW_USAGE_LEASE_MS,
  MAX_REVIEW_USAGE_RETAINED_SESSIONS,
  projectsTopic,
} from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { PanelHostApi } from '@braskit/workbench'
import { useWorkbench } from '@braskit/workbench/react'
import { useCallback, useContext, useId, useRef, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { registration } from '../../project-switch/authority.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { useDraftNavigationScope } from '../local-file/use-draft-navigation-scope.ts'

const labels = 'panel.settings.usageLimits' as const
const noop = () => {}
const limits = [
  ['reviewText', MAX_AGENT_MESSAGE_TEXT],
  ['batchText', MAX_REVIEW_BATCH_TEXT],
  ['codingInstruction', DRAFT_CODING_MAX_INSTRUCTION_UNITS],
  ['codingSelection', DRAFT_CODING_MAX_TEXT_UNITS],
] as const

/** Bundled input limits and explicit navigation to the existing measured usage controls. */
export function UsageLimits({
  host,
}: {
  host: Pick<PanelHostApi, 'windowLocation' | 'panelVisibility'>
}) {
  const { t, i18n } = useTranslation()
  const fmt = new Intl.NumberFormat(i18n.resolvedLanguage)
  const client = useSession(),
    connection = useConnection(),
    projectId = useWorkbenchProject()
  const route = useContext(ProjectSwitchContext),
    broker = useContext(ReviewHandoffContext)
  const { api, navigationReady } = useWorkbench()
  const scope = useDraftNavigationScope(host.windowLocation, host.panelVisibility, noop)
  const root = useRef<HTMLElement>(null),
    review = useRef<HTMLButtonElement>(null),
    coding = useRef<HTMLButtonElement>(null),
    busy = useRef(false)
  const id = useId()
  const store = projectId && route ? client.collection(projectsTopic) : null
  const rows = useSyncExternalStore(
    useCallback((fn: () => void) => store?.subscribe(fn) ?? (() => {}), [store]),
    useCallback(() => store?.getState() ?? null, [store]),
  )
  const row = projectId && rows ? registration(rows, projectId) : null,
    project = typeof row === 'object' && row !== null ? row : null
  const available =
    navigationReady === true &&
    scope.current() &&
    !!project &&
    project.id === projectId &&
    project.inspection.status === 'ok' &&
    connection.status === 'open' &&
    connection.session.scopes.includes('read') &&
    route?.available === true &&
    route.client === client &&
    route.value === projectId &&
    broker !== null &&
    scope.permits() &&
    scopePermit()
  function scopePermit() {
    try {
      return (
        !!project &&
        project.inspection.status === 'ok' &&
        projectId === project.id &&
        connection.status === 'open' &&
        connection.session.scopes.includes('read') &&
        client.connection.getState() === connection &&
        !!store &&
        store.getState() === rows &&
        !!rows &&
        registration(rows, projectId) === project &&
        broker?.matches(projectId, client) === true &&
        route?.client === client &&
        route.value === projectId &&
        route.permitsScope() &&
        client.connection.getState() === connection &&
        store.getState() === rows &&
        broker?.matches(projectId, client) === true
      )
    } catch {
      return false
    }
  }
  function open(control: HTMLButtonElement, mode: 'review' | 'coding') {
    if (busy.current) return
    busy.current = true
    try {
      const element = root.current,
        expected = mode === 'review' ? review : coding
      const exact = () =>
        scope.current() &&
        root.current === element &&
        expected.current === control &&
        !!element?.isConnected &&
        control.isConnected &&
        element.contains(control) &&
        element.ownerDocument === window.document &&
        control.ownerDocument === window.document &&
        !control.closest('[hidden]') &&
        !control.disabled &&
        scope.current()
      if (!available || !exact() || !scope.permits() || !scopePermit()) return
      const reveal = api.openPanel
      if (typeof reveal !== 'function' || !scope.permits() || !scopePermit() || !exact()) return
      Reflect.apply(reveal, api, [mode === 'review' ? 'agent' : 'local-file'])
    } catch {
      /* The current workbench is no longer available. */
    } finally {
      busy.current = false
    }
  }
  return (
    <section ref={root} aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <h2 id={id} className="text-base font-semibold">
        {t(`${labels}.title`)}
      </h2>
      <p className="text-sm text-muted">{t(`${labels}.introduction`)}</p>
      <dl className="grid min-w-0 gap-2">
        {limits.map(([label, value]) => (
          <div
            key={label}
            className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-(--bk-radius) border border-border p-2"
          >
            <dt className="text-sm">{t(`${labels}.${label}`)}</dt>
            <dd className="font-mono text-sm wrap-anywhere">
              {t(`${labels}.units`, { count: fmt.format(value) })}
            </dd>
          </div>
        ))}
      </dl>
      <h3 className="text-sm font-semibold">{t(`${labels}.measured`)}</h3>
      <p className="text-sm text-muted">
        {t(`${labels}.reviewHint`, {
          sessions: fmt.format(MAX_REVIEW_USAGE_RETAINED_SESSIONS),
          minutes: fmt.format(MAX_REVIEW_USAGE_LEASE_MS / 60_000),
        })}
      </p>
      <p className="text-sm text-muted">{t(`${labels}.codingHint`)}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          ref={review}
          key={`usage-review:${scope.id}`}
          type="button"
          variant="secondary"
          disabled={!available}
          onClick={(e) => open(e.currentTarget, 'review')}
        >
          {t(`${labels}.openChat`)}
        </Button>
        <Button
          ref={coding}
          key={`usage-coding:${scope.id}`}
          type="button"
          variant="secondary"
          disabled={!available}
          onClick={(e) => open(e.currentTarget, 'coding')}
        >
          {t(`${labels}.openLocal`)}
        </Button>
      </div>
      {!available && <p className="text-sm text-muted">{t(`${labels}.needsProject`)}</p>}
      <p className="text-sm text-muted">{t(`${labels}.accountHint`)}</p>
    </section>
  )
}
