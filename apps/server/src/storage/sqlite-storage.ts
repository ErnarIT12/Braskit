import { CollectionName, type Entity } from '@braskit/contracts'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { databaseTime } from './database.ts'
import {
  parseEffectTypePrefix,
  parseListQuery,
  type CoreStorage,
  type ListPage,
  type OutboxRow,
} from '@braskit/core'
function encode(value: unknown) {
  return JSON.stringify(value) ?? 'null'
}
const numeric = "IN ('integer','real')"
// Builds the text and parameters for a field query. The collection and every field name are
// checked first and then written into the text, so the planner can match them against partial
// and expression indexes; values only ever travel as parameters.
export function buildListQuery(
  collection: string,
  where: Readonly<Record<string, string | number>>,
  page?: ListPage,
): { sql: string; params: Array<string | number> } {
  const name = CollectionName.parse(collection)
  const query = parseListQuery(where, page)
  const params: Array<string | number> = []
  const conditions = query.filters.flatMap(([field, value]) => {
    params.push(value)
    return [
      `json_extract(data, '$.${field}') = ?`,
      typeof value === 'string'
        ? `json_type(data, '$.${field}') = 'text'`
        : `json_type(data, '$.${field}') ${numeric}`,
    ]
  })
  let tail = 'ORDER BY row_id'
  if (query.page) {
    const { orderBy, direction, limit, after } = query.page
    const key = `json_extract(data, '$.${orderBy}')`
    const asc = direction === 'asc'
    conditions.push(`json_type(data, '$.${orderBy}') ${numeric}`)
    if (after !== undefined) {
      conditions.push(`${key} ${asc ? '>' : '<'} ?`)
      params.push(after)
    }
    const way = asc ? 'ASC' : 'DESC'
    tail = `ORDER BY ${key} ${way}, row_id ${way} LIMIT ?`
    params.push(limit)
  }
  const sql = `SELECT data FROM projection_rows WHERE collection = '${name}' AND ${conditions.join(' AND ')} ${tail}`
  return { sql, params }
}
export function createSqliteStorage(db: DatabaseSync): CoreStorage {
  const position = db.prepare('SELECT coalesce(max(position),0) AS position FROM events')
  const append = db.prepare(
    'INSERT INTO events(stream,type,version,data,command_id,occurred_at) VALUES(?,?,?,?,?,?)',
  )
  const save = db.prepare(
    'INSERT OR REPLACE INTO command_receipts(command_id,type,outcome,position,result,code,message,received_at) VALUES(?,?,?,?,?,?,?,?)',
  )
  const receipt = db.prepare('SELECT * FROM command_receipts WHERE command_id=?')
  const accepted = db.prepare(
    `SELECT count(*) AS count FROM (
      SELECT 1 FROM command_receipts WHERE type=? AND outcome='accepted' LIMIT ?
    )`,
  )
  const upsert = db.prepare(
    'INSERT INTO projection_rows(collection,id,data) VALUES(?,?,?) ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data',
  )
  const remove = db.prepare('DELETE FROM projection_rows WHERE collection=? AND id=?')
  const get = db.prepare('SELECT data FROM projection_rows WHERE collection=? AND id=?')
  const list = db.prepare('SELECT data FROM projection_rows WHERE collection=? ORDER BY row_id')
  const lookups = new Map<string, StatementSync>()
  function entity(row: { data?: unknown }): Entity {
    return JSON.parse(String(row.data)) as Entity
  }
  const enqueue = db.prepare(
    "INSERT INTO outbox(lane,type,payload,status,attempts,next_attempt_at,created_at,updated_at) VALUES(?,?,?,'pending',0,?,?,?)",
  )
  const heads =
    "status='pending' AND id IN (SELECT min(id) FROM outbox WHERE status IN ('running','pending') GROUP BY lane)"
  const due = db.prepare(`SELECT min(next_attempt_at) AS due FROM outbox WHERE ${heads}`)
  const claim = db.prepare(
    `UPDATE outbox SET status='running', attempts=attempts+1,updated_at=? WHERE id IN (SELECT id FROM outbox WHERE ${heads} AND next_attempt_at<=? ORDER BY id LIMIT ?) RETURNING *`,
  )
  const running = db.prepare("SELECT * FROM outbox WHERE status='running' ORDER BY id")
  const settle = db.prepare(
    "UPDATE outbox SET status=?,updated_at=? WHERE id=? AND status='running'",
  )
  const fail = db.prepare(
    "UPDATE outbox SET status='failed',last_error=?,updated_at=? WHERE id=? AND status='running'",
  )
  // Compared as plain text: unlike LIKE, substr() = is case sensitive and has no wildcards.
  const abandonPending = db.prepare(
    "UPDATE outbox SET status='abandoned',updated_at=? WHERE status='pending' AND substr(type,1,?)=? RETURNING *",
  )
  const retry = db.prepare(
    "UPDATE outbox SET status='pending',last_error=?,next_attempt_at=?,updated_at=? WHERE id=? AND status='running'",
  )
  function outboxRow(row: Record<string, unknown>, status: OutboxRow['status']): OutboxRow {
    return {
      id: Number(row.id),
      lane: String(row.lane),
      type: String(row.type),
      payload: JSON.parse(String(row.payload)),
      status,
      attempts: Number(row.attempts),
      nextAttemptAt: Number(row.next_attempt_at),
      lastError: row.last_error === null ? null : String(row.last_error),
    }
  }
  let depth = 0
  let failure: { error: unknown } | undefined
  function transaction<T>(fn: () => T): T {
    const outer = depth === 0
    if (outer) db.exec('BEGIN IMMEDIATE')
    depth++
    try {
      const result = fn()
      if (outer) {
        if (failure) throw failure.error
        db.exec('COMMIT')
      }
      return result
    } catch (error) {
      failure ??= { error }
      if (outer && db.isTransaction) db.exec('ROLLBACK')
      throw error
    } finally {
      depth--
      if (outer) failure = undefined
    }
  }
  return {
    transaction,
    enqueueEffects(effects, { now }) {
      const at = Math.trunc(now)
      for (const e of effects) enqueue.run(e.lane, e.type, encode(e.payload), at, at, at)
    },
    claimEffects({ now, limit }) {
      return claim
        .all(Math.trunc(now), Math.trunc(now), Math.max(0, Math.trunc(limit)))
        .map((row) => outboxRow(row, 'running'))
        .sort((a, b) => a.id - b.id)
    },
    listRunningEffects: () => running.all().map((row) => outboxRow(row, 'running')),
    nextEffectDueAt() {
      const value = due.get()?.due
      return value == null ? null : Number(value)
    },
    completeEffect(id) {
      settle.run('done', databaseTime(db), id)
    },
    abandonEffect(id) {
      settle.run('abandoned', databaseTime(db), id)
    },
    abandonPendingEffects(typePrefix) {
      const prefix = parseEffectTypePrefix(typePrefix)
      return transaction(() =>
        abandonPending
          .all(databaseTime(db), prefix.length, prefix)
          .map((row) => outboxRow(row, 'abandoned'))
          .sort((a, b) => a.id - b.id),
      )
    },
    failEffect(id, error) {
      fail.run(error, databaseTime(db), id)
    },
    retryEffect(id, { error, nextAttemptAt }) {
      retry.run(error, Math.trunc(nextAttemptAt), databaseTime(db), id)
    },
    applyOps(ops) {
      for (const op of ops) {
        const name = CollectionName.parse(op.collection)
        if (op.op === 'remove') remove.run(name, op.id)
        else upsert.run(name, op.entity.id, encode(op.entity))
      }
    },
    get(collection, id) {
      const row = get.get(CollectionName.parse(collection), id)
      return row ? entity(row) : null
    },
    list(collection) {
      return list.all(CollectionName.parse(collection)).map(entity)
    },
    findOne(collection, field, value) {
      const name = CollectionName.parse(collection)
      if (!/^[A-Za-z][A-Za-z0-9]*$/.test(field)) throw Error('Invalid field')
      const key = name + '.' + field
      let query = lookups.get(key)
      if (!query) {
        query = db.prepare(
          `SELECT data FROM projection_rows WHERE collection = '${name}' AND json_extract(data, '$.${field}') = ? AND json_type(data, '$.${field}') = 'text' ORDER BY row_id LIMIT 1`,
        )
        lookups.set(key, query)
      }
      const row = query.get(value)
      return row ? entity(row) : null
    },
    listWhere(collection, where, page) {
      const { sql, params } = buildListQuery(collection, where, page)
      let query = lookups.get(sql)
      if (!query) {
        query = db.prepare(sql)
        lookups.set(sql, query)
      }
      return query.all(...params).map(entity)
    },
    position: () => Number(position.get()?.position),
    appendEvents(events, meta) {
      return events.map((event) => {
        const { lastInsertRowid } = append.run(
          event.stream,
          event.type,
          event.version,
          encode(event.data),
          meta.commandId,
          Math.trunc(meta.occurredAt),
        )
        return { ...event, ...meta, position: Number(lastInsertRowid) }
      })
    },
    saveReceipt(r) {
      const ok = r.outcome === 'accepted'
      save.run(
        r.commandId,
        r.type,
        r.outcome,
        ok ? r.position : null,
        ok && r.result !== undefined ? encode(r.result) : null,
        ok ? null : r.code,
        ok ? null : r.message,
        Math.trunc(r.receivedAt),
      )
    },
    countAcceptedReceipts(type, limit) {
      if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Invalid receipt count limit')
      const count = accepted.get(type, limit)?.count
      if (typeof count !== 'number' || !Number.isSafeInteger(count)) {
        throw Error('Invalid receipt count')
      }
      return count
    },
    findReceipt(commandId) {
      const row = receipt.get(commandId)
      if (!row) return null
      const base = { commandId, type: String(row.type), receivedAt: Number(row.received_at) }
      if (row.outcome === 'accepted')
        return {
          ...base,
          outcome: 'accepted',
          position: Number(row.position),
          result: row.result === null ? undefined : JSON.parse(String(row.result)),
        }
      return { ...base, outcome: 'rejected', code: String(row.code), message: String(row.message) }
    },
  }
}
