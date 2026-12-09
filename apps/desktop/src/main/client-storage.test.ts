import { mkdir, mkdtemp, rm, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, test, expect, vi } from 'vitest'
import { createFileStorage } from './client-storage.ts'

// Every function still does the real work, so that a test can make a single call fail or wait.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    mkdir: vi.fn(actual.mkdir),
    rename: vi.fn(actual.rename),
    writeFile: vi.fn(actual.writeFile),
  }
})

let dir: string
beforeEach(async () => {
  // Back to doing the real work, with no calls counted.
  for (const mock of [mkdir, rename, writeFile]) vi.mocked(mock).mockReset()
  dir = await mkdtemp(join(tmpdir(), 'braskit-client-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))
test('orders writes and flushes all keys', async () => {
  const store = createFileStorage(dir)
  expect(await store.get('first')).toEqual({ kind: 'missing' })
  const writes = [store.set('first', 1), store.set('first', 2), store.set('second', [3])]
  await store.flush()
  expect((await readdir(dir)).sort()).toEqual(['first.json', 'second.json'])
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

test('keeps the last write of a key when an earlier one is much larger', async () => {
  const { writeFile: realWriteFile } =
    await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  const store = createFileStorage(dir)
  const gate = Promise.withResolvers<void>()
  // The large write is slow. Unordered, the small one would finish first and be overwritten.
  vi.mocked(writeFile).mockImplementation(async (file, data, ...rest) => {
    if (typeof data === 'string' && data.length > 1_000_000) await gate.promise
    return realWriteFile(file, data, ...rest)
  })
  const writes = [store.set('queued', 'x'.repeat(2_000_000)), store.set('queued', 'small')]
  // A turn of the event loop, not a delay: the second write has not started if it is queued.
  await new Promise((done) => setImmediate(done))
  expect(mkdir).toHaveBeenCalledTimes(1)
  gate.resolve()
  await store.flush()
  await Promise.all(writes)
  expect(await store.get('queued')).toEqual({ kind: 'value', value: 'small' })
})

test('measures the size of a value in bytes, not characters', async () => {
  const store = createFileStorage(dir)
  // Two bytes each in UTF-8: 2.2 MB against the 2 MiB limit, but only 1.1 million characters.
  await expect(store.set('wide', '\u0430'.repeat(1_100_000))).rejects.toThrow()
  await expect(store.set('wide', '\u0430'.repeat(1_000_000))).resolves.toBeUndefined()
  expect(await readdir(dir)).toEqual(['wide.json'])
})

test('a failed write does not stop the next write of the same key', async () => {
  const store = createFileStorage(dir)
  vi.mocked(writeFile).mockRejectedValueOnce(new Error('disk full'))
  const failed = store.set('state', 1)
  const next = store.set('state', 2)
  await expect(failed).rejects.toThrow('disk full')
  await expect(next).resolves.toBeUndefined()
  expect(await store.get('state')).toEqual({ kind: 'value', value: 2 })
  expect(await readdir(dir)).toEqual(['state.json'])
})

test('flush also waits for a write queued while it is waiting', async () => {
  const { writeFile: realWriteFile } =
    await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  const store = createFileStorage(dir)
  const gate = Promise.withResolvers<void>()
  let late: Promise<void> | undefined
  // The first write queues another one, as a page does when it is closing.
  vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
    late = store.set('late', 2)
    return realWriteFile(...args)
  })
  // The late write is held back until the test has looked at the flush.
  vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
    await gate.promise
    return realWriteFile(...args)
  })
  const first = store.set('first', 1)
  let flushed = false
  const flushing = store.flush().then(() => {
    flushed = true
  })
  await first
  // A turn of the event loop, not a delay: everything that could settle by now has.
  await new Promise((done) => setImmediate(done))
  expect(flushed).toBe(false)
  gate.resolve()
  await flushing
  expect((await readdir(dir)).sort()).toEqual(['first.json', 'late.json'])
  await late
})

test.runIf(process.platform !== 'win32')('creates the folder for its owner only', async () => {
  const folder = join(dir, 'client-state')
  await createFileStorage(folder).set('state', 1)
  expect((await stat(folder)).mode & 0o777).toBe(0o700)
})

// Windows refuses a rename while another program, such as a scanner, holds the file open.
test.runIf(process.platform === 'win32')(
  'retries renaming a corrupt file that is busy',
  async () => {
    const store = createFileStorage(dir)
    await writeFile(join(dir, 'state.json'), '{')
    vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    expect(await store.get('state')).toEqual({ kind: 'corrupt' })
    expect(await readdir(dir)).toEqual([expect.stringMatching(/^state\.corrupt-\d+\.json$/)])
  },
)
