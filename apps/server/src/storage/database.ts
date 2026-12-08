import { DatabaseSync } from 'node:sqlite'
import type { Clock } from '@braskit/contracts'

export class StateLockedError extends Error {
  readonly code = 'STATE_LOCKED'
  constructor(file: string) {
    super(`Another Braskit server is using ${file}`)
  }
}
export type StateDatabase = { db: DatabaseSync; file: string; close(): void }
function locked(error: unknown) {
  if (typeof error !== 'object' || error === null) return false
  if ('errcode' in error && typeof error.errcode === 'number')
    return [5, 6].includes(error.errcode & 255)
  if (
    'code' in error &&
    typeof error.code === 'string' &&
    /^SQLITE_(BUSY|LOCKED)(_|$)/.test(error.code)
  )
    return true
  return ['errstr', 'message'].some((key) =>
    /database (?:table |schema |is )?locked|database is busy/i.test(
      String(Reflect.get(error, key)),
    ),
  )
}
export function openStateDatabase(
  file: string,
  options: { busyTimeoutMs?: number; migrationsDir?: URL; clock?: Clock } = {},
): StateDatabase {
  const clock: Clock = options.clock ?? { now: () => Date.now() }
  let db: DatabaseSync | undefined
  try {
    const connection = new DatabaseSync(file, { timeout: options.busyTimeoutMs ?? 1000 })
    db = connection
    db.exec(
      'PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON',
    )
    db.exec(
      'CREATE TABLE IF NOT EXISTS server_instance(id INTEGER PRIMARY KEY CHECK(id = 1), pid INTEGER NOT NULL, started_at INTEGER NOT NULL)',
    )
    db.prepare('INSERT OR REPLACE INTO server_instance VALUES(1,?,?)').run(
      process.pid,
      Math.trunc(clock.now()),
    )
    return {
      db,
      file,
      close: () => {
        if (connection.isOpen) connection.close()
      },
    }
  } catch (error) {
    if (db?.isOpen) db.close()
    if (locked(error)) throw new StateLockedError(file)
    throw error
  }
}
