import { storageContractCases, type ListPage } from '@braskit/core'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { openStateDatabase, type StateDatabase } from './database.ts'
import { buildListQuery, createSqliteStorage } from './sqlite-storage.ts'
let connection: StateDatabase | undefined
function currentState(): StateDatabase {
  if (!connection) throw Error('Expected an open state database')
  return connection
}
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'braskit-'))
  connection = openStateDatabase(join(dir, 'state.sqlite'))
})
afterEach(() => {
  connection?.close()
  connection = undefined
  rmSync(dir, { recursive: true, force: true })
})
const event = { stream: 's', type: 'created', version: 1, data: { value: 1 } }
const meta = { commandId: 'c', occurredAt: 12 }
const receipt = {
  commandId: 'c',
  receivedAt: 11,
  type: 'create',
  outcome: 'accepted',
  position: 1,
  result: { ok: true },
} as const
it('commits events and receipts together', () => {
  const s = createSqliteStorage(currentState().db)
  s.transaction(() => {
    expect(s.appendEvents([event], meta)).toEqual([{ ...event, ...meta, position: 1 }])
    s.saveReceipt(receipt)
  })
  expect(s.findReceipt('c')).toEqual(receipt)
  expect(s.position()).toBe(1)
})
it('looks up strings while preserving insertion order on upsert', () => {
  const s = createSqliteStorage(currentState().db)
  for (const id of ['b', 'a', 'b'])
    s.applyOps([{ op: 'upsert', collection: 'items', entity: { id, value: "O'Brien", number: 1 } }])
  expect(s.findOne('items', 'value', "O'Brien")?.id).toBe('b')
  expect(s.findOne('items', 'number', '1')).toBeNull()
  expect(s.list('items').map((x) => x.id)).toEqual(['b', 'a'])
})
it('retains a lane until its running effect finishes', () => {
  const s = createSqliteStorage(currentState().db)
  s.enqueueEffects(
    ['first', 'second'].map((type) => ({ lane: 'work', type, payload: null })),
    { now: 1 },
  )
  expect(s.claimEffects({ now: 2, limit: 2 })).toMatchObject([{ type: 'first', attempts: 1 }])
  expect(s.nextEffectDueAt()).toBeNull()
  s.completeEffect(1)
  expect(s.nextEffectDueAt()).toBe(1)
})
for (const { name, run } of storageContractCases) {
  it(name, () => run(createSqliteStorage(currentState().db)))
}
it('restores committed state after reopening the file', () => {
  const s = createSqliteStorage(currentState().db)
  const entity = { id: 'a', name: 'first' }
  s.transaction(() => {
    s.appendEvents([event], meta)
    s.applyOps([{ op: 'upsert', collection: 'items', entity }])
    s.saveReceipt(receipt)
    s.enqueueEffects([{ type: 'work', lane: 'a', payload: entity }], { now: 13 })
  })
  const state = currentState()
  state.close()
  connection = openStateDatabase(state.file)
  const reopened = createSqliteStorage(currentState().db)
  expect(reopened.position()).toBe(1)
  expect(reopened.list('items')).toEqual([entity])
  expect(reopened.findReceipt('c')).toEqual(receipt)
  expect(reopened.claimEffects({ now: 13, limit: 1 })).toEqual([
    {
      id: 1,
      type: 'work',
      lane: 'a',
      payload: entity,
      status: 'running',
      attempts: 1,
      nextAttemptAt: 13,
      lastError: null,
    },
  ])
})

it('recovers after SQLite rolls back a transaction on a constraint violation', () => {
  const db = currentState().db
  const storage = createSqliteStorage(db)
  db.exec('CREATE TABLE items(id TEXT UNIQUE)')
  expect(() =>
    storage.transaction(() => db.exec('INSERT OR ROLLBACK INTO items VALUES (1),(1)')),
  ).toThrow(/UNIQUE constraint failed/)
  storage.transaction(() => storage.saveReceipt(receipt))
  expect(storage.findReceipt(receipt.commandId)).toEqual(receipt)
})

