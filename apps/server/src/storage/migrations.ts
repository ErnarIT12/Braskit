import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
export type Migration = { version: number; name: string; sql: string; checksum: string }
export function loadMigrations(dir: URL): Migration[] {
  return readdirSync(dir)
    .filter((file) => /\.sql$/i.test(file))
    .sort()
    .map((file, i) => {
      if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(file)) throw Error(`Invalid migration filename: ${file}`)
      const version = Number(file.slice(0, 4))
      if (version !== i + 1) throw Error(`Expected migration version ${i + 1}, found ${file}`)
      const sql = readFileSync(join(fileURLToPath(dir), file), 'utf8').replaceAll('\r\n', '\n')
      return {
        version,
        name: file.slice(0, -4),
        sql,
        checksum: createHash('sha256').update(sql).digest('hex'),
      }
    })
}
export function migrate(
  db: DatabaseSync,
  migrations: readonly Migration[],
  now: () => number,
): { applied: number[] } {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,checksum TEXT NOT NULL,applied_at INTEGER NOT NULL)',
  )
  const existing = new Set<number>()
  for (const row of db
    .prepare('SELECT version,checksum FROM schema_migrations ORDER BY version DESC')
    .all()) {
    const version = Number(row.version)
    const migration = migrations.find((m) => m.version === version)
    if (!migration)
      throw Error(`State database was created by a newer Braskit (version ${version})`)
    if (row.checksum !== migration.checksum)
      throw Error(`Migration ${migration.name} was modified after it was applied`)
    existing.add(version)
  }
  const applied: number[] = []
  const record = db.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)')
  for (const m of migrations) {
    if (existing.has(m.version)) continue
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(m.sql)
      record.run(m.version, m.name, m.checksum, Math.trunc(now()))
      db.exec('COMMIT')
      applied.push(m.version)
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
  }
  return { applied }
}
