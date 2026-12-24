import type {
  GitHubBridge,
  GitHubFilter,
  GitHubList,
  GitHubPage,
  GitHubReadResult,
} from '@braskit/contracts'
import { Button } from '@braskit/ui'
import { definePanel, type PanelHostApi, type PanelWindowLocation } from '@braskit/workbench'
import { GitPullRequestIcon } from 'lucide-react'
import {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { useBridge, useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'
import { Shortlist } from './GitHubShortlist.tsx'
import {
  createGitHubShortlist,
  isShortlisted,
  SHORTLIST_LIMIT,
  type Query,
  type View,
} from './shortlist.ts'
type Attempt = { owner: object; requestId: string }
function GitHubPanel({ api }: { api: PanelHostApi }) {
  const { t } = useTranslation()
  const desktop = useBridge()
  const bridge = desktop?.github
  const connection = useConnection()
  const client = useSession()
  const project = useWorkbenchProject()
  const route = useContext(ProjectSwitchContext)
  const scope = useMemo(
    () => ({}),
    [desktop, bridge, client, connection, project, api.windowLocation, api.panelVisibility],
  )
  const watchConnection = useCallback(
    (invalidate: () => void) =>
      client.connection.subscribe((state) => {
        if (state !== connection) invalidate()
      }),
    [client, connection],
  )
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
          visibility={api.panelVisibility}
          permitsPlanning={() =>
            route !== null &&
            route.client === client &&
            route.value === (project ?? '') &&
            route.permitsScope()
          }
          isCurrent={() => client.connection.getState() === connection}
          watchConnection={watchConnection}
        />
      )}
    </section>
  )
}
function GitHubBrowser(props: {
  bridge: GitHubBridge
  scope: object
  location: PanelWindowLocation
  visibility: PanelHostApi['panelVisibility']
  permitsPlanning(): boolean
  isCurrent(): boolean
  watchConnection(invalidate: () => void): () => void
}) {
  const { t, i18n } = useTranslation()
  const { bridge, scope, location, isCurrent, watchConnection } = props
  const [repository, setRepository] = useState('')
  const [list, setList] = useState<GitHubList>('issues')
  const [filter, setFilter] = useState<GitHubFilter>('open')
  const [view, setView] = useState<View | null>(null)
  // Old event handlers can run while React is batching a new query or dock/connection change.
  // Each invalidation synchronously retires their authority, even if other state stays the same.
  const leaseGeneration = useRef(0)
  const [lease, setLease] = useState(() => ({ owner: scope, generation: 0 }))
  const liveLease = useRef<typeof lease | null>(null)
  const renewLease = useCallback(() => {
    const next = { owner: scope, generation: ++leaseGeneration.current }
    liveLease.current = next
    setLease(next)
  }, [scope])
  const shortlist = useMemo(() => createGitHubShortlist(scope), [scope])
  const selected = useSyncExternalStore(shortlist.subscribe, shortlist.snapshot)
  const [poppedOut, setPoppedOut] = useState(() => location.isPoppedOut())
  const [panelVisible, setPanelVisible] = useState(() => props.visibility?.isVisible() === true)
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState === 'visible')
  const active = useRef<Attempt | null>(null)
  const approvalRequested = useRef(false)
  const browser = useRef<HTMLFormElement>(null)
  const repositoryInput = useRef<HTMLInputElement>(null)
  const current = view?.owner === scope ? view : null
  const loading = current !== null && current.result === null
  const forget = useCallback(
    (clearPermission = false) => {
      if (!shortlist.isActive()) return
      renewLease()
      const attempt = active.current
      active.current = null
      shortlist.invalidate(clearPermission)
      if (clearPermission && approvalRequested.current) {
        approvalRequested.current = false
        void bridge.clear().catch(() => {})
      } else if (attempt) {
        void bridge.cancel(attempt.requestId).catch(() => {})
      }
      setView(null)
    },
    [bridge, shortlist, renewLease],
  )
  useLayoutEffect(() => {
    shortlist.activate()
    renewLease()
    setView(null)
    return () => {
      liveLease.current = null
      shortlist.deactivate()
      if (active.current?.owner === scope) active.current = null
      if (approvalRequested.current) {
        approvalRequested.current = false
        void bridge.clear().catch(() => {})
      }
    }
  }, [bridge, scope, shortlist, renewLease])
  useLayoutEffect(() => watchConnection(() => forget(true)), [forget, watchConnection])
  useLayoutEffect(() => {
    let live = true
    function update(outside: boolean) {
      if (!live) return
      if (outside) forget(true)
      setPoppedOut(outside)
    }
    const dispose = location.onChange(update)
    update(location.isPoppedOut())
    return () => {
      live = false
      dispose()
    }
  }, [forget, location])
  // Tab visibility changes retire movement gestures, but never extend/clear the shortlist's existing lifetime.
  useLayoutEffect(() => {
    let live = true
    const update = (visible: boolean) => {
      if (!live) return
      renewLease()
      setPanelVisible(visible)
    }
    const pageUpdate = (event: Event) => {
      if (!live) return
      renewLease()
      setPageVisible(event.type !== 'pagehide' && document.visibilityState === 'visible')
    }
    const dispose = props.visibility?.onChange(update)
    setPanelVisible(props.visibility?.isVisible() === true)
    document.addEventListener('visibilitychange', pageUpdate)
    window.addEventListener('pagehide', pageUpdate)
    window.addEventListener('pageshow', pageUpdate)
    return () => {
      live = false
      dispose?.()
      document.removeEventListener('visibilitychange', pageUpdate)
      window.removeEventListener('pagehide', pageUpdate)
      window.removeEventListener('pageshow', pageUpdate)
    }
  }, [props.visibility, renewLease])
  function isLiveRender() {
    const live = () => liveLease.current === lease && lease.owner === scope && shortlist.isActive()
    return live() && isCurrent() && live()
  }
  function canEditQuery(source: HTMLElement) {
    const form = browser.current
    return (
      isLiveRender() &&
      location.isPoppedOut() === false &&
      source.isConnected &&
      form?.isConnected === true &&
      form.contains(source)
    )
  }
  function canUseMainControl(source: HTMLElement) {
    const form = browser.current
    return (
      isLiveRender() &&
      location.isPoppedOut() === false &&
      source.isConnected &&
      source.ownerDocument === window.document &&
      form?.isConnected === true &&
      form.ownerDocument === window.document
    )
  }
  function canPlanControl(source: HTMLElement, permitsMode: () => boolean) {
    return (
      panelVisible &&
      pageVisible &&
      props.visibility?.isVisible() === true &&
      document.visibilityState === 'visible' &&
      canUseMainControl(source) &&
      props.permitsPlanning() &&
      isLiveRender() &&
      permitsMode() &&
      !source.matches(':disabled') &&
      source.isConnected &&
      source.ownerDocument === window.document
    )
  }

  async function load(page: GitHubPage) {
    if (!browser.current || active.current || !isLiveRender()) return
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
    if (
      !owner.isConnected ||
      location.isPoppedOut() ||
      owner.ownerDocument.defaultView !== window
    ) {
      forget(true)
      setView({ owner: scope, query, result: { kind: 'needsMain' } })
      return
    }
    const requestId = crypto.randomUUID()
    const attempt = { owner: scope, requestId }
    renewLease()
    if (!shortlist.begin(attempt, query)) return
    active.current = attempt
    approvalRequested.current = true
    setView({ owner: scope, query, result: null })
    function report(result: GitHubReadResult) {
      if (active.current !== attempt || browser.current !== owner || !isCurrent()) return
      if (location.isPoppedOut() || owner.ownerDocument.defaultView !== window) {
        forget(true)
        setView({ owner: scope, query, result: { kind: 'needsMain' } })
      } else {
        const next = { owner: scope, query, result }
        renewLease()
        if (shortlist.complete(attempt, next)) setView(next)
      }
    }
    try {
      report(await bridge.readPage({ requestId, ...query }))
    } catch {
      report({ kind: 'unavailable' })
    } finally {
      if (active.current === attempt) {
        active.current = null
        shortlist.abandon(attempt)
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (canEditQuery(event.currentTarget)) void load(current?.query.page ?? 1)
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
              if (!canEditQuery(event.currentTarget)) return
              const value = event.currentTarget.value
              forget(true)
              setRepository(value)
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
                if (!canEditQuery(event.currentTarget)) return
                const value = event.currentTarget.value
                forget()
                setList(value === 'pulls' ? 'pulls' : 'issues')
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
                if (!canEditQuery(event.currentTarget)) return
                const value = event.currentTarget.value
                forget()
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
            onClick={(event) => {
              if (!canEditQuery(event.currentTarget)) return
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
      {current && result?.kind === 'ready' && result.items.length > 0 && (
        <ul aria-label={t(`panel.github.${list}`)} className="divide-y divide-border">
          {result.items.map((item) => {
            const pinned = isShortlisted(selected, current.query, item)
            const kind = t(`panel.github.shortlist.kind.${current.query.list}`)
            return (
              <li key={item.number} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2">
                <span className="font-mono text-muted">#{item.number}</span>
                <span className="min-w-0 flex-1" dir="auto">
                  {item.title}
                </span>
                <span className="text-muted">{t(`panel.github.state.${item.state}`)}</span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={pinned || selected.length >= SHORTLIST_LIMIT}
                  aria-label={t(
                    pinned ? 'panel.github.shortlist.addedItem' : 'panel.github.shortlist.addItem',
                    { kind, number: item.number },
                  )}
                  onClick={(event) => {
                    if (canUseMainControl(event.currentTarget)) shortlist.add(current, item)
                  }}
                >
                  {t(pinned ? 'panel.github.shortlist.added' : 'panel.github.shortlist.add')}
                </Button>
              </li>
            )
          })}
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
            onClick={(event) => {
              if (!loading && previous && canUseMainControl(event.currentTarget))
                void load(previous)
            }}
          >
            {t('panel.github.previous')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            aria-disabled={!canNext}
            className="aria-disabled:opacity-50"
            onClick={(event) => {
              if (canNext && next && canUseMainControl(event.currentTarget)) void load(next)
            }}
          >
            {t('panel.github.next')}
          </Button>
        </div>
      )}
      <Shortlist
        entries={selected}
        gestureKey={lease.generation}
        canPlan={panelVisible && pageVisible && props.permitsPlanning()}
        reviewSource={{
          location,
          idle: !loading && !active.current,
          permits: (origin, item, source, permitsMode) =>
            !active.current &&
            canPlanControl(source, permitsMode) &&
            !active.current &&
            shortlist.snapshot() === origin &&
            origin.includes(item),
        }}
        move={(origin, item, stage, source, permitsMode) =>
          canPlanControl(source, permitsMode) && shortlist.move(origin, item, stage)
        }
        remove={(item, source, permit) =>
          (permit
            ? canPlanControl(source, permit) && shortlist.snapshot() === selected
            : canUseMainControl(source)) && shortlist.remove(item)
        }
        clear={(source, permit) =>
          (permit ? canPlanControl(source, permit) : canUseMainControl(source)) &&
          shortlist.clear(selected)
        }
      />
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
