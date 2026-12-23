import type { ClientSession, CollectionState, CollectionStore } from '@braskit/client-core'
import type { AgentSession, Project } from '@braskit/contracts'
import { useLayoutEffect, useState } from 'react'
import { registration } from '../../project-switch/authority.ts'
import { canOpenReviewSession } from './review-activity.ts'
import type { Failure } from './review-failure.ts'

const uncertain = 'panel.agent.uncertain' satisfies Failure

type Marker = {
  projectAddedAt: string
  sessionCreatedAt: string | null
}
type Ledger = {
  client: ClientSession
  projects: ReadonlyMap<string, ReadonlyMap<string, Marker>>
}

function updateUncertainty(
  previous: Ledger | null,
  client: ClientSession,
  projectId: string,
  sessionId: string,
  marker: Marker | null,
): Ledger | null {
  const projects = previous?.client === client ? previous.projects : undefined
  const old = projects?.get(projectId)
  if (!marker && !old?.has(sessionId)) return previous
  const nextProjects = new Map(projects)
  const next = new Map(old)
  if (marker) next.set(sessionId, marker)
  else next.delete(sessionId)
  if (next.size > 0) nextProjects.set(projectId, next)
  else nextProjects.delete(projectId)
  return nextProjects.size > 0 ? { client, projects: nextProjects } : null
}

function sessionIn(state: CollectionState<AgentSession>, projectId: string, sessionId: string) {
  const row = state.byId[sessionId]
  return row?.id === sessionId &&
    state.ids.includes(sessionId) &&
    row.projectId === projectId &&
    row.provider === 'openai-review'
    ? row
    : null
}

/** Keep one unresolved marker per attempted composer, never attach it to a replacement. */
function reconcile(
  ledger: Ledger | null,
  client: ClientSession,
  projects: CollectionState<Project>,
  sessions: CollectionState<AgentSession>,
) {
  if (!ledger || ledger.client !== client) return null
  let next: Ledger | null = ledger
  for (const [projectId, entries] of ledger.projects) {
    const project = registration(projects, projectId)
    for (const [sessionId, marker] of entries) {
      const session = sessionId ? sessionIn(sessions, projectId, sessionId) : null
      const changedProject =
        typeof project === 'object' && project !== null && project.addedAt !== marker.projectAddedAt
      const changedSession =
        sessionId &&
        sessions.status === 'ready' &&
        !!sessions.byId[sessionId] &&
        (!session ||
          (marker.sessionCreatedAt !== null && session.createdAt !== marker.sessionCreatedAt))
      // Even an advanced collection sequence can still include an optimistic removal.
      // Absence is not proof the durable owner was deleted. Keep its marker hidden until
      // that exact owner returns, is replaced, the client changes, or the panel closes.
      if (changedProject || changedSession) {
        next = updateUncertainty(next, client, projectId, sessionId, null)
      } else if (session && sessions.status === 'ready' && marker.sessionCreatedAt === null) {
        // A newly created session can be acknowledged before its collection row arrives.
        next = updateUncertainty(next, client, projectId, sessionId, {
          ...marker,
          sessionCreatedAt: session.createdAt,
        })
      }
    }
  }
  return next
}

export function useReviewFailures(
  client: ClientSession,
  projectAuthority: symbol,
  projectId: string,
  sessionId: string,
  projects: CollectionState<Project>,
  sessions: CollectionState<AgentSession>,
  sessionStore: CollectionStore<AgentSession>,
) {
  const [failures, setFailures] = useState<{
    project: symbol
    bySession: ReadonlyMap<string, Failure>
  } | null>(null)
  const [ledger, setLedger] = useState<Ledger | null>(null)
  useLayoutEffect(() => {
    setLedger((old) => reconcile(old, client, projects, sessions))
  }, [client, projects, sessions, ledger])
  const project = registration(projects, projectId)
  const marker =
    ledger?.client === client ? ledger.projects.get(projectId)?.get(sessionId) : undefined
  const session = sessionId ? sessionIn(sessions, projectId, sessionId) : null
  const warning =
    !!marker &&
    typeof project === 'object' &&
    project !== null &&
    project.addedAt === marker.projectAddedAt &&
    (!sessionId ||
      (canOpenReviewSession(projects, sessions, projectId, sessionId) &&
        session?.createdAt === marker.sessionCreatedAt))
  const failure = warning
    ? uncertain
    : failures?.project === projectAuthority
      ? failures.bySession.get(sessionId)
      : undefined

  function recordFailure(target: string, next: Failure | null) {
    // The originating async owner already gates its callback. Unlike that per-visit owner,
    // an uncertain outcome must survive leaving and returning to this exact composer.
    const live = sessionStore.getState()
    const origin =
      target === sessionId
        ? sessionIn(sessions, projectId, target)
        : sessionIn(live, projectId, target)
    const value =
      next === uncertain && typeof project === 'object' && project !== null
        ? {
            projectAddedAt: project.addedAt,
            sessionCreatedAt: origin?.createdAt ?? null,
          }
        : null
    setLedger((old) => updateUncertainty(old, client, projectId, target, value))
    setFailures((old) => {
      const transient = next === uncertain ? null : next
      const existing = old?.project === projectAuthority ? old.bySession : undefined
      if ((existing?.get(target) ?? null) === transient) return old
      const bySession = new Map(existing)
      if (transient) bySession.set(target, transient)
      else bySession.delete(target)
      return bySession.size ? { project: projectAuthority, bySession } : null
    })
  }

  return { failure, recordFailure, clearTransient: () => setFailures(null) }
}
