import type { DatabaseSync } from 'node:sqlite'
import type { CoreStorage } from '@braskit/core'
type Journal = Pick<
  CoreStorage,
  'transaction' | 'appendEvents' | 'position' | 'saveReceipt' | 'findReceipt'
>
function encode(value: unknown) {
  return JSON.stringify(value) ?? 'null'
}
export function createSqliteStorage(db: DatabaseSync): Journal {
  const position = db.prepare('SELECT coalesce(max(position),0) AS position FROM events')
  const append = db.prepare(
    'INSERT INTO events(stream,type,version,data,command_id,occurred_at) VALUES(?,?,?,?,?,?)',
  )
  const save = db.prepare(
    'INSERT OR REPLACE INTO command_receipts(command_id,type,outcome,position,result,code,message,received_at) VALUES(?,?,?,?,?,?,?,?)',
  )
  const receipt = db.prepare('SELECT * FROM command_receipts WHERE command_id=?')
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
