/**
 * Workspace layer.
 *
 * Two modes:
 *  - demo: an in-memory starter project — see `demo.ts`, which carries a React
 *          Kanban board as text (always available)
 *  - real: a local directory opened via the File System Access API
 *          (Chrome/Edge). Files are read on demand and written back with Ctrl+S.
 */

import { DEMO_FILES, DEMO_ROOT_NAME } from './demo'

export interface WsFile {
  path: string
  name: string
  content: string
  /** Content as last read from / written to disk — the dirty-diff baseline. */
  original: string
  /** FileSystemFileHandle when this came from a real directory. */
  handle?: FileSystemFileHandle
  binary?: boolean
  /** Listed in the tree but never read from disk yet — content loads on first open. */
  lazy?: boolean
}

export interface TreeNode {
  name: string
  path: string
  kind: 'file' | 'dir'
  children: TreeNode[]
}

export interface SearchHit {
  path: string
  line: number
  /** The whole line, untrimmed — the snippet window slices it around `col`. */
  text: string
  /** 0-based index of the first match inside `text`. */
  col: number
}

/** One entry of a directory read — what `applyRefresh` folds into the workspace. */
export interface RefreshFile {
  path: string
  content?: string
  handle?: FileSystemFileHandle
  binary?: boolean
  lazy?: boolean
}

/** What a refresh moved, for the caller's toast. */
export interface RefreshStats {
  /** Files the read returned. */
  opened: number
  added: number
  changed: number
  removed: number
  /** Files with unsaved edits kept as they were (only the diff baseline moved). */
  kept: number
  skipped: number
}

const BINARY_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico', 'bmp', 'tiff',
  'mp3', 'wav', 'ogg', 'flac', 'm4a', 'mp4', 'mov', 'webm', 'mkv', 'avi',
  'zip', 'gz', 'tar', 'rar', '7z', 'bz2', 'xz',
  'pdf', 'woff', 'woff2', 'ttf', 'otf', 'eot',
  'exe', 'dll', 'so', 'dylib', 'bin', 'wasm', 'class', 'jar',
  'db', 'sqlite', 'sqlite3', 'lock', 'pyc',
])

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', 'target', '.venv',
  'venv', '__pycache__', '.cache', 'coverage', '.turbo', '.gradle',
])

const MAX_BYTES = 512 * 1024

function ext(name: string): string {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i + 1).toLowerCase()
}

function isBinaryName(name: string): boolean {
  return BINARY_EXT.has(ext(name))
}

export class Workspace {
  rootName = 'untitled'
  isRealDirectory = false
  files = new Map<string, WsFile>()
  /** The open directory, when there is one, so folders can be created on disk. */
  rootHandle: FileSystemDirectoryHandle | null = null
  /**
   * The explorer's root row folds the whole tree away, the way VS Code's
   * workspace row does. Folders start collapsed, so the root starts expanded.
   */
  rootCollapsed = false
  /**
   * Directories the user has expanded in the explorer. Folders start collapsed,
   * so the set is empty until something opens one (a click, a create, or the
   * file that opened in the editor).
   */
  private expanded = new Set<string>()
  /**
   * Directories that contain no files. The tree is derived from file paths, so
   * without this a folder the user just made would vanish from it.
   */
  private emptyDirs = new Set<string>()
  /** Roots whose files are tracked loosely (lazy) — refresh must not prune them. */
  private lazyRoots = new Set<string>()
  private listeners: Array<() => void> = []

  /* ── events ───────────────────────────────────────────────── */
  onChange(fn: () => void): void {
    this.listeners.push(fn)
  }
  emit(): void {
    for (const fn of this.listeners) fn()
  }

  /* ── loading ──────────────────────────────────────────────── */
  /**
   * Load an in-memory file set as the workspace. The startup path builds both
   * the bundled Flowboard fallback and the fetched Moto Pass starter through
   * this one method, so the two behave identically downstream.
   */
  loadFiles(rootName: string, files: Array<{ path: string; content: string }>): void {
    this.rootName = rootName
    this.isRealDirectory = false
    this.rootHandle = null
    this.rootCollapsed = false
    this.expanded.clear()
    this.emptyDirs.clear()
    this.files.clear()
    for (const f of files) this.put(f.path, f.content)
    this.emit()
  }

  loadDemo(): void {
    this.loadFiles(DEMO_ROOT_NAME, DEMO_FILES)
  }

