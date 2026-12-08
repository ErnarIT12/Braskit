import { CollectionName, type Entity } from '@braskit/contracts'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type { CoreStorage } from '@braskit/core'
type Journal = Pick<
  CoreStorage,
  'transaction' | 'appendEvents' | 'position' | 'saveReceipt' | 'findReceipt'
>
function encode(value: unknown) {
  return JSON.stringify(value) ?? 'null'
}
export function createSqliteStorage(
  db: DatabaseSync,
): Journal & Pick<CoreStorage, 'applyOps' | 'get' | 'list' | 'findOne'> {
  const position = db.prepare('SELECT coalesce(max(position),0) AS position FROM events')
  const append = db.prepare(
    'INSERT INTO events(stream,type,version,data,command_id,occurred_at) VALUES(?,?,?,?,?,?)',
  )
  const save = db.prepare(
    'INSERT OR REPLACE INTO command_receipts(command_id,type,outcome,position,result,code,message,received_at) VALUES(?,?,?,?,?,?,?,?)',
  )
  const receipt = db.prepare('SELECT * FROM command_receipts WHERE command_id=?')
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
