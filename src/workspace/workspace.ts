/**
 * Workspace layer: one or more local directories opened via the File System
 * Access API (Chrome/Edge) — or by absolute path through the dev-server host
 * bridge. Files are read on demand and written back with Ctrl+S.
 *
 * A workspace holds one or more roots. Every file path is prefixed with the
 * owning root's name (`vscode/src/main.ts`), the way VS Code multi-root workspaces
 * do, so paths stay unique across roots no matter what folders are open.
 */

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
  /** Matches on this line (the row represents one line, not one match). */
  matches: number
  /** Length of the first match, for selection reveal. */
  matchLen: number
}

export interface SearchOptions {
  caseSensitive?: boolean
  wholeWord?: boolean
  regex?: boolean
  /** Replace only: rewrite the replacement's case per match (AB toggle). */
  preserveCase?: boolean
}

/** Build the search expression for a query and its options. Returns null for
 *  an empty query or an invalid regex — callers render that as a hint, never
 *  as a throw. */
export function searchRegex(query: string, o: SearchOptions = {}): RegExp | null {
  const q = query.trim()
  if (!q) return null
  const src = o.regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const wrapped = o.wholeWord ? `\\b(?:${src})\\b` : src
  try {
    return new RegExp(wrapped, o.caseSensitive ? 'g' : 'gi')
  } catch {
    return null
  }
}

/* Expand a replacement string against one match ($$, $&, $`, $', $N, $<name>),
   the way String.replace does — needed because preserveCase rewrites the
   expanded text. */
export function expandReplacement(
  replacement: string,
  match: string,
  offset: number,
  line: string,
  groups: string[],
  named: Record<string, string> | undefined,
): string {
  let out = ''
  for (let i = 0; i < replacement.length; i++) {
    const ch = replacement[i]
    if (ch !== '$') { out += ch; continue }
    const next = replacement[i + 1]
    if (next === '$') { out += '$'; i++; continue }
    if (next === '&') { out += match; i++; continue }
    if (next === '`') { out += line.slice(0, offset); i++; continue }
    if (next === "'") { out += line.slice(offset + match.length); i++; continue }
    if (next === '<') {
      const close = replacement.indexOf('>', i + 2)
      if (close !== -1) {
        const name = replacement.slice(i + 2, close)
        out += named?.[name] ?? ''
        i = close
        continue
      }
    }
    const digits = /^\d{1,2}/.exec(replacement.slice(i + 1))?.[0]
    if (digits) {
      const n = Number(digits)
      out += n >= 1 && n <= groups.length ? (groups[n - 1] ?? '') : `$${digits}`
      i += digits.length
      continue
    }
    out += '$'
  }
  return out
}

/* Rewrite the replacement's case to match the matched text:
   ALL-CAPS match → UPPERCASE replacement, Capitalized match → Capitalized. */
export function adjustCase(match: string, rep: string): string {
  if (/[A-Za-z]/.test(match) && match === match.toUpperCase()) return rep.toUpperCase()
  if (/^[A-Z]/.test(match) && match.slice(1) === match.slice(1).toLowerCase()) {
    return rep.charAt(0).toUpperCase() + rep.slice(1)
  }
  return rep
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

/** Whole-word `dist` in a path (segment or hyphen/space-delimited), e.g.
 *  `dist/bundle.js`, `app-dist/main.ts`, `dist.config.js` — but not
 *  `distance.ts` or `distutils.ts`. Excluded from search by default. */
export function isDistPath(path: string): boolean {
  return /(^|[^A-Za-z0-9])dist([^A-Za-z0-9]|$)/.test(path)
}

const MAX_BYTES = 512 * 1024

function ext(name: string): string {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i + 1).toLowerCase()
}

function isBinaryName(name: string): boolean {
  return BINARY_EXT.has(ext(name))
}

