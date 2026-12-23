import type { CollectionState, ConnectionState } from '@braskit/client-core'
import type { Project, Worktree } from '@braskit/contracts'
import { registration } from '../project-switch/authority.ts'

export function stagedProject(rows: CollectionState<Project>, id: string): Project | null {
  const row = registration(rows, id)
  return typeof row === 'object' && row?.inspection.status === 'ok' && row.inspection.isGitRepo
    ? row
    : null
}

export function stagedWorktree(
  rows: CollectionState<Worktree>,
  id: string,
  projectId: string,
): Worktree | null {
  const row = rows.byId[id]
  return rows.status === 'ready' &&
    rows.ids.includes(id) &&
    row?.id === id &&
    row.projectId === projectId
    ? row
    : null
}

type Owner = {
  root: HTMLElement
  document: Document
  connection: ConnectionState
  project: Project
  worktree: Worktree
  outside: boolean | undefined
}
type Ticket = Owner & { revision: object }

/** The loaded text belongs to one explicit read, not to a worktree ID that might be reused. */
export function createStagedAuthority(current: () => Owner | null) {
  let active = false
  let revision = {}
  function invalidate() {
    revision = {}
    return revision
  }
  return {
    start() {
      active = true
      return invalidate()
    },
    stop() {
      active = false
      invalidate()
    },
    invalidate,
    capture(expected: object): Ticket | null {
      if (!active || revision !== expected) return null
      const owner = current()
      return owner && active && revision === expected ? { ...owner, revision } : null
    },
    permits(ticket: Ticket) {
      if (!active || revision !== ticket.revision) return false
      const owner = current()
      return (
        active &&
        revision === ticket.revision &&
        owner !== null &&
        owner.root === ticket.root &&
        owner.document === ticket.document &&
        owner.connection === ticket.connection &&
        owner.project === ticket.project &&
        owner.worktree === ticket.worktree &&
        owner.outside === ticket.outside
      )
    },
  }
}
export type StagedTicket = Ticket