  /** True when the browser can open a real directory. */
  static canOpenDirectory(): boolean {
    return typeof (window as any).showDirectoryPicker === 'function'
  }

  /**
   * The permission the browser is currently holding for a directory handle —
   * 'granted', 'prompt' (a click can ask again) or 'denied'. A browser without
   * the permission methods (the fallback `<input type=file>` path) is treated
   * as granted, because there is nothing to ask.
   */
  static async permission(handle: FileSystemDirectoryHandle): Promise<PermissionState> {
    const h = handle as any
    if (typeof h.queryPermission !== 'function') return 'granted'
    try {
      return (await h.queryPermission({ mode: 'readwrite' })) as PermissionState
    } catch {
      return 'denied'
    }
  }

  /**
   * Ask for it. Only ever valid from inside a user gesture — the browser throws
   * or silently resolves to 'prompt' otherwise — which is why a restored folder
   * that is no longer granted is offered as a toast button rather than reopened
   * by itself.
   */
  static async requestPermission(handle: FileSystemDirectoryHandle): Promise<PermissionState> {
    const h = handle as any
    if (typeof h.requestPermission !== 'function') return 'granted'
    try {
      return (await h.requestPermission({ mode: 'readwrite' })) as PermissionState
    } catch {
      return 'denied'
    }
  }

  /**
   * Open a directory. With no argument the picker is shown; with a remembered
   * handle (a previous session's folder) the picker is skipped and that folder
   * is walked again — so restoring and opening share one code path, and a
   * restored folder is read exactly as freshly as a chosen one.
   */
  async openDirectory(
    existing?: FileSystemDirectoryHandle,
  ): Promise<{ handle: FileSystemDirectoryHandle; opened: number; skipped: number }> {
    let dir: FileSystemDirectoryHandle
    if (existing) {
      dir = existing
    } else {
      const picker = (window as any).showDirectoryPicker
      if (typeof picker !== 'function') {
        throw new Error('This browser cannot open folders. Use Chrome or Edge, or drag files in.')
      }
      dir = (await picker.call(window, { mode: 'readwrite', id: 'codechat' })) as FileSystemDirectoryHandle
    }

    this.files.clear()
    this.expanded.clear()
    this.emptyDirs.clear()
    this.rootName = dir.name || 'workspace'
    this.isRealDirectory = true
    this.rootHandle = dir
    this.rootCollapsed = false

    const { files, opened, skipped } = await this.readDirectory(dir)
    for (const file of files) this.putEntry(file)
    this.emit()
    return { handle: dir, opened, skipped }
  }

  /**
   * Read every file under a directory handle, skipping the usual noise. Both
   * `openDirectory` and `refreshDirectory` go through it, so a folder that is
   * refreshed is read exactly as freshly as one that is opened.
   */
  private async readDirectory(
    dir: FileSystemDirectoryHandle,
  ): Promise<{ files: RefreshFile[]; opened: number; skipped: number }> {
    const files: RefreshFile[] = []
    let opened = 0
    let skipped = 0
    const pending: Array<{ path: string; handle: any }> = []
    // node_modules is listed but never read: paths + handles only, contents load
    // on first open via Workspace.ensureLoaded().
    const walkLazy = async (handle: any, prefix: string): Promise<void> => {
      try {
        for await (const entry of handle.values()) {
          const path = `${prefix}/${entry.name}`
          if (entry.kind === 'directory') {
            if (SKIP_DIRS.has(entry.name) && entry.name !== 'node_modules') {
              skipped++
              continue
            }
            await walkLazy(entry, path)
          } else {
            files.push({ path, handle: entry, binary: isBinaryName(entry.name), lazy: true })
          }
        }
      } catch {
        skipped++
      }
    }
    const walk = async (handle: any, prefix: string): Promise<void> => {
      for await (const entry of handle.values()) {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name
        if (entry.kind === 'directory') {
          if (SKIP_DIRS.has(entry.name)) {
            if (entry.name === 'node_modules') {
              await walkLazy(entry, path)
              continue
            }
            skipped++
            continue
          }
          await walk(entry, path)
        } else {
          if (isBinaryName(entry.name)) {
            files.push({ path, handle: entry, binary: true })
            skipped++
            continue
          }
          pending.push({ path, handle: entry })
        }
      }
    }
    await walk(dir, '')
    // Read the collected files with a small concurrency pool — sequential
    // awaits made a big folder open one round trip per file.
    const POOL = 16
    let i = 0
    const readOne = async (): Promise<void> => {
      while (i < pending.length) {
        const { path, handle } = pending[i++]
        try {
          const file = await handle.getFile()
          if (file.size > MAX_BYTES) {
            files.push({ path, handle, binary: true })
            skipped++
            continue
          }
          const content = await file.text()
          files.push({ path, content, handle })
          opened++
        } catch {
          skipped++
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(POOL, pending.length) }, readOne))
    files.sort((a, b) => a.path.localeCompare(b.path))
    return { files, opened, skipped }
  }