export interface WorkspaceRoot {
  name: string
  handle: FileSystemDirectoryHandle | null
  /** Absolute host path, set when the root came through the dev-server bridge. */
  hostPath?: string
}

/** True when the browser can open a real directory. */
export function canOpenDirectory(): boolean {
  return typeof (window as any).showDirectoryPicker === 'function'
}

/**
 * The permission the browser is currently holding for a directory handle —
 * 'granted', 'prompt' (a click can ask again) or 'denied'. A browser without
 * the permission methods (the fallback `<input type=file>` path) is treated
 * as granted, because there is nothing to ask.
 */
export async function directoryPermission(handle: FileSystemDirectoryHandle): Promise<PermissionState> {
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
export async function requestDirectoryPermission(handle: FileSystemDirectoryHandle): Promise<PermissionState> {
  const h = handle as any
  if (typeof h.requestPermission !== 'function') return 'granted'
  try {
    return (await h.requestPermission({ mode: 'readwrite' })) as PermissionState
  } catch {
    return 'denied'
  }
}

export function createWorkspace() {
  let roots: WorkspaceRoot[] = []
  const files = new Map<string, WsFile>()
  /** Root names whose root row is collapsed in the explorer. */
  const collapsedRoots = new Set<string>()
  /**
   * Directories the user has expanded in the explorer. Folders start collapsed,
   * so the set is empty until something opens one (a click, a create, or the
   * file that opened in the editor).
   */
  const expanded = new Set<string>()
  /**
   * Directories that contain no files. The tree is derived from file paths, so
   * without this a folder the user just made would vanish from it.
   */
  const emptyDirs = new Set<string>()
  /** Roots whose files are tracked loosely (lazy) — refresh must not prune them. */
  const lazyRoots = new Set<string>()
  const listeners: Array<() => void> = []

  /* ── events ───────────────────────────────────────────────── */
  function onChange(fn: () => void): void {
    listeners.push(fn)
  }
  function emit(): void {
    for (const fn of listeners) fn()
  }

  /* ── directory access ─────────────────────────────────────── */
  /**
   * The picker, or a remembered handle, whichever the caller supplies.
   */
  async function pickDirectoryHandle(
    existing?: FileSystemDirectoryHandle,
  ): Promise<FileSystemDirectoryHandle> {
    if (existing) return existing
    const picker = (window as any).showDirectoryPicker
    if (typeof picker !== 'function') {
      throw new Error('This browser cannot open folders. Use Chrome or Edge, or drag files in.')
    }
    return (await picker.call(window, { mode: 'readwrite', id: 'codechat' })) as FileSystemDirectoryHandle
  }

  /** The root name a folder gets, disambiguated against existing roots. */
  function uniqueRootName(name: string): string {
    const taken = new Set(roots.map((r) => r.name))
    if (!taken.has(name)) return name
    let i = 2
    while (taken.has(`${name}-${i}`)) i++
    return `${name}-${i}`
  }

  /**
   * Drop every root and file — used before a multi-root workspace is rebuilt
   * from a remembered set of handles.
   */
  function clearWorkspace(): void {
    files.clear()
    expanded.clear()
    emptyDirs.clear()
    lazyRoots.clear()
    collapsedRoots.clear()
    roots = []
    emit()
  }

  /**
   * Open a directory and make it the workspace — the Open Folder flow. With no
   * argument the picker is shown; with a remembered handle the picker is
   * skipped, so restoring and opening share one code path and a restored folder
   * is read exactly as freshly as a chosen one.
   */
  async function openDirectory(
    existing?: FileSystemDirectoryHandle,
  ): Promise<{ handle: FileSystemDirectoryHandle; opened: number; skipped: number }> {
    const dir = await pickDirectoryHandle(existing)
    files.clear()
    expanded.clear()
    emptyDirs.clear()
    lazyRoots.clear()
    collapsedRoots.clear()
    const rootName = uniqueRootName(dir.name || 'workspace')
    roots = [{ name: rootName, handle: dir }]
    const { files: readFiles, opened, skipped } = await readDirectory(dir, rootName)
    for (const file of readFiles) putEntry(file)
    emit()
    return { handle: dir, opened, skipped }
  }

  /**
   * Add a directory to the open workspace — the Add Folder to Workspace flow.
   * The existing roots, their files and their explorer state are untouched.
   */
  async function addDirectory(
    existing?: FileSystemDirectoryHandle,
  ): Promise<{ handle: FileSystemDirectoryHandle; opened: number; skipped: number }> {
    const dir = await pickDirectoryHandle(existing)
    const rootName = uniqueRootName(dir.name || 'workspace')
    roots.push({ name: rootName, handle: dir })
    const { files: readFiles, opened, skipped } = await readDirectory(dir, rootName)
    for (const file of readFiles) putEntry(file)
    emit()
    return { handle: dir, opened, skipped }
  }

  /**
   * Read every file under a directory handle, skipping the usual noise. Both
   * `openDirectory` and `refreshDirectory` go through it, so a folder that is
   * refreshed is read exactly as freshly as one that is opened.
   */
  async function readDirectory(
    dir: FileSystemDirectoryHandle,
    rootName?: string,
  ): Promise<{ files: RefreshFile[]; opened: number; skipped: number }> {
    // Paths are prefixed with the owning root's name (`<rootName>/<relPath>`),
    // so a file's full path is unique across every root in the workspace.
    const prefixOf = (rel: string): string => (rootName ? `${rootName}/${rel}` : rel)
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
            files.push({ path: prefixOf(path), handle: entry, binary: isBinaryName(entry.name), lazy: true })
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
            files.push({ path: prefixOf(path), handle: entry, binary: true })
            skipped++
            continue
          }
          pending.push({ path: prefixOf(path), handle: entry })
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

  function putEntry(file: RefreshFile): void {
    if (file.binary) putBinary(file.path, file.handle)
    else put(file.path, file.content ?? '', file.handle)
    if (file.lazy) {
      const f = files.get(file.path)
      if (f) f.lazy = true
    }
  }

  /**
   * Merge a lazily-listed subtree (node_modules) into the workspace: paths and
   * handles only, no contents. The tree is derived from `files`, so the subtree
   * appears collapsed; content streams in per file on first open.
   */
  function addLazyFiles(prefix: string, entries: Array<{ path: string; binary?: boolean; handle?: FileSystemFileHandle }>): void {
    // `prefix` is the full root-prefixed path (`<root>/<dir>/`) — entries are
    // relative to it.
    const root = prefix.replace(/\/+$/, '') + '/'
    lazyRoots.add(root)
    for (const e of entries) {
      const path = root + e.path
      if (files.has(path)) continue
      putEntry({ path, content: '', binary: e.binary, handle: e.handle, lazy: true })
    }
    emit()
  }

  /**
   * Re-read the open directory and fold it into what is on screen: folders keep
   * their expansion, unsaved buffers keep their text, and files that have left
   * the disk drop out of the tree. Returns null when nothing is open.
   */
  async function refreshDirectory(): Promise<RefreshStats | null> {
    const handleRoots = roots.filter((r) => !!r.handle)
    if (!handleRoots.length) return null
    const stats: RefreshStats = { opened: 0, added: 0, changed: 0, removed: 0, kept: 0, skipped: 0 }
    for (const root of handleRoots) {
      const { files: readFiles, opened, skipped } = await readDirectory(root.handle as FileSystemDirectoryHandle, root.name)
      const s = applyRefresh(readFiles, skipped, root.name)
      stats.opened += opened
      stats.added += s.added
      stats.changed += s.changed
      stats.removed += s.removed
      stats.kept += s.kept
      stats.skipped += s.skipped
    }
    return stats
  }

  /**
   * Fold a freshly read file set into the workspace in place — the refresh
   * path, as opposed to `openRealFiles`, which starts over.
   *
   * A file with unsaved edits keeps its buffer and only moves its `original`
   * baseline to the new disk text, so the tab stays dirty and the diff shows
   * what the edits add on top of the code that is now there.
   */
  function applyRefresh(incoming: RefreshFile[], skipped = 0, scopeRoot?: string): RefreshStats {
    const stats: RefreshStats = { opened: 0, added: 0, changed: 0, removed: 0, kept: 0, skipped }
    const seen = new Set<string>()
    const inScope = (path: string): boolean =>
      !scopeRoot || path === scopeRoot || path.startsWith(`${scopeRoot}/`)
    for (const file of incoming) {
      if (!file.path || !inScope(file.path)) continue
      seen.add(file.path)
      const existing = files.get(file.path)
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
        putEntry(file)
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
      putEntry(file)
    }
    for (const path of [...files.keys()]) {
      if (seen.has(path)) continue
      if (!inScope(path)) continue
      // Lazy (node_modules) entries are invisible to the refresh walk — keep them.
      let lazy = false
      for (const root of lazyRoots) {
        if (path.startsWith(root)) { lazy = true; break }
      }
      if (lazy) continue
      files.delete(path)
      stats.removed++
    }
    emit()
    return stats
  }

  /**
   * Load a directory whose contents were read elsewhere — the host bridge
   * returns a whole tree in one request, so there is nothing to walk here. The
   * handles still point at real files, so Ctrl+S writes to disk as usual.
   */
  function openRealFiles(
    name: string,
    root: FileSystemDirectoryHandle | null,
    incoming: Array<{ path: string; content: string; handle?: FileSystemFileHandle; binary?: boolean }>,
    skipped = 0,
    hostPath?: string,
  ): { opened: number; skipped: number; rootName: string } {
    files.clear()
    expanded.clear()
    emptyDirs.clear()
    lazyRoots.clear()
    collapsedRoots.clear()
    // Paths arrive root-relative (`src/main.ts`) and are stored prefixed.
    const rootName = uniqueRootName(name || 'workspace')
    roots = [{ name: rootName, handle: root, hostPath }]
    const prefix = `${rootName}/`
    for (const file of incoming) {
      const path = `${prefix}${file.path}`
      if (file.binary) putBinary(path, file.handle)
      else put(path, file.content, file.handle)
    }
    emit()
    return { opened: incoming.length, skipped, rootName }
  }

  /**
   * Add a host-bridged root to the workspace. Files arrive root-relative
   * (`src/main.ts`) exactly like the replace-mode variant above; only the
   * root bookkeeping changes.
   */
  function addRealFiles(
    name: string,
    hostPath: string,
    root: FileSystemDirectoryHandle | null,
    incoming: Array<{ path: string; content: string; handle?: FileSystemFileHandle; binary?: boolean }>,
    skipped = 0,
  ): { opened: number; skipped: number; rootName: string } {
    const rootName = uniqueRootName(name || 'workspace')
    roots.push({ name: rootName, handle: root, hostPath })
    const prefix = `${rootName}/`
    for (const file of incoming) {
      const path = `${prefix}${file.path}`
      if (file.binary) putBinary(path, file.handle)
      else put(path, file.content, file.handle)
    }
    emit()
    return { opened: incoming.length, skipped, rootName }
  }

  /**
   * Fallback for browsers without the picker: <input type=file> / drag-drop.
   * Files group under a synthetic root — named after the folder they came from
   * (or 'workspace' for bare files) — which is added to the workspace.
   */
  async function addFiles(list: FileList | File[]): Promise<number> {
    const arr = Array.from(list)
    if (!arr.length) return 0
    // Group by top-level directory name, preserving arrival order.
    const groups = new Map<string, File[]>()
    for (const file of arr) {
      const rel = (file as any).webkitRelativePath as string | undefined
      const top = rel ? rel.split('/')[0] : 'workspace'
      const bucket = groups.get(top) ?? []
      bucket.push(file)
      groups.set(top, bucket)
    }
    let n = 0
    for (const [top, files] of groups) {
      // Reuse an existing root with the same name; otherwise create one.
      let root = roots.find((r) => r.name === top)
      if (!root) {
        const rootName = uniqueRootName(top || 'workspace')
        root = { name: rootName, handle: null }
        roots.push(root)
      }
      for (const file of files) {
        const rel = (file as any).webkitRelativePath as string | undefined
        // webkitRelativePath is `<top>/<rel>` — make the path relative to the root.
        const rest = rel ? rel.slice(rel.indexOf('/') + 1) : file.name
        if (isBinaryName(file.name) || file.size > MAX_BYTES) {
          putBinary(`${root.name}/${rest}`, undefined, file.size)
          continue
        }
        put(`${root.name}/${rest}`, await file.text())
        n++
      }
    }
    emit()
    return n
  }

  function put(path: string, content: string, handle?: FileSystemFileHandle): void {
    files.set(path, {
      path,
      name: path.split('/').pop()!,
      content,
      original: content,
      handle,
    })
  }

  function putBinary(path: string, handle?: FileSystemFileHandle, size?: number): void {
    files.set(path, {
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
  function get(path: string): WsFile | undefined {
    return files.get(path)
  }

  /**
   * Load the on-disk contents of a lazily-listed file (node_modules). No-op for
   * files that already have their content. Binary placeholders just lose the flag.
   */
  async function ensureLoaded(path: string): Promise<void> {
    const f = files.get(path)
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

  function paths(): string[] {
    return [...files.keys()].sort((a, b) => a.localeCompare(b))
  }

  function isDirty(path: string): boolean {
    const f = files.get(path)
    return !!f && f.content !== f.original
  }

  /** Persist a file back to disk when it has a handle. */
  async function save(path: string, content: string): Promise<'disk' | 'memory'> {
    const f = files.get(path)
    if (!f) return 'memory'
    f.content = content
    if (f.handle) {
      const w = await (f.handle as any).createWritable()
      await w.write(content)
      await w.close()
      f.original = content
      emit()
      return 'disk'
    }
    // In-memory workspace: treat save as committing the buffer.
    f.original = content
    emit()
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
  /** The root whose subtree holds `path`, and the path relative to it. */
  function rootFor(path: string): { root: WorkspaceRoot; rel: string } | null {
    const cut = path.indexOf('/')
    if (cut < 0) {
      // An unprefixed path (synthetic fallback) — treat as the first root.
      const root = roots[0]
      return root ? { root, rel: path } : null
    }
    const rootName = path.slice(0, cut)
    const root = roots.find((r) => r.name === rootName)
    if (!root) return null
    return { root, rel: path.slice(cut + 1) }
  }

  async function deleteFile(path: string): Promise<'disk' | 'memory'> {
    if (!files.has(path)) throw new Error(`${path} is not in the workspace`)
    let where: 'disk' | 'memory' = 'memory'
    const located = rootFor(path)
    if (located?.root.handle) {
      const parts = located.rel.split('/')
      const name = parts.pop() as string
      try {
        let dir: any = located.root.handle
        for (const part of parts) dir = await dir.getDirectoryHandle(part)
        await dir.removeEntry(name)
        where = 'disk'
      } catch (err) {
        throw new Error(`Could not delete ${path}: ${(err as Error).message}`)
      }
    }
    files.delete(path)
    emit()
    return where
  }

  /**
   * Rename a file or folder in place. The new name is a single segment — the
   * entry stays in its parent folder. Disk first (when a handle exists), then
   * the in-memory map is re-keyed: a folder rename moves every path beneath
   * it, including dirty buffers, open-preview sources and the expanded set.
   * Handles survive the move (FileSystemHandle.move keeps them valid), so
   * open models keep saving to the right place.
   *
   * Returns the new path.
   */
  async function rename(path: string, newName: string): Promise<string> {
    const name = newName.trim()
    if (!name) throw new Error('A name is required.')
    if (name === '.' || name === '..' || /[/\\]/.test(name)) {
      throw new Error('Enter a plain name, not a path.')
    }
    const cut = path.lastIndexOf('/')
    if (cut < 0) throw new Error('Root folders cannot be renamed.')
    const parent = path.slice(0, cut)
    const oldName = path.slice(cut + 1)
    if (name === oldName) return path
    const newPath = `${parent}/${name}`
    const prefix = `${path}/`
    const newPrefix = `${newPath}/`

    // Refuse collisions before touching disk — fs.rename would silently
    // overwrite files on POSIX.
    if (files.has(newPath) || emptyDirs.has(newPath)) {
      throw new Error(`${newPath} already exists.`)
    }
    for (const key of files.keys()) {
      if (key.startsWith(newPrefix)) throw new Error(`${newPath} already exists.`)
    }
    for (const key of emptyDirs) {
      if (key.startsWith(newPrefix)) throw new Error(`${newPath} already exists.`)
    }

    const located = rootFor(path)
    const isFile = files.has(path)
    if (located?.root.handle) {
      try {
        let dir: any = located.root.handle
        const parentRel = parent.slice(located.root.name.length + 1)
        if (parentRel) {
          for (const part of parentRel.split('/')) dir = await dir.getDirectoryHandle(part)
        }
        const child: any = isFile
          ? await dir.getFileHandle(oldName)
          : await dir.getDirectoryHandle(oldName)
        if (typeof child.move !== 'function') {
          throw new Error('This browser cannot rename entries in place')
        }
        await child.move(name)
      } catch (err) {
        throw new Error(`Could not rename ${path}: ${(err as Error).message}`)
      }
    }

    // Re-key everything beneath the old path.
    const remap = (p: string): string =>
      p === path ? newPath : p.startsWith(prefix) ? newPrefix + p.slice(prefix.length) : p
    const moved = new Map<string, WsFile>()
    for (const [key, f] of files) {
      const next = remap(key)
      if (next !== key) {
        f.path = next
        f.name = next.split('/').pop()!
      }
      moved.set(next, f)
    }
    files.clear()
    for (const [key, f] of moved) files.set(key, f)
    for (const key of [...emptyDirs]) {
      const next = remap(key)
      if (next !== key) {
        emptyDirs.delete(key)
        emptyDirs.add(next)
      }
    }
    for (const key of [...expanded]) {
      const next = remap(key)
      if (next !== key) {
        expanded.delete(key)
        expanded.add(next)
      }
    }
    emit()
    return newPath
  }

  function create(path: string, content = ''): void {
    // Seed the path with the primary root when it has no root segment of its own.
    let target = path.replace(/^\/+/, '').trim()
    if (!target) throw new Error('A file name is required.')
    if (!roots.some((r) => target === r.name || target.startsWith(`${r.name}/`))) {
      target = roots[0] ? `${roots[0].name}/${target}` : target
    }
    put(target, content)
    // Reveal every ancestor directory.
    const parts = target.split('/')
    parts.pop()
    let acc = ''
    for (const p of parts) {
      acc = acc ? `${acc}/${p}` : p
      expanded.add(acc)
    }
    emit()
  }

  /**
   * Make a directory.
   *
   * Two things make this more than a `mkdir` call. The tree is built from file
   * paths, so an empty folder has to be remembered separately or it disappears
   * the instant it is created; and when a real directory is open the folder is
   * made on disk as well, so the next walk of the handle finds it.
   */
  async function createFolder(path: string): Promise<'disk' | 'memory'> {
    let normalised = path.replace(/^\/+|\/+$/g, '').trim()
    if (!normalised) throw new Error('A folder name is required.')
    if (!roots.some((r) => normalised === r.name || normalised.startsWith(`${r.name}/`))) {
      normalised = roots[0] ? `${roots[0].name}/${normalised}` : normalised
    }
    if (files.has(normalised)) throw new Error(`${normalised} is already a file.`)
    const prefix = `${normalised}/`
    for (const existing of files.keys()) {
      if (existing.startsWith(prefix)) throw new Error(`${normalised} already exists.`)
    }

    emptyDirs.add(normalised)
    // Reveal the folder and every ancestor of it.
    const parts = normalised.split('/')
    let acc = ''
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part
      expanded.add(acc)
    }

    const located = rootFor(normalised)
    if (located?.root.handle) {
      try {
        let dir: any = located.root.handle
        for (const part of located.rel.split('/')) dir = await dir.getDirectoryHandle(part, { create: true })
        emit()
        return 'disk'
      } catch (err) {
        emptyDirs.delete(normalised)
        throw new Error(`Could not create the folder on disk: ${(err as Error).message}`)
      }
    }

    emit()
    return 'memory'
  }

  function toggleDir(path: string): void {
    if (expanded.has(path)) expanded.delete(path)
    else expanded.add(path)
    emit()
  }

  function isCollapsed(path: string): boolean {
    return !expanded.has(path)
  }

  /** Expand every ancestor of a file so the row is reachable in the tree. */
  function reveal(path: string): void {
    // Ensure the root row itself is expanded, then expand each ancestor dir.
    if (path.includes('/')) {
      const rootName = path.slice(0, path.indexOf('/'))
      collapsedRoots.delete(rootName)
    }
    const parts = path.split('/')
    parts.pop()
    let acc = ''
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part
      expanded.add(acc)
    }
  }

  /** Fold or unfold one root row — the explorer's root row. */
  function toggleRoot(rootName: string): void {
    if (collapsedRoots.has(rootName)) collapsedRoots.delete(rootName)
    else collapsedRoots.add(rootName)
    emit()
  }

  function isRootCollapsed(rootName: string): boolean {
    return collapsedRoots.has(rootName)
  }

  /** Collapse everything — the explorer's "collapse all" button. */
  function collapseAll(): void {
    if (!expanded.size) return
    // Collapse every expanded dir. Root rows are untouched — the same behaviour
    // as a single-root workspace.
    expanded.clear()
    emit()
  }

  /* ── tree ─────────────────────────────────────────────────── */
  /**
   * One top-level node per root — the explorer renders one root row per node,
   * each with its own twisty and its own children.
   */
  function treeRoots(): TreeNode[] {
    const rootNodes: TreeNode[] = []
    const dirIndex = new Map<string, TreeNode>()
    for (const root of roots) {
      const node: TreeNode = { name: root.name, path: root.name, kind: 'dir', children: [] }
      rootNodes.push(node)
      dirIndex.set(root.name, node)
    }

    // Add files under their owning root.
    for (const path of paths()) {
      const cut = path.indexOf('/')
      if (cut < 0) continue
      const rootName = path.slice(0, cut)
      const rootNode = dirIndex.get(rootName)
      if (!rootNode) continue
      const parts = path.slice(cut + 1).split('/')
      let parent = rootNode
      let acc = rootName
      for (let i = 0; i < parts.length; i++) {
        const name = parts[i]
        acc = `${acc}/${name}`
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
    for (const dirPath of emptyDirs) {
      const cut = dirPath.indexOf('/')
      if (cut < 0) continue
      const rootName = dirPath.slice(0, cut)
      const rootNode = dirIndex.get(rootName)
      if (!rootNode) continue
      const parts = dirPath.slice(cut + 1).split('/')
      let parent = rootNode
      let acc = rootName
      for (const name of parts) {
        acc = `${acc}/${name}`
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
    for (const rootNode of rootNodes) sort(rootNode.children)
    return rootNodes
  }

  /* ── search ───────────────────────────────────────────────── */
  function search(query: string, limit = 200, opts: SearchOptions = {}): SearchHit[] {
    const re = searchRegex(query, opts)
    if (!re) return []
    const hits: SearchHit[] = []
    for (const f of files.values()) {
      if (f.binary || !f.content) continue
      if (isDistPath(f.path)) continue
      const lines = f.content.split('\n')
      for (let i = 0; i < lines.length; i++) {
        re.lastIndex = 0
        const m = re.exec(lines[i])
        if (!m) continue
        /* One row per line, but the row counts every match on it — the
           "N results" line and the per-file pill are match counts. */
        let matches = 1
        re.lastIndex = m.index + m[0].length
        while (re.exec(lines[i]) !== null && matches < 10000) matches++
        if (m[0].length === 0) matches = 1
        hits.push({ path: f.path, line: i + 1, text: lines[i], col: m.index, matches, matchLen: m[0].length })
        if (hits.length >= limit) return hits
      }
    }
    return hits
  }

  /* Compute a query→replacement pass across the workspace (or one file when
     `scopePath` is set) and hand each changed file's new text to `apply` —
     main.ts routes it through applyAgentEdit so open models get an undoable
     edit and nothing touches disk until the user saves. Returns the files that
     would change and the number of replacements. */
  function replaceAll(
    query: string,
    replacement: string,
    opts: SearchOptions,
    scopePath: string | undefined,
    apply: (path: string, next: string) => void,
  ): { files: string[]; count: number } {
    const re = searchRegex(query, opts)
    const touched: string[] = []
    let count = 0
    if (!re) return { files: touched, count }
    for (const f of files.values()) {
      if (f.binary || !f.content) continue
      if (isDistPath(f.path)) continue
      if (scopePath !== undefined && f.path !== scopePath) continue
      re.lastIndex = 0
      let fileCount = 0
      const next = f.content.replace(re, (match, ...rest) => {
        fileCount++
        count++
        if (!opts.regex) return opts.preserveCase ? adjustCase(match, replacement) : replacement
        /* Replacer args: groups…, offset, line, namedGroups? */
        const named = typeof rest[rest.length - 1] === 'object' && rest[rest.length - 1] !== null
          ? rest.pop() as Record<string, string> : undefined
        const line = rest.pop() as unknown as string
        const offset = rest.pop() as unknown as number
        const groups = rest.filter((a): a is string => typeof a === 'string')
        const expanded = expandReplacement(replacement, match, offset, line, groups, named)
        return opts.preserveCase ? adjustCase(match, expanded) : expanded
      })
      if (fileCount > 0) {
        apply(f.path, next)
        touched.push(f.path)
      }
    }
    return { files: touched, count }
  }
  return {
    get roots() { return roots },
    get files() { return files },
    get isRealDirectory() { return roots.some((r) => !!r.handle) },
    get rootHandle() { return roots[0]?.handle ?? null },
    get rootName() { return roots[0]?.name ?? 'untitled' },
    get displayName() {
      if (!roots.length) return 'untitled'
      if (roots.length === 1) return roots[0].name
      return `${roots[0].name} + ${roots.length - 1}`
    },
    get identity() {
      return roots.map((r) => r.name).join('|')
    },
    onChange,
    emit,
    clearWorkspace,
    openDirectory,
    addDirectory,
    addLazyFiles,
    refreshDirectory,
    applyRefresh,
    openRealFiles,
    addRealFiles,
    addFiles,
    get,
    ensureLoaded,
    paths,
    isDirty,
    save,
    rootFor,
    delete: deleteFile,
    rename,
    create,
    createFolder,
    toggleDir,
    isCollapsed,
    reveal,
    toggleRoot,
    isRootCollapsed,
    collapseAll,
    treeRoots,
    search,
    replaceAll,
  }
}
