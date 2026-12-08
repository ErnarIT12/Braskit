import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, it, expect } from 'vitest'
import { openStateDatabase, type StateDatabase } from './database.ts'
import { createSqliteStorage } from './sqlite-storage.ts'
let state: StateDatabase
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'braskit-'))
  state = openStateDatabase(join(dir, 'state.sqlite'))
})
afterEach(() => {
  state.close()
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
  const s = createSqliteStorage(state.db)
  s.transaction(() => {
    expect(s.appendEvents([event], meta)).toEqual([{ ...event, ...meta, position: 1 }])
    s.saveReceipt(receipt)
  })
  expect(s.findReceipt('c')).toEqual(receipt)
  expect(s.position()).toBe(1)
})
it('looks up strings while preserving insertion order on upsert', () => {
  const s = createSqliteStorage(state.db)
  for (const id of ['b', 'a', 'b'])
    s.applyOps([{ op: 'upsert', collection: 'items', entity: { id, value: "O'Brien", number: 1 } }])
  expect(s.findOne('items', 'value', "O'Brien")?.id).toBe('b')
  expect(s.findOne('items', 'number', '1')).toBeNull()
  expect(s.list('items').map((x) => x.id)).toEqual(['b', 'a'])
})
it('retains a lane until its running effect finishes', () => {
  const s = createSqliteStorage(state.db)
  s.enqueueEffects(
    ['first', 'second'].map((type) => ({ lane: 'work', type, payload: null })),
    { now: 1 },
  )
  expect(s.claimEffects({ now: 2, limit: 2 })).toMatchObject([{ type: 'first', attempts: 1 }])
  expect(s.nextEffectDueAt()).toBeNull()
  s.completeEffect(1)
  expect(s.nextEffectDueAt()).toBe(1)
})
