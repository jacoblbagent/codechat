/**
 * Client side of the host filesystem bridge (see `host-bridge.ts`).
 *
 * When CodeChat is served by its dev server, `/api/host/*` answers for the
 * machine running that server, so a folder there can be opened by path instead
 * of through the browser's picker. Handles below mimic the parts of
 * `FileSystemDirectoryHandle` / `FileSystemFileHandle` the workspace actually
 * uses, which is what lets `Workspace` save through them with no extra code.
 *
 * The bridge only exists while the dev server runs it. `BRIDGE` is folded to
 * `false` by a build, so the bundler drops the fetch, the route string and every
 * caller: a static deploy carries no filesystem code at all, not merely a
 * switched-off button. See scripts/assert-static-clean.mjs, which fails the
 * build if any of it survives.
 */

export interface HostEntry {
  name: string
  path: string
}

export interface HostInfo {
  root: string
  name: string
  home: string
}

export interface HostTree {
  root: string
  name: string
  files: Array<{ path: string; content: string; binary?: boolean }>
  skipped: number
  /** Relative paths of node_modules directories the walk skipped (lazy-load candidates). */
  skippedDirs?: string[]
}

/** A file another app linked to, plus the repository that holds it. */
export interface HostOpen {
  file: string
  root: string
  /** The file's path inside `root`, which is what the workspace and tabs use. */
  path: string
}

const BASE = ((import.meta.env.BASE_URL as string) ?? '/').replace(/\/+$/, '')
/** Build-time flag: true on the dev server, false in anything built for static hosting. */
const BRIDGE = import.meta.env.DEV
const LAST_KEY = 'codechat.host.v1'

async function request<T>(route: string, init?: RequestInit): Promise<T> {
  if (!BRIDGE) throw new Error('Host folders are only available from the dev server')
  const res = await fetch(`${BASE}/api/host/${route}`, init)
  if (!res.ok) {
    let message = res.statusText || `HTTP ${res.status}`
    try {
      const body = (await res.json()) as { error?: string }
      if (body?.error) message = body.error
    } catch {
      /* not JSON — keep the status text */
    }
    throw new Error(message)
  }
  return (await res.json()) as T
}

