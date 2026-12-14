
import { DB_NAME, DB_VERSION, STORE, WORKSPACE_KEY } from './constants'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB is unavailable'))
    request.onblocked = () => reject(new Error('IndexedDB is blocked'))
  })
}

async function withStore<ResultType>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest,
): Promise<ResultType> {
  const database = await openDb()
  try {
    return await new Promise<ResultType>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode)
      const request = operation(transaction.objectStore(STORE))
      request.onsuccess = () => resolve(request.result as ResultType)
      request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
    })
  } finally {
    database.close()
  }
}

export async function saveLastWorkspace(handles: FileSystemDirectoryHandle[]): Promise<void> {
  try {
    await withStore('readwrite', (store) => store.put(handles, WORKSPACE_KEY))
  } catch {
  }
}

export async function loadLastWorkspace(): Promise<FileSystemDirectoryHandle[] | null> {
  try {
    const value = await withStore<unknown>('readonly', (store) => store.get(WORKSPACE_KEY))
    if (Array.isArray(value)) return value.filter(isDirectoryHandle)
    if (isDirectoryHandle(value)) return [value]
    return null
  } catch {
    return null
  }
}

export async function clearLastWorkspace(): Promise<void> {
  try {
    await withStore('readwrite', (store) => store.delete(WORKSPACE_KEY))
  } catch {
  }
}

function isDirectoryHandle(value: unknown): value is FileSystemDirectoryHandle {
  return (
    !!value &&
    typeof value === 'object' &&
    (value as { kind?: unknown }).kind === 'directory' &&
    typeof (value as { name?: unknown }).name === 'string'
  )
}
