import {
  CodingProjectOverviewRow,
  type DraftCodingStatus,
  type ParallelDraftCodingStatus,
  PROJECTS_COLLECTION,
  Project,
  getCodingProjectOverview,
  type CodingProjectOverview,
  type CollectionOp,
} from '@braskit/contracts'
import type { ReadModel } from '@braskit/core'
import { method, RpcFailure, type CallContext, type RpcConnectionLifetime } from '@braskit/rpc'

type Owner = RpcConnectionLifetime
type StatusReader<T> = { status(projectId: string, owner: Owner): T }

function ownerFor(ctx: CallContext): Owner {
  try {
    if (
      ctx.session.scopes.includes('read') &&
      ctx.session.scopes.includes('write') &&
      ctx.connection.isOpen()
    )
      return ctx.connection
  } catch {
    // A broken connection is not authority to examine any project.
  }
  throw new RpcFailure('forbidden', 'Forbidden')
}

function unavailable(projectId: string): CodingProjectOverviewRow {
  return { projectId, kind: 'unavailable' }
}

function unavailableOverview(projectIds: readonly string[]): CodingProjectOverview {
  return { rows: projectIds.map(unavailable) }
}

/** Exactly the local, authenticated owner's two coding status modes on selected projects. */
export function createCodingProjectOverview({
  storage,
  single,
  parallel,
  isCommitted,
}: {
  storage: Pick<ReadModel, 'get'>
  single: StatusReader<DraftCodingStatus>
  parallel: StatusReader<ParallelDraftCodingStatus>
  isCommitted(): boolean
}) {
  // No retained snapshots or project registry. This identity is advanced before coding
  // commit listeners can reenter a read; remove/re-register cannot regain the old scope.
  let revision = {}
  let closed = false

  function current(lease: object, owner: Owner): boolean {
    try {
      return (
        !closed &&
        revision === lease &&
        owner.isOpen() &&
        isCommitted() &&
        owner.isOpen() &&
        !closed &&
        revision === lease
      )
    } catch {
      return false
    }
  }

  function registered(projectId: string): boolean {
    try {
      const project = Project.safeParse(storage.get(PROJECTS_COLLECTION, projectId))
      return (
        project.success && project.data.id === projectId && project.data.inspection.status === 'ok'
      )
    } catch {
      return false
    }
  }

  function snapshot(projectIds: readonly string[], owner: Owner): CodingProjectOverview {
    const lease = revision
    const rows: CodingProjectOverviewRow[] = []
    let visibleRuns = 0
    if (!current(lease, owner)) return unavailableOverview(projectIds)
    for (const projectId of projectIds) {
      if (!current(lease, owner)) return unavailableOverview(projectIds)
      if (!registered(projectId)) {
        rows.push(unavailable(projectId))
        continue
      }
      if (!current(lease, owner)) return unavailableOverview(projectIds)
      try {
        const singleStatus = single.status(projectId, owner)
        if (!current(lease, owner)) return unavailableOverview(projectIds)
        if (!registered(projectId)) {
          rows.push(unavailable(projectId))
          continue
        }
        if (!current(lease, owner)) return unavailableOverview(projectIds)
        const parallelStatus = parallel.status(projectId, owner)
        if (!current(lease, owner)) return unavailableOverview(projectIds)
        // Enforce the registration again before any result can escape.
        const ready = registered(projectId)
        if (!current(lease, owner)) return unavailableOverview(projectIds)
        const row = CodingProjectOverviewRow.safeParse({
          projectId,
          kind: 'reported',
          single: singleStatus,
          parallel: parallelStatus,
        })
        if (!ready || !row.success || row.data.kind !== 'reported') {
          rows.push(unavailable(projectId))
          continue
        }
        // Solo and pair compete for the same admission boundary, regardless of project.
        // An ambiguous reentrant read must never imply concurrent cross-project runs.
        if (row.data.single.kind === 'active' || row.data.single.kind === 'draining') visibleRuns++
        if (row.data.parallel.kind === 'active') visibleRuns++
        rows.push(row.data)
      } catch {
        // Do not return or log diagnostic, provider, registration or task details.
        rows.push(unavailable(projectId))
      }
    }
    if (!current(lease, owner) || visibleRuns > 1) return unavailableOverview(projectIds)
    return { rows }
  }

  return {
    method: method(getCodingProjectOverview, ({ projectIds }, ctx) =>
      snapshot(projectIds, ownerFor(ctx)),
    ),
    committed({ ops }: { ops: readonly CollectionOp[] }) {
      if (ops.some((op) => op.collection === PROJECTS_COLLECTION)) revision = {}
    },
    close() {
      closed = true
      revision = {}
    },
  }
}