  private putEntry(file: RefreshFile): void {
    if (file.binary) this.putBinary(file.path, file.handle)
    else this.put(file.path, file.content ?? '', file.handle)
    if (file.lazy) {
      const f = this.files.get(file.path)
      if (f) f.lazy = true
    }
  }

  /**
   * Merge a lazily-listed subtree (node_modules) into the workspace: paths and
   * handles only, no contents. The tree is derived from `files`, so the subtree
   * appears collapsed; content streams in per file on first open.
   */
  addLazyFiles(prefix: string, entries: Array<{ path: string; binary?: boolean; handle?: FileSystemFileHandle }>): void {
    const root = prefix.replace(/\/+$/, '') + '/'
    this.lazyRoots.add(root)
    for (const e of entries) {
      const path = root + e.path
      if (this.files.has(path)) continue
      this.putEntry({ path, content: '', binary: e.binary, handle: e.handle, lazy: true })
    }
    this.emit()
  }

  /**
   * Re-read the open directory and fold it into what is on screen: folders keep
   * their expansion, unsaved buffers keep their text, and files that have left
   * the disk drop out of the tree. Returns null when nothing is open.
   */
  async refreshDirectory(): Promise<RefreshStats | null> {
    if (!this.isRealDirectory || !this.rootHandle) return null
    const { files, opened, skipped } = await this.readDirectory(this.rootHandle)
    return { ...this.applyRefresh(files, skipped), opened }
  }

  /**
   * Fold a freshly read file set into the workspace in place — the refresh
   * path, as opposed to `loadFiles` / `openRealFiles`, which start over.
   *
   * A file with unsaved edits keeps its buffer and only moves its `original`
   * baseline to the new disk text, so the tab stays dirty and the diff shows
   * what the edits add on top of the code that is now there.
   */
  applyRefresh(incoming: RefreshFile[], skipped = 0): RefreshStats {
    const stats: RefreshStats = { opened: 0, added: 0, changed: 0, removed: 0, kept: 0, skipped }
    const seen = new Set<string>()
    for (const file of incoming) {
      if (!file.path) continue
      seen.add(file.path)
      const existing = this.files.get(file.path)
      if (file.lazy) {
        // Lazy (node_modules) entry with no content: refresh only keeps it alive;
        // a previously loaded buffer must not be reset to the empty placeholder.
        if (existing) {
          if (file.handle) existing.handle = file.handle
          existing.binary = !!file.binary
          seen.add(file.path)
          continue
        }
        stats.opened++
        stats.added++
        this.putEntry(file)
        continue
      }
      stats.opened++
      const text = file.content ?? ''
      if (existing && !existing.binary && existing.content !== existing.original) {
        existing.original = text
        if (file.handle) existing.handle = file.handle
        stats.kept++
        continue
      }
      if (!existing) stats.added++
      else if (existing.content !== text || !!existing.binary !== !!file.binary) stats.changed++
      this.putEntry(file)
    }
    for (const path of [...this.files.keys()]) {
      if (seen.has(path)) continue
      // Lazy (node_modules) entries are invisible to the refresh walk — keep them.
      let lazy = false
      for (const root of this.lazyRoots) {
        if (path.startsWith(root)) { lazy = true; break }
      }
      if (lazy) continue
      this.files.delete(path)
      stats.removed++
    }
    this.emit()
    return stats
  }

  /**
   * Load a directory whose contents were read elsewhere — the host bridge
   * returns a whole tree in one request, so there is nothing to walk here. The
   * handles still point at real files, so Ctrl+S writes to disk as usual.
   */
  openRealFiles(
    name: string,
    root: FileSystemDirectoryHandle | null,
    files: Array<{ path: string; content: string; handle?: FileSystemFileHandle; binary?: boolean }>,
    skipped = 0,
  ): { opened: number; skipped: number } {
    this.files.clear()
    this.expanded.clear()
    this.emptyDirs.clear()
    this.rootName = name || 'workspace'
    this.isRealDirectory = true
    this.rootHandle = root
    this.rootCollapsed = false
    for (const file of files) {
      if (file.binary) this.putBinary(file.path, file.handle)
      else this.put(file.path, file.content, file.handle)
    }
    this.emit()
    return { opened: files.length, skipped }
  }

