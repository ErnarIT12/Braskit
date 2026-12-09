import { ClientStorageKey, type StorageRead } from '@braskit/contracts'
import type { ClientStorage } from '@braskit/workbench'

const STORE = 'kv'

function request<T>(source: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    source.onsuccess = () => resolve(source.result)
    source.onerror = () => reject(source.error ?? new Error('IndexedDB request failed'))
  })
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB write failed'))
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB write aborted'))
  })
}

function openDatabase(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  const opening = factory.open(name, 1)
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore(STORE)
  }
  return request(opening)
}

function checkKey(key: string): void {
  if (!ClientStorageKey.safeParse(key).success) throw new Error('Invalid storage key: ' + key)
}

export type IndexedDbStorage = ClientStorage & {
  /** Closes the connection; a later call opens a new one. */
  close(): Promise<void>
}

/** Client state of the browser version, one value per key in the `kv` object store. */
export function createIndexedDbStorage(
  options: { dbName?: string; indexedDB?: IDBFactory } = {},
): IndexedDbStorage {
  const { dbName = 'braskit', indexedDB = globalThis.indexedDB } = options
  let database: Promise<IDBDatabase> | undefined
  // A failed open is not kept, so that the next call tries again. Neither is a connection that
  // is gone: the browser may close it, and another tab that upgrades the database needs it shut.
  function open(): Promise<IDBDatabase> {
    if (!database) {
      const opening: Promise<IDBDatabase> = Promise.resolve()
        .then(() => openDatabase(indexedDB, dbName))
        .then((db) => {
          const forget = () => {
            if (database === opening) database = undefined
          }
          db.onversionchange = () => {
            db.close()
            forget()
          }
          db.onclose = forget
          return db
        })
        .catch((error: unknown) => {
          if (database === opening) database = undefined
          throw error
        })
      database = opening
    }
    return database
  }
  return {
    async get(key): Promise<StorageRead> {
      checkKey(key)
      const db = await open()
      const stored: unknown = await request(db.transaction(STORE).objectStore(STORE).get(key))
      // The value sits in a wrapper, so that a stored undefined still differs from no entry.
      if (typeof stored !== 'object' || stored === null || !('value' in stored))
        return { kind: 'missing' }
      return { kind: 'value', value: stored.value }
    },
    async set(key, value) {
      checkKey(key)
      const db = await open()
      const transaction = db.transaction(STORE, 'readwrite')
      transaction.objectStore(STORE).put({ value }, key)
      await transactionDone(transaction)
    },
    async close() {
      const closing = database
      database = undefined
      // Writes that were already started finish before the connection goes away.
      if (closing) (await closing.catch(() => undefined))?.close()
    },
  }
}
