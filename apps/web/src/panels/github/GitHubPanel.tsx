import type {
  GitHubBridge,
  GitHubItem,
  GitHubFilter,
  GitHubList,
  GitHubPage,
  GitHubReadResult,
} from '@braskit/contracts'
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
import { createGitHubShortlist, type Query, type View } from './shortlist.ts'
import { useGitHubChecks } from './use-github-checks.ts'
import { GitHubResultRows } from './GitHubResultRows.tsx'
import { GitHubChecksView } from './GitHubChecksView.tsx'
import { GitHubQueryForm } from './GitHubQueryForm.tsx'
import { GitHubPageNavigation, GitHubPageStatus } from './GitHubPageFeedback.tsx'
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
  const pageRef = useRef<View | null>(null),
    resultsRef = useRef<HTMLUListElement | null>(null)
  const checks = useGitHubChecks(bridge, scope)
  const retireChecks = checks.retire
  const windowActive = useRef(true)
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
  const retirePage = useCallback(
    (cancel: boolean) => {
      retireChecks(true)
      const old = pageRef.current
      pageRef.current = null
      if (
        cancel &&
        old?.pageRequestId &&
        old.result?.kind === 'ready' &&
        old.result.items.some((item) => item.checksAvailable)
      )
        void bridge.cancel(old.pageRequestId).catch(() => {})
    },
    [bridge, retireChecks],
  )
  const forget = useCallback(
    (clearPermission = false) => {
      if (!shortlist.isActive()) return
      renewLease()
      retirePage(!clearPermission)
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
    [bridge, shortlist, renewLease, retirePage],
  )
  useLayoutEffect(() => {
    shortlist.activate()
    renewLease()
    setView(null)
    return () => {
      liveLease.current = null
      pageRef.current = null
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
      retireChecks()
      setPanelVisible(visible)
    }
    const pageUpdate = (event: Event) => {
      if (!live) return
      renewLease()
      retireChecks()
      setPageVisible(event.type !== 'pagehide' && document.visibilityState === 'visible')
    }
    const blur = () => {
      if (!live) return
      windowActive.current = false
      renewLease()
      retireChecks()
    }
    const focus = () => {
      if (!live) return
      windowActive.current = true
      renewLease()
      retireChecks()
    }
    const dispose = props.visibility?.onChange(update)
    setPanelVisible(props.visibility?.isVisible() === true)
    document.addEventListener('visibilitychange', pageUpdate)
    window.addEventListener('pagehide', pageUpdate)
    window.addEventListener('pageshow', pageUpdate)
    window.addEventListener('blur', blur)
    window.addEventListener('focus', focus)
    return () => {
      live = false
      dispose?.()
      document.removeEventListener('visibilitychange', pageUpdate)
      window.removeEventListener('pagehide', pageUpdate)
      window.removeEventListener('pageshow', pageUpdate)
      window.removeEventListener('blur', blur)
      window.removeEventListener('focus', focus)
    }
  }, [props.visibility, renewLease, retireChecks])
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
    if (!browser.current || active.current || checks.busyNow() || !isLiveRender()) return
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
    retirePage(true)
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
        const next = { owner: scope, query, result, pageRequestId: attempt.requestId }
        renewLease()
        if (shortlist.complete(attempt, next)) {
          pageRef.current = next
          setView(next)
        }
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

  function checkHead(page: View, item: GitHubItem, source: HTMLButtonElement) {
    const listRoot = resultsRef.current,
      row = source.closest('[data-pr-number]')
    const exact = () =>
      listRoot !== null &&
      row !== null &&
      resultsRef.current === listRoot &&
      pageRef.current === page &&
      page.owner === scope &&
      page.result?.kind === 'ready' &&
      page.result.items.includes(item) &&
      page.query.list === 'pulls' &&
      item.state === 'open' &&
      item.checksAvailable === true &&
      typeof page.pageRequestId === 'string' &&
      liveLease.current === lease &&
      lease.owner === scope &&
      shortlist.isActive() &&
      listRoot.isConnected &&
      source.isConnected &&
      !source.closest('[hidden]') &&
      source.ownerDocument === window.document &&
      listRoot.ownerDocument === window.document &&
      listRoot.contains(row) &&
      row.contains(source) &&
      source.closest('[data-pr-number]') === row &&
      row.getAttribute('data-pr-number') === String(item.number) &&
      !active.current
    const permitted = () => {
      try {
        return (
          exact() &&
          windowActive.current &&
          panelVisible &&
          pageVisible &&
          document.visibilityState === 'visible' &&
          props.visibility?.isVisible() === true &&
          location.isPoppedOut() === false &&
          isCurrent() &&
          props.permitsPlanning() &&
          exact()
        )
      } catch {
        return false
      }
    }
    void checks.start(page, item, source, permitted, () => {
      if (pageRef.current !== page) return
      forget(true)
      setView({ owner: scope, query: page.query, result: { kind: 'notPublic' } })
    })
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (canEditQuery(event.currentTarget)) void load(current?.query.page ?? 1)
  }

  const result = current?.result
  const page = current?.query.page ?? 1
  const canNext = result?.kind === 'ready' && result.hasNext && page < 3

  if (poppedOut) return <p role="status">{t('panel.github.error.needsMain')}</p>

  return (
    <div className="space-y-3">
      <p className="text-muted">{t('panel.github.hint')}</p>
      <GitHubQueryForm
        formRef={browser}
        repositoryInput={repositoryInput}
        repository={repository}
        list={list}
        filter={filter}
        busy={loading || checks.busy}
        hasPage={current !== null}
        ready={result?.kind === 'ready'}
        submit={submit}
        canEditQuery={canEditQuery}
        forget={forget}
        setRepository={setRepository}
        setList={setList}
        setFilter={setFilter}
      />

      <GitHubPageStatus loading={loading} result={result} list={list} page={page} />
      {current && result?.kind === 'ready' && result.items.length > 0 && (
        <GitHubResultRows
          page={current}
          selected={selected}
          root={resultsRef}
          gesture={lease.generation}
          showChecks={'readChecks' in bridge}
          checksDisabled={
            checks.busy ||
            loading ||
            !panelVisible ||
            !pageVisible ||
            !windowActive.current ||
            !props.permitsPlanning() ||
            !checks.canInspect(current)
          }
          add={(item, source) => {
            if (canUseMainControl(source)) shortlist.add(current, item)
          }}
          check={(item, source) => checkHead(current, item, source)}
        />
      )}
      {current && checks.view?.ticket.page === current && (
        <GitHubChecksView
          view={checks.view}
          close={() => {
            if (checks.view) checks.close(checks.view)
          }}
        />
      )}
      {result?.kind === 'ready' && result.capped && (
        <p className="text-muted">{t('panel.github.cap')}</p>
      )}
      {current && (
        <GitHubPageNavigation
          page={page}
          canNext={canNext}
          busy={loading || checks.busy}
          select={(nextPage, source) => {
            if (canUseMainControl(source)) void load(nextPage)
          }}
        />
      )}
      <Shortlist
        entries={selected}
        gestureKey={lease.generation}
        canPlan={panelVisible && pageVisible && props.permitsPlanning()}
        reviewSource={{
          location,
          idle: !loading && !active.current && !checks.busyNow(),
          permits: (origin, item, source, permitsMode) =>
            !active.current &&
            !checks.busyNow() &&
            canPlanControl(source, permitsMode) &&
            !active.current &&
            !checks.busyNow() &&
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
