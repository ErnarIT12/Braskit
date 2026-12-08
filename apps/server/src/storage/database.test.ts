import { mkdtempSync, rmSync } from 'node:fs'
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
