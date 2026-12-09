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

/** A factory that remembers every connection it opened, and counts the openings. */
function watchedFactory() {
  const real = new IDBFactory()
  const connections: IDBDatabase[] = []
  const opens: number[] = []
  const factory = {
    open(name: string, version?: number) {
      opens.push(1)
      const request = real.open(name, version)
      request.addEventListener('success', () => connections.push(request.result))
      return request
    },
  } as unknown as IDBFactory
  return { real, factory, connections, opens }
}

/** Opens a newer version of the database, as another tab would; rejects if it is held up. */
function upgrade(real: IDBFactory, name = 'braskit'): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = real.open(name, 2)
    request.onblocked = () => reject(new Error('The upgrade is blocked by an open connection'))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

test('closing releases the connection, so another tab can upgrade the database', async () => {
  const { real, factory } = watchedFactory()
  const storage = createIndexedDbStorage({ indexedDB: factory })
  await storage.set('k', 1)
  await storage.close()
  const upgraded = await upgrade(real)
  upgraded.close()
})

test('closing waits for the connection that is still opening', async () => {
  const { real, factory } = watchedFactory()
  const storage = createIndexedDbStorage({ indexedDB: factory })
  const pending = storage.get('k')
  await storage.close()
  await pending
  const upgraded = await upgrade(real)
  upgraded.close()
})

test('the storage opens a new connection after it has been closed', async () => {
  const { factory, connections } = watchedFactory()
  const storage = createIndexedDbStorage({ indexedDB: factory })
  await storage.set('k', 1)
  await storage.close()
  expect(await storage.get('k')).toEqual({ kind: 'value', value: 1 })
  expect(connections).toHaveLength(2)
})

test('an upgrade from another tab is not held up by an open connection', async () => {
  const { real, factory, opens } = watchedFactory()
  const storage = createIndexedDbStorage({ indexedDB: factory })
  await storage.set('k', 1)
  const upgraded = await upgrade(real)
  upgraded.close()
  expect(opens).toHaveLength(1)
  // The connection that was given up is not used again: the storage asks for a new one. The
  // database has moved on to a version this one does not know, so that fails, but it is tried.
  await expect(storage.get('k')).rejects.toThrow()
  expect(opens).toHaveLength(2)
})

test('a connection that the browser closed is not used again', async () => {
  const { factory, connections } = watchedFactory()
  const storage = createIndexedDbStorage({ indexedDB: factory })
  await storage.set('k', 1)
  // What a browser does when it closes a connection on its own, such as when the profile is deleted.
  const [first] = connections
  first!.onclose?.call(first!, new Event('close'))
  expect(await storage.get('k')).toEqual({ kind: 'value', value: 1 })
  expect(connections).toHaveLength(2)
})
