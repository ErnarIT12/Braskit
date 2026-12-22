import type {
  GitHubBridge,
  GitHubFilter,
  GitHubList,
  GitHubPage,
  GitHubReadRequest,
  GitHubReadResult,
} from '@braskit/contracts'
import { Button } from '@braskit/ui'
import { definePanel, type PanelHostApi, type PanelWindowLocation } from '@braskit/workbench'
import { GitPullRequestIcon } from 'lucide-react'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { useBridge, useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'

type Query = Omit<GitHubReadRequest, 'requestId'>
type View = { owner: object; query: Query; result: GitHubReadResult | null }
type Attempt = { owner: object; requestId: string }

function GitHubPanel({ api }: { api: PanelHostApi }) {
  const { t } = useTranslation()
  const bridge = useBridge()?.github
  const connection = useConnection()
  const client = useSession()
  const project = useWorkbenchProject()
  const scope = useMemo(() => ({}), [bridge, client, connection, project])
  const reason = !bridge
    ? 'desktopOnly'
    : connection.status !== 'open'
      ? 'offline'
      : !connection.session.scopes.includes('read')
        ? 'denied'
        : null
  return (
    <section
      aria-label={t('panel.github.title')}
      className="h-full overflow-auto p-3 text-sm wrap-anywhere"
      data-testid="panel-github"
    >
      {reason || !bridge || connection.status !== 'open' ? (
        <p role="status">{t(`panel.github.${reason ?? 'offline'}`)}</p>
      ) : !api.windowLocation ? (
        <p role="status">{t('panel.github.error.needsMain')}</p>
      ) : (
        <GitHubBrowser
          key={`${project ?? 'shared'}:${connection.session.id}`}
          bridge={bridge}
          scope={scope}
          location={api.windowLocation}
          isCurrent={() => client.connection.getState() === connection}
        />
      )}
    </section>
  )
}

function GitHubBrowser(props: {
  bridge: GitHubBridge
  scope: object
  location: PanelWindowLocation
  isCurrent(): boolean
}) {
  const { t, i18n } = useTranslation()
  const { bridge, scope, location, isCurrent } = props
  const [repository, setRepository] = useState('')
  const [list, setList] = useState<GitHubList>('issues')
  const [filter, setFilter] = useState<GitHubFilter>('open')
  const [view, setView] = useState<View | null>(null)
  const [poppedOut, setPoppedOut] = useState(() => location.isPoppedOut())
  const active = useRef<Attempt | null>(null)
  const approvalRequested = useRef(false)
  const browser = useRef<HTMLFormElement>(null)
  const repositoryInput = useRef<HTMLInputElement>(null)
  const current = view?.owner === scope ? view : null
  const loading = current !== null && current.result === null

  const forget = useCallback(
    (clearPermission = false) => {
      const attempt = active.current
      active.current = null
      if (clearPermission && approvalRequested.current) {
        approvalRequested.current = false
        void bridge.clear().catch(() => {})
      } else if (attempt) {
        void bridge.cancel(attempt.requestId).catch(() => {})
      }
      setView(null)
    },
    [bridge],
  )

  useLayoutEffect(() => {
    function update(outside: boolean) {
      if (outside) forget(true)
      setPoppedOut(outside)
    }
    const dispose = location.onChange(update)
    update(location.isPoppedOut())
    return dispose
  }, [forget, location])

  useLayoutEffect(
    () => () => {
      if (active.current?.owner === scope) active.current = null
      if (approvalRequested.current) {
        approvalRequested.current = false
        void bridge.clear().catch(() => {})
      }
    },
    [bridge, scope],
  )

  async function load(page: GitHubPage) {
    if (!browser.current || active.current || !isCurrent()) return
    const owner = browser.current
    const name = repository.trim()
    if (!name) return
    const query: Query = {
      repository: name,
      list,
      filter,
      page,
      language: i18n.resolvedLanguage === 'ru' ? 'ru' : 'en',
    }
    // Dockview can render this component in a child document using the opener's React tree.
    if (location.isPoppedOut() || owner.ownerDocument.defaultView !== window) {
      forget(true)
      setView({ owner: scope, query, result: { kind: 'needsMain' } })
      return
    }
    const requestId = crypto.randomUUID()
    const attempt = { owner: scope, requestId }
    active.current = attempt
    approvalRequested.current = true
    setView({ owner: scope, query, result: null })
    function report(result: GitHubReadResult) {
      if (active.current !== attempt || browser.current !== owner || !isCurrent()) return
      if (location.isPoppedOut() || owner.ownerDocument.defaultView !== window) {
        forget(true)
        setView({ owner: scope, query, result: { kind: 'needsMain' } })
      } else {
        setView({ owner: scope, query, result })
      }
    }
    try {
      report(await bridge.readPage({ requestId, ...query }))
    } catch {
      report({ kind: 'unavailable' })
    } finally {
      if (active.current === attempt) active.current = null
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    void load(current?.query.page ?? 1)
  }

  const result = current?.result
  const page = current?.query.page ?? 1
  const previous = page === 3 ? 2 : page === 2 ? 1 : null
  const next = page === 1 ? 2 : page === 2 ? 3 : null
  const canNext = result?.kind === 'ready' && result.hasNext && next !== null

  if (poppedOut) return <p role="status">{t('panel.github.error.needsMain')}</p>

  return (
    <div className="space-y-3">
      <p className="text-muted">{t('panel.github.hint')}</p>
      <form ref={browser} onSubmit={submit} className="space-y-2">
        <label className="grid gap-1">
          <span>{t('panel.github.repository')}</span>
          <input
            ref={repositoryInput}
            className="w-full min-w-0 rounded-(--bk-radius) border border-border bg-surface p-2"
            type="text"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={140}
            placeholder="owner/repo"
            value={repository}
            onChange={(event) => {
              forget(true)
              setRepository(event.target.value)
            }}
          />
        </label>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid min-w-0 gap-1">
            <span>{t('panel.github.list')}</span>
            <select
              className="w-full rounded-(--bk-radius) border border-border bg-surface p-1"
              value={list}
              onChange={(event) => {
                forget()
                setList(event.target.value === 'pulls' ? 'pulls' : 'issues')
              }}
            >
              <option value="issues">{t('panel.github.issues')}</option>
              <option value="pulls">{t('panel.github.pulls')}</option>
            </select>
          </label>
          <label className="grid min-w-0 gap-1">
            <span>{t('panel.github.filter')}</span>
            <select
              className="w-full rounded-(--bk-radius) border border-border bg-surface p-1"
              value={filter}
              onChange={(event) => {
                forget()
                const value = event.target.value
                setFilter(value === 'closed' || value === 'all' ? value : 'open')
              }}
            >
              <option value="open">{t('panel.github.state.open')}</option>
              <option value="closed">{t('panel.github.state.closed')}</option>
              <option value="all">{t('panel.github.all')}</option>
            </select>
          </label>
          <Button
            type="submit"
            variant="secondary"
            disabled={!repository.trim()}
            aria-disabled={loading}
            className="aria-disabled:opacity-50"
          >
            {t(result?.kind === 'ready' ? 'panel.github.refresh' : 'panel.github.load')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={!repository && !current}
            onClick={() => {
              forget(true)
              setRepository('')
              setList('issues')
              setFilter('open')
              repositoryInput.current?.focus()
            }}
          >
            {t('panel.github.clear')}
          </Button>
        </div>
      </form>
      <p role="status" className="text-muted">
        {loading
          ? t('panel.github.loading')
          : !result
            ? t('panel.github.start')
            : result.kind !== 'ready'
              ? t(`panel.github.error.${result.kind}`)
              : result.items.length === 0
                ? t(`panel.github.empty.${list}`)
                : t('panel.github.page', { page })}
      </p>
      {result?.kind === 'ready' && result.items.length > 0 && (
        <ul aria-label={t(`panel.github.${list}`)} className="divide-y divide-border">
          {result.items.map((item) => (
            <li key={item.number} className="flex flex-wrap gap-x-2 py-2">
              <span className="font-mono text-muted">#{item.number}</span>
              <span className="min-w-0 flex-1" dir="auto">
                {item.title}
              </span>
              <span className="text-muted">{t(`panel.github.state.${item.state}`)}</span>
            </li>
          ))}
        </ul>
      )}
      {result?.kind === 'ready' && result.capped && (
        <p className="text-muted">{t('panel.github.cap')}</p>
      )}
      {current && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="ghost"
            aria-disabled={loading || previous === null}
            className="aria-disabled:opacity-50"
            onClick={() => {
              if (!loading && previous) void load(previous)
            }}
          >
            {t('panel.github.previous')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            aria-disabled={!canNext}
            className="aria-disabled:opacity-50"
            onClick={() => {
              if (canNext && next) void load(next)
            }}
          >
            {t('panel.github.next')}
          </Button>
        </div>
      )}
    </div>
  )
}

export const githubPanel = definePanel({
  type: 'github',
  title: (t) => t('panel.github.title'),
  icon: GitPullRequestIcon,
  component: GitHubPanel,
  params: z.object({}),
})
