import { CollectionName, type Entity } from '@braskit/contracts'
import {
  parseEffectTypePrefix,
  type CoreStorage,
  type OutboxRow,
  type CommandReceipt,
} from './storage.ts'
import { parseListQuery, type StoredEvent } from './types.ts'
function copy<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T)
}
export function createMemoryStorage(): CoreStorage {
  const events: StoredEvent[] = []
  let collections = new Map<string, Map<string, Entity>>()
  let receipts = new Map<string, CommandReceipt>()
  let rows = new Map<number, OutboxRow>()
  let active = false
  let failure: { error: unknown } | undefined
  function heads() {
    const lanes = new Set<string>()
    return [...rows.values()].filter((row) => {
      if ((row.status !== 'pending' && row.status !== 'running') || lanes.has(row.lane))
        return false
      lanes.add(row.lane)
      return row.status === 'pending'
    })
  }
  function change(id: number, patch: Partial<OutboxRow>) {
    const row = rows.get(id)
    if (row?.status === 'running') rows.set(id, { ...row, ...patch })
  }
  function collection(name: string) {
    return collections.get(CollectionName.parse(name))
  }
  return {
    transaction(fn) {
      if (active) {
        try {
          return fn()
        } catch (error) {
          failure ??= { error }
          throw error
        }
      }
      const previous = { length: events.length, collections, receipts, rows }
      collections = new Map([...collections].map(([k, v]) => [k, new Map(v)]))
      receipts = new Map(receipts)
      rows = new Map(rows)
      active = true
      try {
        const result = fn()
        if (failure) throw failure.error
        return result
      } catch (error) {
        events.length = previous.length
        ;({ collections, receipts, rows } = previous)
        throw error
      } finally {
        active = false
        failure = undefined
      }
    },
    position: () => events.length,
    appendEvents(input, meta) {
      return input.map((event) => {
        const row = { ...event, ...meta, position: events.length + 1 }
        events.push(copy(row))
        return row
      })
    },
    get: (name, id) => copy(collection(name)?.get(id) ?? null),
    list: (name) => copy([...(collection(name)?.values() ?? [])]),
    findOne(name, field, value) {
      if (!/^[A-Za-z][A-Za-z0-9]*$/.test(field)) throw Error('Invalid field')
      return copy([...(collection(name)?.values() ?? [])].find((x) => x[field] === value) ?? null)
    },
    listWhere(name, where, page) {
      const query = parseListQuery(where, page)
      const found = [...(collection(name)?.values() ?? [])].filter((x) =>
        query.filters.every(([field, value]) => x[field] === value),
      )
      if (!query.page) return copy(found)
      const { orderBy, direction, limit, after } = query.page
      const numbered = found.flatMap((x, index) => {
        const key = x[orderBy]
        return typeof key === 'number' ? [{ x, key, index }] : []
      })
      const sign = direction === 'asc' ? 1 : -1
      return copy(
        numbered
          .filter(({ key }) => after === undefined || (key - after) * sign > 0)
          .sort((a, b) => sign * (a.key - b.key || a.index - b.index))
          .slice(0, limit)
          .map(({ x }) => x),
      )
    },
    applyOps(ops) {
      for (const op of ops) {
        const entries = collection(op.collection) ?? new Map<string, Entity>()
        if (op.op === 'remove') entries.delete(op.id)
        else entries.set(op.entity.id, copy(op.entity))
        collections.set(op.collection, entries)
      }
    },
    saveReceipt: (r) => {
      receipts.set(r.commandId, copy(r))
    },
    findReceipt: (id) => copy(receipts.get(id) ?? null),
    countAcceptedReceipts(type, limit) {
      if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Invalid receipt count limit')
      let count = 0
      for (const receipt of receipts.values()) {
        if (receipt.type === type && receipt.outcome === 'accepted' && ++count === limit) break
      }
      return count
    },
    enqueueEffects(effects, { now }) {
      for (const effect of effects) {
        const id = rows.size + 1
        rows.set(id, {
          ...copy(effect),
          id,
          status: 'pending',
          attempts: 0,
          nextAttemptAt: now,
          lastError: null,
        })
      }
    },
    claimEffects({ now, limit }) {
      return heads()
        .filter((r) => r.nextAttemptAt <= now)
        .slice(0, limit)
        .map((r) => {
          const row: OutboxRow = { ...r, status: 'running', attempts: r.attempts + 1 }
          rows.set(r.id, row)
          return copy(row)
        })
    },
    completeEffect: (id) => change(id, { status: 'done' }),
    failEffect: (id, lastError) => change(id, { status: 'failed', lastError }),
    abandonEffect: (id) => change(id, { status: 'abandoned' }),
    abandonPendingEffects(typePrefix) {
      const prefix = parseEffectTypePrefix(typePrefix)
      const abandoned: OutboxRow[] = []
      for (const [id, row] of rows)
        if (row.status === 'pending' && row.type.startsWith(prefix)) {
          const next: OutboxRow = { ...row, status: 'abandoned' }
          rows.set(id, next)
          abandoned.push(next)
        }
      return copy(abandoned)
    },
    retryEffect: (id, { nextAttemptAt, error }) =>
      change(id, { status: 'pending', nextAttemptAt, lastError: error }),
    listRunningEffects: () => copy([...rows.values()].filter((r) => r.status === 'running')),
    nextEffectDueAt() {
      return heads().reduce<number | null>(
        (due, r) => (due === null ? r.nextAttemptAt : Math.min(due, r.nextAttemptAt)),
        null,
      )
    },
  }
}