function post<T>(route: string, body: unknown): Promise<T> {
  return request<T>(route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** Join a host path and a workspace-relative path with single separators. */
export function joinPath(dir: string, rel: string): string {
  const base = dir.replace(/\/+$/, '')
  const tail = rel.replace(/^\/+/, '')
  return tail ? `${base}/${tail}` : base
}

let infoPromise: Promise<HostInfo | null> | null = null

/** The host root, or null when this build has no bridge (static deploy). */
export function hostInfo(): Promise<HostInfo | null> {
  if (!BRIDGE) return Promise.resolve(null)
  if (!infoPromise) {
    infoPromise = request<HostInfo>('info').catch(() => {
      infoPromise = null
      return null
    })
  }
  return infoPromise
}

export async function hostAvailable(): Promise<boolean> {
  return (await hostInfo()) !== null
}

export async function hostList(dir: string): Promise<{ path: string; parent: string | null; entries: HostEntry[] }> {
  return request(`list?path=${encodeURIComponent(dir)}`)
}

/** One request for the whole folder — far quicker than a fetch per file. */
export async function hostTree(dir: string): Promise<HostTree> {
  return request(`tree?path=${encodeURIComponent(dir)}`)
}

export interface HostPaths {
  root: string
  name: string
  files: Array<{ path: string; binary?: boolean }>
  skipped: number
  truncated: boolean
}

/** Path-only listing of a tree (no file reads) — used for node_modules. */
export async function hostPaths(dir: string): Promise<HostPaths> {
  return request(`paths?path=${encodeURIComponent(dir)}`)
}

/**
 * Resolve a file another app linked to into the repository that contains it —
 * one request, because walking up to `.git` in the browser would mean listing
 * every level of the path first.
 */
export async function hostOpenFile(path: string): Promise<HostOpen> {
  return request(`open?path=${encodeURIComponent(path)}`)
}

/** Shared chat sessions blob, synced across origins (Electron, tailnet
 *  browser) through the host file `<root>/.codechat/sessions.json`. */
export async function hostReadSessions(): Promise<unknown> {
  return request<unknown>('sessions')
}

export async function hostWriteSessions(state: unknown): Promise<void> {
  await post('sessions', state)
}

export function lastHostPath(): string {
  try {
    return localStorage.getItem(LAST_KEY) ?? ''
  } catch {
    return ''
  }
}

export function rememberHostPath(path: string): void {
  try {
    if (path) localStorage.setItem(LAST_KEY, path)
  } catch {
    /* private mode — the folder just is not remembered */
  }
}

export function forgetHostPath(): void {
  try {
    localStorage.removeItem(LAST_KEY)
  } catch {
    /* nothing stored */
  }
}

/* ── handles ─────────────────────────────────────────────────── */

interface HostFileHandleLike {
  kind: 'file'
  path: string
  isHostHandle: true
  name: string
  getFile(): Promise<File>
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void>; abort(): Promise<void> }>
  /** Rename within the same folder; the handle keeps working afterwards. */
  move(newName: string): Promise<void>
}

function createHostFileHandle(initialPath: string): HostFileHandleLike {
  // `path` is reassigned by move(); every closure reads the live binding so
  // getFile/createWritable keep targeting the renamed file.
  let path = initialPath
  const parentOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf('/')))
  const toSibling = (newName: string): string => {
    const parent = parentOf(path)
    return parent ? `${parent}/${newName}` : newName
  }
  return {
    kind: 'file',
    get path() {
      return path
    },
    isHostHandle: true,
    get name(): string {
      return path.split('/').pop() || path
    },

    async getFile(): Promise<File> {
      if (!BRIDGE) throw new Error('Host folders are only available from the dev server')
      const res = await fetch(`${BASE}/api/host/read?path=${encodeURIComponent(path)}`)
      if (!res.ok) throw new Error(`Could not read ${path.split('/').pop() || path}`)
      return new File([await res.text()], path.split('/').pop() || path, { type: 'text/plain' })
    },

    /**
     * The editor writes the whole buffer on save, so buffering the chunks and
     * posting them on close is enough — and it keeps a save atomic, one request.
     */
    async createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void>; abort(): Promise<void> }> {
      let buffer = ''
      return {
        write: async (data: string) => {
          buffer += data
        },
        close: async () => {
          await post('write', { path, content: buffer })
        },
        abort: async () => {
          buffer = ''
        },
      }
    },

    /** Rename inside the same folder; closures pick up the new path. */
    async move(newName: string): Promise<void> {
      const to = toSibling(newName)
      await post('rename', { from: path, to })
      path = to
    },
  }
}

interface HostDirectoryHandleLike {
  kind: 'directory'
  path: string
  isHostHandle: true
  name: string
  values(): AsyncGenerator<HostDirectoryHandleLike>
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<HostDirectoryHandleLike>
  getFileHandle(name: string): Promise<HostFileHandleLike>
  removeEntry(name: string): Promise<void>
  /** Rename within the same folder; the handle keeps working afterwards. */
  move(newName: string): Promise<void>
}

function createHostDirectoryHandle(initialPath: string): HostDirectoryHandleLike {
  // `path` is reassigned by move(); every closure reads the live binding.
  let path = initialPath
  const toSibling = (newName: string): string => {
    const cut = path.lastIndexOf('/')
    return cut < 0 ? newName : `${path.slice(0, cut)}/${newName}`
  }
  return {
    kind: 'directory',
    get path() {
      return path
    },
    isHostHandle: true,
    get name(): string {
      return path.split('/').pop() || path
    },

    async *values(): AsyncGenerator<HostDirectoryHandleLike> {
      const { entries } = await hostList(path)
      for (const entry of entries) yield createHostDirectoryHandle(entry.path)
    },

    async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<HostDirectoryHandleLike> {
      const child = joinPath(path, name)
      if (options?.create) await post('mkdir', { path: child })
      return createHostDirectoryHandle(child)
    },

    async getFileHandle(name: string): Promise<HostFileHandleLike> {
      return createHostFileHandle(joinPath(path, name))
    },

    // Only files: the bridge's `delete` route refuses folders, and the workspace
    // never asks it to remove one.
    async removeEntry(name: string): Promise<void> {
      await post('delete', { path: joinPath(path, name) })
    },

    /** Rename inside the same folder; closures pick up the new path. */
    async move(newName: string): Promise<void> {
      const to = toSibling(newName)
      await post('rename', { from: path, to })
      path = to
    },
  }
}

