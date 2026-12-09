import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ClientStorageKey, type StorageRead } from '@braskit/contracts'
export type FileStorage = {
  get(key: string): Promise<StorageRead>
  set(key: string, value: unknown): Promise<void>
  flush(): Promise<void>
}
let sequence = 0
// Windows refuses a rename while another program, such as a virus scanner, has the file open.
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      if (
        process.platform !== 'win32' ||
        attempt >= 5 ||
        !(
          error instanceof Error &&
          'code' in error &&
          ['EPERM', 'EACCES', 'EBUSY'].includes(String(error.code))
        )
      )
        throw error
      await delay(20 * (attempt + 1))
    }
  }
}
export function createFileStorage(dir: string): FileStorage {
  const pending = new Map<string, Promise<void>>()
  async function enqueue<T>(key: string, action: () => Promise<T>): Promise<T> {
    ClientStorageKey.parse(key)
    const result = (pending.get(key) ?? Promise.resolve()).then(action)
    const tail = result.then(
      () => {},
      () => {},
    )
    pending.set(key, tail)
    try {
      return await result
    } finally {
      if (pending.get(key) === tail) pending.delete(key)
    }
  }
  return {
    get: (key) =>
      enqueue<StorageRead>(key, async () => {
        const file = join(dir, key + '.json')
        let raw: string
        try {
          raw = await readFile(file, 'utf8')
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
            return { kind: 'missing' }
          throw error
        }
        try {
          return { kind: 'value', value: JSON.parse(raw) }
        } catch {
          await renameWithRetry(file, join(dir, key + '.corrupt-' + Date.now() + '.json'))
          return { kind: 'corrupt' }
        }
      }),
    async set(key, value) {
      const raw = JSON.stringify(value)
      if (raw === undefined || Buffer.byteLength(raw) > 2 * 1024 * 1024)
        throw Error('Invalid storage value')
      await enqueue(key, async () => {
        // Owner only, as the files in it. On Windows the folder inherits the access of the profile.
        await mkdir(dir, { recursive: true, mode: 0o700 })
        const file = join(dir, key + '.json'),
          tmp = file + '.' + process.pid + '-' + sequence++ + '.tmp'
        try {
          await writeFile(tmp, raw, { flag: 'wx', mode: 0o600 })
          await renameWithRetry(tmp, file)
        } finally {
          await rm(tmp, { force: true })
        }
      })
    },
    async flush() {
      // A write queued in the meantime, such as one from a page that is closing, counts too.
      while (pending.size > 0) await Promise.all(pending.values())
    },
  }
}
