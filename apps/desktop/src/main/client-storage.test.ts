import { mkdtemp, rm, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, test, expect } from 'vitest'
import { createFileStorage } from './client-storage.ts'
let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'braskit-client-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))
test('orders writes and flushes all keys', async () => {
  const store = createFileStorage(dir)
  expect(await store.get('first')).toEqual({ kind: 'missing' })
  const writes = [store.set('first', 1), store.set('first', 2), store.set('second', [3])]
  await store.flush()
  expect(await readdir(dir)).toEqual(['first.json', 'second.json'])
  expect(await store.get('first')).toEqual({ kind: 'value', value: 2 })
  expect(await store.get('second')).toEqual({ kind: 'value', value: [3] })
  await Promise.all(writes)
})
test('rejects invalid writes and preserves corrupt files', async () => {
  const store = createFileStorage(dir)
  await expect(store.set('../x', 1)).rejects.toThrow()
  await expect(store.set('large', 'x'.repeat(3 * 1024 * 1024))).rejects.toThrow()
  await writeFile(join(dir, 'state.json'), '{')
  expect(await store.get('state')).toEqual({ kind: 'corrupt' })
  expect(await readdir(dir)).toEqual([expect.stringMatching(/^state\.corrupt-\d+\.json$/)])
})
