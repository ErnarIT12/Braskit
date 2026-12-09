import { IDBFactory } from 'fake-indexeddb'
import { expect, test } from 'vitest'
import { createIndexedDbStorage } from './indexeddb.ts'

test('reads back what was written', async () => {
  const storage = createIndexedDbStorage({ indexedDB: new IDBFactory() })
  await storage.set('settings', { theme: 'dark', nested: [1, 2] })
  expect(await storage.get('settings')).toEqual({
    kind: 'value',
    value: { theme: 'dark', nested: [1, 2] },
  })
})

test('reports a key that was never written as missing', async () => {
  const storage = createIndexedDbStorage({ indexedDB: new IDBFactory() })
  expect(await storage.get('layout.main')).toEqual({ kind: 'missing' })
})

test('overwrites an earlier value', async () => {
  const storage = createIndexedDbStorage({ indexedDB: new IDBFactory() })
  await storage.set('settings', { theme: 'dark' })
  await storage.set('settings', { theme: 'light' })
  expect(await storage.get('settings')).toEqual({ kind: 'value', value: { theme: 'light' } })
})

test('keeps keys apart', async () => {
  const storage = createIndexedDbStorage({ indexedDB: new IDBFactory() })
  await storage.set('a', 1)
  await storage.set('b', 2)
  expect(await storage.get('a')).toEqual({ kind: 'value', value: 1 })
  expect(await storage.get('b')).toEqual({ kind: 'value', value: 2 })
})

test('a later storage on the same database sees earlier writes', async () => {
  const indexedDB = new IDBFactory()
  await createIndexedDbStorage({ indexedDB }).set('presets', [])
  expect(await createIndexedDbStorage({ indexedDB }).get('presets')).toEqual({
    kind: 'value',
    value: [],
  })
})

test('keeps separate databases apart', async () => {
  const indexedDB = new IDBFactory()
  await createIndexedDbStorage({ indexedDB, dbName: 'one' }).set('k', 1)
  expect(await createIndexedDbStorage({ indexedDB, dbName: 'two' }).get('k')).toEqual({
    kind: 'missing',
  })
})

test('refuses a key that the desktop storage would refuse', async () => {
  const storage = createIndexedDbStorage({ indexedDB: new IDBFactory() })
  await expect(storage.set('../x', 1)).rejects.toThrow('Invalid storage key')
  await expect(storage.get('../x')).rejects.toThrow('Invalid storage key')
})

test('reports a database that cannot be opened and tries again afterwards', async () => {
  const real = new IDBFactory()
  let failing = true
  const indexedDB = {
    open(name: string, version?: number) {
      if (failing) throw new Error('blocked')
      return real.open(name, version)
    },
  } as unknown as IDBFactory
  const storage = createIndexedDbStorage({ indexedDB })
  await expect(storage.get('k')).rejects.toThrow('blocked')
  failing = false
  await storage.set('k', 1)
  expect(await storage.get('k')).toEqual({ kind: 'value', value: 1 })
})
