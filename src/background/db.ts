// IndexedDB 封装：待传队列持久化（防浏览器重启/崩溃丢数据）

const DB_NAME = 'zngh-scraper'
const DB_VERSION = 1

export const STORES = {
  CAPTURES: 'captures',
  LOGS: 'logs',
  FILES: 'files',
} as const

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORES.CAPTURES)) {
        db.createObjectStore(STORES.CAPTURES, { keyPath: 'recordId' })
      }
      if (!db.objectStoreNames.contains(STORES.LOGS)) {
        db.createObjectStore(STORES.LOGS, { keyPath: 'logId' })
      }
      if (!db.objectStoreNames.contains(STORES.FILES)) {
        db.createObjectStore(STORES.FILES, { keyPath: 'fileId' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}

function store(db: IDBDatabase, name: string, mode: IDBTransactionMode) {
  return db.transaction(name, mode).objectStore(name)
}

export async function dbPut<T>(name: string, value: T): Promise<void> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const req = store(db, name, 'readwrite').put(value)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
  })
}

export async function dbDelete(name: string, key: string): Promise<void> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const req = store(db, name, 'readwrite').delete(key)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
  })
}

export async function dbAll<T>(name: string): Promise<T[]> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const req = store(db, name, 'readonly').getAll()
    req.onsuccess = () => resolve(req.result as T[])
    req.onerror = () => reject(req.error)
  })
}
