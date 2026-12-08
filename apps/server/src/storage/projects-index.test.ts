import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openStateDatabase, type StateDatabase } from './database.ts'
import { createSqliteStorage } from './sqlite-storage.ts'

const INDEX = 'projection_rows_projects_path_key'
let dir: string
let state: StateDatabase
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'braskit-'))
  state = openStateDatabase(join(dir, 'state.sqlite'))
})
afterEach(() => {
  state.close()
  rmSync(dir, { recursive: true, force: true })
})
function upsert(id: string, collection: string) {
  return { op: 'upsert' as const, collection, entity: { id, pathKey: 'c:\\work' } }
}

test('allows one project for each path key', () => {
  const storage = createSqliteStorage(state.db)
  storage.applyOps([upsert('first', 'projects')])
  storage.applyOps([upsert('first', 'projects')])
  expect(() => storage.applyOps([upsert('second', 'projects')])).toThrow(/UNIQUE constraint failed/)
  expect(storage.list('projects').map((project) => project.id)).toEqual(['first'])
})

test('leaves other collections free to repeat a path key', () => {
  const storage = createSqliteStorage(state.db)
  storage.applyOps([upsert('first', 'worktrees'), upsert('second', 'worktrees')])
  expect(storage.list('worktrees')).toHaveLength(2)
})

test('looks a project up by its path key through the index', () => {
  const storage = createSqliteStorage(state.db)
  // The statement the storage prepares, so that the plan is the one used in production.
  const prepare = vi.spyOn(state.db, 'prepare')
  storage.findOne('projects', 'pathKey', 'c:\\work')
  const sql = prepare.mock.calls.at(-1)?.[0]
  prepare.mockRestore()
  const plan = state.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('c:\\work')
  expect(plan.map((step) => step.detail).join('\n')).toContain(INDEX)
})
