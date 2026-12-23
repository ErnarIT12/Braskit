import { RpcCallError, type ClientSession, type ConnectionState } from '@braskit/client-core'
import {
  projectsTopic,
  readStagedWorktreeDiff,
  worktreeSupport,
  worktreesTopic,
} from '@braskit/contracts'
import type { PanelWindowLocation } from '@braskit/workbench'
import { useContext, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { ReviewHandoffContext } from '../review-handoff/scope.ts'
import {
  createStagedAuthority,
  stagedProject,
  stagedWorktree,
  type StagedTicket,
} from './staged-snapshot.ts'

export type WorktreeError = 'unavailable' | 'invalid' | 'already' | 'diffUnavailable'

export function errorKey(error: unknown): WorktreeError {
  if (error instanceof RpcCallError && error.data && typeof error.data === 'object') {
    const { data } = error
    if ('reason' in data) {
      if (data.reason === 'already_attached') return 'already'
      if (data.reason === 'diff_unavailable') return 'diffUnavailable'
      if (data.reason === 'git_unavailable') return 'unavailable'
    }
  }
  return 'invalid'
}

type Support = { link: ConnectionState; available: boolean }

/** Reuse the existing support probe, but never carry its answer across a reconnect. */
function useSupport(client: ClientSession) {
  const [result, setResult] = useState<Support | null>(null)
  const live = useRef<Support | null>(null)
  useLayoutEffect(() => {
    let active = true
    let generation = {}
    function inspect() {
      const attempt = (generation = {})
      const link = client.connection.getState()
      live.current = null
      setResult(null)
      if (link.status !== 'open') return
      function finish(available: boolean) {
        if (!active || generation !== attempt || client.connection.getState() !== link) return
        const proof = { link, available }
        live.current = proof
        setResult(proof)
      }
      if (!link.session.scopes.includes('read')) {
        finish(false)
        return
      }
      void client.rpc.call(worktreeSupport, {}).then(
        ({ available }) => finish(available),
        () => finish(false),
      )
    }
    const off = client.connection.subscribe(inspect)
    inspect()
    return () => {
      active = false
      live.current = null
      off()
    }
  }, [client])
  return { result, live }
}

type Authority = ReturnType<typeof createStagedAuthority>
type Snapshot = { draft: string; ticket: StagedTicket }
type State = { owner: Authority; revision: object } & (
  | { kind: 'idle' | 'pending' }
  | { kind: 'loaded'; snapshot: Snapshot }
  | { kind: 'error'; error: WorktreeError }
)

export function useStagedSnapshot({
  client,
  root,
  location,
  projectId,
  worktreeId,
  scope,
}: {
  client: ClientSession
  root: RefObject<HTMLElement | null>
  location: PanelWindowLocation | undefined
  projectId: string
  worktreeId: string
  scope: string | null
}) {
  const handoff = useContext(ReviewHandoffContext)
  const projectRows = client.collection(projectsTopic)
  const worktreeRows = client.collection(worktreesTopic)
  const { result: support, live: supportLive } = useSupport(client)
  const authority = useMemo(
    () =>
      createStagedAuthority(() => {
        const element = root.current
        const connection = client.connection.getState()
        if (
          !element?.isConnected ||
          support?.available !== true ||
          supportLive.current !== support ||
          connection !== support.link ||
          connection.status !== 'open' ||
          !connection.session.scopes.includes('read') ||
          !connection.session.scopes.includes('write') ||
          (scope !== null &&
            (projectId !== scope || (handoff !== null && !handoff.matches(scope, client))))
        )
          return null
        const project = stagedProject(projectRows.getState(), projectId)
        const worktree = stagedWorktree(worktreeRows.getState(), worktreeId, projectId)
        return project && worktree
          ? {
              root: element,
              document: element.ownerDocument,
              connection,
              project,
              worktree,
              outside: location?.isPoppedOut(),
            }
          : null
      }),
    [
      client,
      root,
      location,
      projectRows,
      worktreeRows,
      projectId,
      worktreeId,
      scope,
      handoff,
      support,
      supportLive,
    ],
  )
  // Keep the transport lock separate from the displayed snapshot's revocable lease.
  const transport = useMemo(() => ({ pending: null as object | null }), [client])
  const [reading, setReading] = useState<typeof transport | null>(null)
  useLayoutEffect(
    () => () => {
      transport.pending = null
    },
    [transport],
  )

  const held = useRef<State | null>(null)
  const [state, setState] = useState<State | null>(null)
  const view = state?.owner === authority ? state : null
  const show = (next: State) => {
    held.current = next
    setState(next)
  }

  useLayoutEffect(() => {
    function reset(revision = authority.invalidate()) {
      const next: State = { owner: authority, revision, kind: 'idle' }
      held.current = next
      setState(next)
    }
    reset(authority.start())
    const offLink = client.connection.subscribe(() => reset())
    const offProjects = projectRows.subscribe((next, previous) => {
      if (stagedProject(next, projectId) !== stagedProject(previous, projectId)) reset()
    })
    const offTrees = worktreeRows.subscribe((next, previous) => {
      if (
        stagedWorktree(next, worktreeId, projectId) !==
        stagedWorktree(previous, worktreeId, projectId)
      )
        reset()
    })
    const offDock = location?.onChange(() => reset())
    const offScope =
      scope !== null && handoff
        ? handoff.subscribe(() => {
            if (!handoff.matches(scope, client)) reset()
          })
        : undefined
    return () => {
      authority.stop()
      held.current = null
      offLink()
      offProjects()
      offTrees()
      offDock?.()
      offScope?.()
    }
  }, [
    authority,
    client,
    projectRows,
    worktreeRows,
    projectId,
    worktreeId,
    location,
    scope,
    handoff,
  ])

  function clear() {
    if (held.current?.owner !== authority) return
    show({ owner: authority, revision: authority.invalidate(), kind: 'idle' })
  }

  async function refresh(button: HTMLButtonElement) {
    if (transport.pending || !view || held.current !== view || view.kind === 'pending') return
    const ticket = authority.capture(view.revision)
    if (
      !ticket ||
      !button.isConnected ||
      button.ownerDocument !== ticket.document ||
      !ticket.root.contains(button)
    )
      return
    const pending: State = { owner: authority, revision: view.revision, kind: 'pending' }
    transport.pending = pending
    setReading(transport)
    show(pending)
    try {
      const { text } = await client.rpc.call(readStagedWorktreeDiff, { worktreeId })
      if (held.current === pending && authority.permits(ticket)) {
        show({ ...pending, kind: 'loaded', snapshot: { draft: text, ticket } })
      }
    } catch (error) {
      if (held.current === pending && authority.permits(ticket)) {
        show({ ...pending, kind: 'error', error: errorKey(error) })
      }
    } finally {
      if (transport.pending === pending) {
        transport.pending = null
        setReading(null)
      }
    }
  }

  return {
    support: support?.available ?? null,
    snapshot: view?.kind === 'loaded' ? view.snapshot : null,
    error: view?.kind === 'error' ? view.error : null,
    pending: reading === transport,
    inFlight: () => transport.pending !== null,
    clear,
    refresh,
    permits(snapshot: Snapshot) {
      const current = held.current
      return (
        current?.owner === authority &&
        current.kind === 'loaded' &&
        current.snapshot === snapshot &&
        authority.permits(snapshot.ticket)
      )
    },
  }
}