  /** Fallback for browsers without the picker: <input type=file> / drag-drop. */
  async addFiles(list: FileList | File[]): Promise<number> {
    const arr = Array.from(list)
    if (arr.length && !this.isRealDirectory && this.files.size <= DEMO_FILES.length) {
      // First real files replace the demo set.
      this.files.clear()
      this.expanded.clear()
      this.rootName = (arr[0] as any).webkitRelativePath?.split('/')[0] || 'workspace'
    }
    let n = 0
    for (const file of arr) {
      const rel = (file as any).webkitRelativePath || file.name
      if (isBinaryName(file.name) || file.size > MAX_BYTES) {
        this.putBinary(rel, undefined, file.size)
        continue
      }
      this.put(rel, await file.text())
      n++
    }
    this.emit()
    return n
  }

  private put(path: string, content: string, handle?: FileSystemFileHandle): void {
    this.files.set(path, {
      path,
      name: path.split('/').pop()!,
      content,
      original: content,
      handle,
    })
  }

  private putBinary(path: string, handle?: FileSystemFileHandle, size?: number): void {
    this.files.set(path, {
      path,
      name: path.split('/').pop()!,
      content: '',
      original: '',
      handle,
      binary: true,
    })
    void size
  }

  /* ── accessors ────────────────────────────────────────────── */
  get(path: string): WsFile | undefined {
    return this.files.get(path)
  }

  /**
   * Load the on-disk contents of a lazily-listed file (node_modules). No-op for
   * files that already have their content. Binary placeholders just lose the flag.
   */
  async ensureLoaded(path: string): Promise<void> {
    const f = this.files.get(path)
    if (!f || !f.lazy) return
    if (f.binary || !f.handle) {
      f.lazy = false
      return
    }
    const disk = await (f.handle as any).getFile()
    const text = await disk.text()
    f.content = text
    f.original = text
    f.lazy = false
  }

  paths(): string[] {
    return [...this.files.keys()].sort((a, b) => a.localeCompare(b))
  }

  isDirty(path: string): boolean {
    const f = this.files.get(path)
    return !!f && f.content !== f.original
  }

  /** Persist a file back to disk when it has a handle. */
  async save(path: string, content: string): Promise<'disk' | 'memory'> {
    const f = this.files.get(path)
    if (!f) return 'memory'
    f.content = content
    if (f.handle) {
      const w = await (f.handle as any).createWritable()
      await w.write(content)
      await w.close()
      f.original = content
      this.emit()
      return 'disk'
    }
    // In-memory workspace: treat save as committing the buffer.
    f.original = content
    this.emit()
    return 'memory'
  }

  /**
   * Delete a file from the workspace and, when a real folder is open, from
   * disk.
   *
   * The delete has to go through the *parent* directory handle — a file handle
   * has no `remove` — so the path is walked from the root one segment at a
   * time. Both handle kinds answer that: a picked folder returns real
   * sub-handles, and the host bridge's fake one turns the walk into `/api`
   * calls. An in-memory workspace forgets the file and nothing else.
   */
  async delete(path: string): Promise<'disk' | 'memory'> {
    if (!this.files.has(path)) throw new Error(`${path} is not in the workspace`)
    let where: 'disk' | 'memory' = 'memory'
    if (this.rootHandle) {
      const parts = path.split('/')
      const name = parts.pop() as string
      try {
        let dir: any = this.rootHandle
        for (const part of parts) dir = await dir.getDirectoryHandle(part)
        await dir.removeEntry(name)
        where = 'disk'
      } catch (err) {
        throw new Error(`Could not delete ${path}: ${(err as Error).message}`)
      }
    }
    this.files.delete(path)
    this.emit()
    return where
  }

  create(path: string, content = ''): void {
    const normalised = path.replace(/^\/+/, '').trim()
    if (!normalised) throw new Error('A file name is required.')
    this.put(normalised, content)
    // Reveal every ancestor directory.
    const parts = normalised.split('/')
    parts.pop()
    let acc = ''
    for (const p of parts) {
      acc = acc ? `${acc}/${p}` : p
      this.expanded.add(acc)
    }
    this.emit()
  }