function plan(where: Record<string, string | number>, page?: ListPage) {
  const { sql, params } = buildListQuery('agent_items', where, page)
  const details = currentState()
    .db.prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params)
    .map((row) => String(row.detail))
  return details.join(String.fromCharCode(10))
}
function seedItems() {
  const s = createSqliteStorage(currentState().db)
  const ops = Array.from({ length: 200 }, (_, i) => ({
    op: 'upsert' as const,
    collection: 'agent_items',
    entity: {
      id: `i${i}`,
      sessionId: `s${i % 4}`,
      seq: i,
      delivery: i % 7 === 0 ? 'queued' : 'sent',
    },
  }))
  s.applyOps(ops)
  return s
}
const transcript = { orderBy: 'seq', direction: 'asc', limit: 50 } as const
it('reads a transcript through the session index', () => {
  seedItems()
  for (const page of [transcript, { ...transcript, direction: 'desc', after: 100 } as const]) {
    const text = plan({ sessionId: 's1' }, page)
    expect(text).toContain('projection_rows_agent_items')
    expect(text).not.toContain('projection_rows_agent_queue')
    expect(text).not.toContain('TEMP B-TREE')
    expect(text).not.toMatch(/SCAN projection_rows/)
  }
})
it('reads the queue through the queue index in any key order', () => {
  seedItems()
  const queue = plan({ sessionId: 's1', delivery: 'queued' })
  expect(queue).toContain('projection_rows_agent_queue')
  expect(queue).not.toMatch(/SCAN projection_rows/)
  expect(plan({ delivery: 'queued', sessionId: 's1' })).toBe(queue)
})
it('returns the same rows through the indexes as a plain scan', () => {
  const s = seedItems()
  const rows = s.listWhere('agent_items', { sessionId: 's3', delivery: 'queued' })
  expect(rows.map((x) => x.id)).toEqual(['i7', 'i35', 'i63', 'i91', 'i119', 'i147', 'i175'])
  const page = s.listWhere(
    'agent_items',
    { sessionId: 's2' },
    { ...transcript, direction: 'desc', limit: 3, after: 100 },
  )
  expect(page.map((x) => x.id)).toEqual(['i98', 'i94', 'i90'])
})
it('builds one query text whatever the order of the filter keys', () => {
  const a = buildListQuery('agent_items', { sessionId: 's1', delivery: 'queued' })
  const b = buildListQuery('agent_items', { delivery: 'queued', sessionId: 's1' })
  expect(b.sql).toBe(a.sql)
  expect(b.params).toEqual(a.params)
  expect(a.params).toEqual(['queued', 's1'])
})
it('prepares one statement for both key orders and reuses it', () => {
  const s = seedItems()
  const prepare = vi.spyOn(currentState().db, 'prepare')
  const first = s.listWhere('agent_items', { sessionId: 's1', delivery: 'queued' })
  const second = s.listWhere('agent_items', { delivery: 'queued', sessionId: 's1' })
  const third = s.listWhere('agent_items', { sessionId: 's1', delivery: 'queued' })
  const texts = prepare.mock.calls.map(([sql]) => sql)
  prepare.mockRestore()
  expect(texts).toHaveLength(1)
  expect(first.length).toBeGreaterThan(0)
  expect(second).toEqual(first)
  expect(third).toEqual(first)
})
it('refuses to build a query from an unchecked field name', () => {
  for (const key of ["a') OR 1=1 --", 'a.b', ''])
    expect(() => buildListQuery('agent_items', { [key]: 'x' })).toThrow()
  expect(() =>
    buildListQuery(
      'agent_items',
      { sessionId: 's1' },
      {
        orderBy: "seq') --",
        direction: 'asc',
        limit: 1,
      },
    ),
  ).toThrow()
  expect(() => buildListQuery('agent_items', {})).toThrow()
  expect(() => buildListQuery("agent_items' OR 1=1 --", { sessionId: 's1' })).toThrow()
})
it('keeps results right when one statement alternates the indexed value', () => {
  const s = seedItems()
  const ids = (delivery: string) =>
    s.listWhere('agent_items', { sessionId: 's3', delivery }).map((x) => x.id)
  const sent = ids('sent')
  const queued = ids('queued')
  expect(queued).toEqual(['i7', 'i35', 'i63', 'i91', 'i119', 'i147', 'i175'])
  expect(sent).toHaveLength(43)
  expect(sent.some((id) => queued.includes(id))).toBe(false)
  expect(ids('sent')).toEqual(sent)
  expect(ids('queued')).toEqual(queued)
  expect(ids('other')).toEqual([])
  expect(ids('queued')).toEqual(queued)
})
