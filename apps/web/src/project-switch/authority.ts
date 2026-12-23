import type { CollectionState, ConnectionState } from '@braskit/client-core'
import type { Project } from '@braskit/contracts'
import type { DraftMarkers } from './drafts.ts'

export const shared = Symbol('shared')
export function registration(
  rows: CollectionState<Project>,
  id: string,
): Project | typeof shared | null {
  if (rows.status !== 'ready') return null
  if (!id) return shared
  const row = rows.byId[id]
  return row && row.id === id && rows.ids.includes(id) ? row : null
}

type Entry = NonNullable<ReturnType<typeof registration>>
export type Ticket = {
  markers: DraftMarkers
  revision: object
  connection: ConnectionState
  from: string
  source: Entry
  to: string
  target: Entry
}

export function valid(
  ticket: Ticket,
  markers: DraftMarkers,
  value: string,
  rows: CollectionState<Project>,
  connection: ConnectionState,
) {
  return (
    ticket.markers === markers &&
    ticket.from === value &&
    ticket.connection === connection &&
    connection.status === 'open' &&
    connection.session.scopes.includes('read') &&
    registration(rows, ticket.from) === ticket.source &&
    registration(rows, ticket.to) === ticket.target
  )
}