  /**
   * Make a directory.
   *
   * Two things make this more than a `mkdir` call. The tree is built from file
   * paths, so an empty folder has to be remembered separately or it disappears
   * the instant it is created; and when a real directory is open the folder is
   * made on disk as well, so the next walk of the handle finds it.
   */
  async createFolder(path: string): Promise<'disk' | 'memory'> {
    const normalised = path.replace(/^\/+|\/+$/g, '').trim()
    if (!normalised) throw new Error('A folder name is required.')
    if (this.files.has(normalised)) throw new Error(`${normalised} is already a file.`)
    const prefix = `${normalised}/`
    for (const existing of this.files.keys()) {
      if (existing.startsWith(prefix)) throw new Error(`${normalised} already exists.`)
    }

    this.emptyDirs.add(normalised)
    // Reveal the folder and every ancestor of it.
    const parts = normalised.split('/')
    let acc = ''
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part
      this.expanded.add(acc)
    }

    if (this.rootHandle) {
      try {
        let dir: any = this.rootHandle
        for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true })
        this.emit()
        return 'disk'
      } catch (err) {
        this.emptyDirs.delete(normalised)
        throw new Error(`Could not create the folder on disk: ${(err as Error).message}`)
      }
    }

    this.emit()
    return 'memory'
  }

  toggleDir(path: string): void {
    if (this.expanded.has(path)) this.expanded.delete(path)
    else this.expanded.add(path)
    this.emit()
  }

  isCollapsed(path: string): boolean {
    return !this.expanded.has(path)
  }

  /** Expand every ancestor of a file so the row is reachable in the tree. */
  reveal(path: string): void {
    const parts = path.split('/')
    parts.pop()
    let acc = ''
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part
      this.expanded.add(acc)
    }
  }

  /** Fold or unfold the whole tree — the explorer's root row. */
  toggleRoot(): void {
    this.rootCollapsed = !this.rootCollapsed
    this.emit()
  }

  /** Collapse everything — the explorer's "collapse all" button. */
  collapseAll(): void {
    if (!this.expanded.size) return
    this.expanded.clear()
    this.emit()
  }

  /* ── tree ─────────────────────────────────────────────────── */
  tree(): TreeNode[] {
    const root: TreeNode = { name: '', path: '', kind: 'dir', children: [] }
    const dirIndex = new Map<string, TreeNode>([['', root]])

    for (const path of this.paths()) {
      const parts = path.split('/')
      let parent = root
      let acc = ''
      for (let i = 0; i < parts.length; i++) {
        const name = parts[i]
        acc = acc ? `${acc}/${name}` : name
        const isLast = i === parts.length - 1
        if (isLast) {
          parent.children.push({ name, path: acc, kind: 'file', children: [] })
        } else {
          let dir = dirIndex.get(acc)
          if (!dir) {
            dir = { name, path: acc, kind: 'dir', children: [] }
            dirIndex.set(acc, dir)
            parent.children.push(dir)
          }
          parent = dir
        }
      }
    }

    // Folders with nothing in them yet — they have no file path to be derived
    // from, so they are added by hand.
    for (const dir of this.emptyDirs) {
      const parts = dir.split('/')
      let parent = root
      let acc = ''
      for (const name of parts) {
        acc = acc ? `${acc}/${name}` : name
        let node = dirIndex.get(acc)
        if (!node) {
          node = { name, path: acc, kind: 'dir', children: [] }
          dirIndex.set(acc, node)
          parent.children.push(node)
        }
        parent = node
      }
    }

    const sort = (nodes: TreeNode[]): void => {
      nodes.sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1
        return a.name.localeCompare(b.name, undefined, { numeric: true })
      })
      for (const n of nodes) sort(n.children)
    }
    sort(root.children)
    return root.children
  }

  /* ── search ───────────────────────────────────────────────── */
  search(query: string, limit = 200): SearchHit[] {
    const needle = query.trim()
    if (!needle) return []
    const re = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
    const hits: SearchHit[] = []
    for (const f of this.files.values()) {
      if (f.binary || !f.content) continue
      const lines = f.content.split('\n')
      for (let i = 0; i < lines.length; i++) {
        re.lastIndex = 0
        const m = re.exec(lines[i])
        if (m) hits.push({ path: f.path, line: i + 1, text: lines[i], col: m.index })
        if (hits.length >= limit) return hits
      }
    }
    return hits
  }
}
