import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openStateDatabase, type StateDatabase } from './database.ts'

let state: StateDatabase | undefined
let dir: string
afterEach(() => {
  state?.close()
  state = undefined
  rmSync(dir, { recursive: true, force: true })
})
it('opens a WAL database in a Unicode path and records the owner', () => {
  dir = mkdtempSync(join(tmpdir(), 'braskit \u0434 '))
  state = openStateDatabase(join(dir, 'state.sqlite'), { clock: { now: () => 123.5 } })
  expect(state.db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal')
  expect(state.db.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1)
  expect(state.db.prepare('SELECT pid, started_at FROM server_instance').get()).toEqual({
    pid: process.pid,
    started_at: 123,
  })
})
it('creates core tables and lookup indexes', () => {
  dir = mkdtempSync(join(tmpdir(), 'braskit-'))
  state = openStateDatabase(join(dir, 'state.sqlite'))
  const names = state.db
    .prepare('SELECT name FROM sqlite_schema')
    .all()
    .map((row) => row.name)
  expect(names).toEqual(
    expect.arrayContaining([
      'events',
      'events_stream',
      'command_receipts',
      'outbox',
      'outbox_due',
      'outbox_lane',
      'projection_rows',
      'schema_migrations',
      'server_instance',
    ]),
  )
})

it('allows closing the database twice', () => {
  dir = mkdtempSync(join(tmpdir(), 'braskit-'))
  state = openStateDatabase(join(dir, 'state.sqlite'))
  const connection = state
  connection.close()
  state = undefined
  expect(connection.db.isOpen).toBe(false)
  expect(() => connection.close()).not.toThrow()
})

it('keeps the WAL index in memory across opens', () => {
  dir = mkdtempSync(join(tmpdir(), 'braskit-'))
  const file = join(dir, 'state.sqlite')
  state = openStateDatabase(file)
  state.close()
  state = openStateDatabase(file)
  expect(state.db.prepare('PRAGMA locking_mode').get()?.locking_mode).toBe('exclusive')
  expect(existsSync(file + '-shm')).toBe(false)
})
