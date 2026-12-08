import { openStateDatabase, StateLockedError } from '../../src/storage/database.ts'
const file = process.argv[2]
if (!file) throw Error('Expected a state database path')
try {
  openStateDatabase(file, { busyTimeoutMs: 100 }).close()
} catch (error) {
  if (!(error instanceof StateLockedError) || error.code !== 'STATE_LOCKED') throw error
  process.stderr.write(error.message + '\n')
  process.exitCode = 3
}
