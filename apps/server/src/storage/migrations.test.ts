import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, afterEach, expect, it } from 'vitest'
import { loadMigrations, migrate } from './migrations.ts'
let dir: string
let db: DatabaseSync
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'braskit-'))
  db = new DatabaseSync(join(dir, 'state.sqlite'))
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})
function write(name: string, sql = 'SELECT 1;') {
  writeFileSync(join(dir, name), sql)
}
function load() {
  return loadMigrations(pathToFileURL(dir))
}
function run() {
  return migrate(db, load(), () => 123)
}
it('applies versions once and normalizes line endings', () => {
  write('0001_one.sql', 'SELECT 1;\r\n')
  write('0002_two.sql')
  expect(run().applied).toEqual([1, 2])
  write('0001_one.sql', 'SELECT 1;\n')
  expect(run().applied).toEqual([])
  write('0001_one.sql')
  expect(run).toThrow('Migration 0001_one was modified after it was applied')
})
it.each(['0003_three.sql', '0001_other.sql', '1_core.sql', '0002_two.SQL'])(
  'rejects %s',
  (name) => {
    write('0001_one.sql')
    write(name)
    expect(load).toThrow()
  },
)
it('rejects future versions', () => {
  run()
  db.exec("INSERT INTO schema_migrations VALUES(99,'future','x',0)")
  expect(run).toThrow('State database was created by a newer Braskit (version 99)')
})
it('rolls back the failing migration', () => {
  write('0001_one.sql')
  write('0002_two.sql', 'CREATE TABLE partial(x); INVALID;')
  expect(run).toThrow()
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='partial'").all()).toEqual([])
  expect(db.prepare('SELECT version FROM schema_migrations').all()).toEqual([{ version: 1 }])
})

it('preserves the constraint error when SQLite rolls back the migration', () => {
  write(
    '0001_one.sql',
    'CREATE TABLE items(id TEXT UNIQUE); INSERT OR ROLLBACK INTO items VALUES (1),(1)',
  )
  expect(run).toThrow(/UNIQUE constraint failed/)
  expect(db.prepare('SELECT version FROM schema_migrations').all()).toEqual([])
})
