import type { CollectionState, ConnectionState } from '@braskit/client-core'
import type { Project } from '@braskit/contracts'
import { PROTOCOL_VERSION } from '@braskit/contracts'
import { expect, test } from 'vitest'
import { project } from '../panels/projects/fake-session.ts'
import { registration, shared, valid, type Ticket } from './authority.ts'
import { createDraftMarkers } from './drafts.ts'

test('confirmation belongs to the same open connection, registered pair, scope and marks', () => {
  const a = project('00000000-0000-4000-8000-000000000001', 'A')
  const b = project('00000000-0000-4000-8000-000000000002', 'B')
  const rows: CollectionState<Project> = {
    status: 'ready',
    seq: 1,
    ids: [a.id, b.id],
    byId: { [a.id]: a, [b.id]: b },
  }
  const link: ConnectionState = {
    status: 'open',
    protocol: PROTOCOL_VERSION,
    server: { name: 'braskit-server', version: '1.0.0' },
    session: { id: 's', scopes: ['read'] },
  }
  const markers = createDraftMarkers()
  const t: Ticket = {
    markers,
    revision: {},
    connection: link,
    from: a.id,
    source: a,
    to: b.id,
    target: b,
  }
  expect(registration(rows, '')).toBe(shared)
  expect(valid(t, markers, a.id, rows, link)).toBe(true)
  expect(valid(t, markers, a.id, { ...rows, ids: [b.id] }, link)).toBe(false)
  expect(valid(t, markers, a.id, { ...rows, byId: { [a.id]: a, [b.id]: { ...b } } }, link)).toBe(
    false,
  )
  expect(valid(t, markers, a.id, { ...rows, status: 'stale' }, link)).toBe(false)
  expect(valid(t, markers, b.id, rows, link)).toBe(false)
  expect(valid(t, markers, a.id, rows, { ...link })).toBe(false)
  expect(valid(t, createDraftMarkers(), a.id, rows, link)).toBe(false)
  const forbidden: ConnectionState = { ...link, session: { ...link.session, scopes: [] } }
  expect(valid({ ...t, connection: forbidden }, markers, a.id, rows, forbidden)).toBe(false)
})
