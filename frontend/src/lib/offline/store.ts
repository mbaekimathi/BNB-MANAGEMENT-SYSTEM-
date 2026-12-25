/** Minimal promise wrapper over IndexedDB — the offline layer's persistence.
 *  Three stores: `gets` holds cached GET responses (keyed by
 *  `userId|url|params`), `outbox` holds writes made while offline until they
 *  replay, `meta` holds small bookkeeping values (per-scope write stamps that
 *  invalidate cached reads older than the write). Every helper degrades to a
 *  no-op when IndexedDB is unavailable (private browsing, blocked storage) so
 *  the app keeps working online. */

const DB_NAME = 'haven-offline'
const DB_VERSION = 2
export const GET_STORE = 'gets'
export const OUTBOX_STORE = 'outbox'
export const META_STORE = 'meta'

let dbPromise: Promise<IDBDatabase | null> | null = null

function openDb(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(GET_STORE)) db.createObjectStore(GET_STORE)
        if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE)
        if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
          const s = db.createObjectStore(OUTBOX_STORE, { keyPath: 'id', autoIncrement: true })
          s.createIndex('at', 'at')
        }
      }
      req.onsuccess = () => {
        req.result.onversionchange = () => req.result.close()
        resolve(req.result)
      }
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return dbPromise
}

async function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  const db = await openDb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const req = run(db.transaction(store, mode).objectStore(store))
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

export const idb = {
  get<T>(store: string, key: IDBValidKey): Promise<T | null> {
    return tx<T>(store, 'readonly', (s) => s.get(key) as IDBRequest<T>)
  },
  /** Resolves the entry's key — auto-increment stores hand back the new id. */
  put(store: string, value: unknown, key?: IDBValidKey): Promise<IDBValidKey | null> {
    return tx(store, 'readwrite', (s) => (key === undefined ? s.put(value) : s.put(value, key)))
  },
  async del(store: string, key: IDBValidKey): Promise<void> {
    await tx(store, 'readwrite', (s) => s.delete(key))
  },
  all<T>(store: string): Promise<T[] | null> {
    return tx<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>)
  },
  count(store: string): Promise<number | null> {
    return tx<number>(store, 'readonly', (s) => s.count())
  },
  /** All keys of a store — the read-cache trim walks them for LRU eviction. */
  keys(store: string): Promise<IDBValidKey[] | null> {
    return tx<IDBValidKey[]>(store, 'readonly', (s) => s.getAllKeys() as IDBRequest<IDBValidKey[]>)
  },
}
