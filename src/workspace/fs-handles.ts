/**
 * Persistence for the folders the IDE last had open.
 *
 * A `FileSystemDirectoryHandle` is structured-cloneable, which is exactly what
 * IndexedDB stores — and exactly what `localStorage` cannot (it is string-only).
 * Keeping the handle there means folders the user opened are still known to the
 * next page load: a reload, a Vite HMR reload while this app is being built, or
 * a fresh `dist` build served from the same origin.
 *
 * The handles coming back are not the same thing as the browser letting us *read*
 * it again. Permission is owned by the browser and checked separately with
 * `queryPermission` / `requestPermission` (see `directoryPermission` and
 * `requestDirectoryPermission` in `workspace.ts`): granted handles reopen silently, ones that
 * slipped back to `prompt` needs a click, and a refused one is forgotten.
 *
 * Nothing here is required for the app to work — every failure is swallowed and
 * reported as "no remembered folder", because the demo workspace is always a
 * valid fallback and a private-mode browser merely means no memory.
 */

const DB_NAME = 'codechat.fs'
const DB_VERSION = 1
const STORE = 'handles'
const WORKSPACE_KEY = 'lastWorkspace'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB is unavailable'))
    req.onblocked = () => reject(new Error('IndexedDB is blocked'))
  })
}

/** One request against the store, with the connection closed behind it. */
async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest,
): Promise<T> {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const req = run(tx.objectStore(STORE))
      req.onsuccess = () => resolve(req.result as T)
      req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'))
    })
  } finally {
    db.close()
  }
}

/** Remember the folders, so the next load can offer them back. */
export async function saveLastWorkspace(handles: FileSystemDirectoryHandle[]): Promise<void> {
  try {
    await withStore('readwrite', (store) => store.put(handles, WORKSPACE_KEY))
  } catch {
    /* private mode, quota, or a browser that will not clone the handles */
  }
}

/**
 * The remembered folders, or null when there is none (or it cannot be read).
 * Both the current array shape and the legacy single-handle entry are read, so
 * workspaces saved before multi-root keep opening.
 */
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

/** Forget it — used when every folder is gone or refused. */
export async function clearLastWorkspace(): Promise<void> {
  try {
    await withStore('readwrite', (store) => store.delete(WORKSPACE_KEY))
  } catch {
    /* nothing to do: the entry was already unreachable */
  }
}

/**
 * A stored value is only a directory handle if it survived the structured clone
 * with its kind intact. An older or hand-written entry that did not is ignored.
 */
function isDirectoryHandle(value: unknown): value is FileSystemDirectoryHandle {
  return (
    !!value &&
    typeof value === 'object' &&
    (value as { kind?: unknown }).kind === 'directory' &&
    typeof (value as { name?: unknown }).name === 'string'
  )
}
