import { storageContractCases } from '@braskit/core'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, it, expect } from 'vitest'
import { openStateDatabase, type StateDatabase } from './database.ts'
import { createSqliteStorage } from './sqlite-storage.ts'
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