/** A directory handle for a folder on the host. */
export function hostDirectoryHandle(path: string): FileSystemDirectoryHandle {
  return createHostDirectoryHandle(path) as unknown as FileSystemDirectoryHandle
}

/**
 * The host path a directory handle stands for, or '' when it did not come from
 * the bridge (a picked folder, or a static build where none of this exists).
 * A refresh has to tell the two apart: the bridge re-reads over HTTP, a picked
 * folder is walked through its own handle.
 */
export function hostRootOf(handle: FileSystemDirectoryHandle | null): string {
  const h = handle as { isHostHandle?: boolean; path?: string } | null
  return h?.isHostHandle === true && typeof h.path === 'string' ? h.path : ''
}

/** A file handle for a file on the host — saving through it writes to disk. */
export function hostFileHandle(path: string): FileSystemFileHandle {
  return createHostFileHandle(path) as unknown as FileSystemFileHandle
}

/* ── git (dev server only) ─────────────────────────────────────────── */

export interface GitFileEntry {
  /** Path relative to the repository toplevel, posix separators. */
  path: string
  /** Pre-rename path for renames. */
  origPath?: string
  /** Single-letter git status: A M D R U ('U' is untracked here). */
  status: string
  added: number
  removed: number
}

export interface GitStatus {
  repo: boolean
  /** Repository toplevel (absolute, as git reports it). */
  root?: string
  branch?: string
  upstream?: string
  ahead?: number
  behind?: number
  staged?: GitFileEntry[]
  unstaged?: GitFileEntry[]
  untracked?: GitFileEntry[]
}

export interface GitCommitEntry {
  id: string
  subject: string
  at: number
}

/** The repository containing `dir`, with branch and staged/unstaged/untracked files. */
export function gitStatus(dir: string): Promise<GitStatus> {
  return request<GitStatus>(`git-status?path=${encodeURIComponent(dir)}`)
}

/** The two sides of a diff: staged = HEAD vs index, otherwise index vs worktree. */
export function gitFileDiff(
  dir: string,
  file: string,
  staged: boolean,
  origPath?: string,
): Promise<{ binary: boolean; original: string; modified: string }> {
  const orig = origPath ? `&orig=${encodeURIComponent(origPath)}` : ''
  return request(`git-file?path=${encodeURIComponent(dir)}&file=${encodeURIComponent(file)}&staged=${staged ? '1' : '0'}${orig}`)
}

export function gitLog(dir: string, limit = 30): Promise<{ commits: GitCommitEntry[] }> {
  return request(`git-log?path=${encodeURIComponent(dir)}&limit=${limit}`)
}

/** Stage one file (repo-relative), or everything when `file` is omitted. */
export function gitStage(dir: string, file?: string): Promise<{ ok: true }> {
  return post('git-stage', { path: dir, file })
}

export function gitUnstage(dir: string, file?: string): Promise<{ ok: true }> {
  return post('git-unstage', { path: dir, file })
}

/** Restore a tracked file's worktree content from the index. */
export function gitDiscard(dir: string, file: string): Promise<{ ok: true }> {
  return post('git-discard', { path: dir, file })
}

export function gitCommit(dir: string, message: string): Promise<{ ok: true; output: string }> {
  return post('git-commit', { path: dir, message })
}

/** Read one file from the host as text (used to sync buffers after a git restore). */
export async function hostReadFile(path: string): Promise<string> {
  if (!BRIDGE) throw new Error('Host folders are only available from the dev server')
  const res = await fetch(`${BASE}/api/host/read?path=${encodeURIComponent(path)}`)
  if (!res.ok) throw new Error(res.statusText || `HTTP ${res.status}`)
  return res.text()
}
