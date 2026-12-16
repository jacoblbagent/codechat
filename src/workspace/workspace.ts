
import { BINARY_EXT, SKIP_DIRS, MAX_BYTES } from './constants'
import type {
  WsFile,
  TreeNode,
  SearchHit,
  SearchOptions,
  RefreshFile,
  RefreshStats,
  WorkspaceRoot,
  WorkspaceEntryInfo,
  WorkspaceDirectoryEntry,
} from './types'

export function searchRegex(query: string, options: SearchOptions = {}): RegExp | null {
  const trimmedQuery = query.trim()
  if (!trimmedQuery) return null
  const pattern = options.regex ? trimmedQuery : trimmedQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const wrapped = options.wholeWord ? `\\b(?:${pattern})\\b` : pattern
  try {
    return new RegExp(wrapped, options.caseSensitive ? 'g' : 'gi')
  } catch {
    return null
  }
}

export function expandReplacement(
  replacement: string,
  match: string,
  offset: number,
  line: string,
  groups: string[],
  named: Record<string, string> | undefined,
): string {
  let result = ''
  for (let index = 0; index < replacement.length; index++) {
    const character = replacement[index]
    if (character !== '$') { result += character; continue }
    const next = replacement[index + 1]
    if (next === '$') { result += '$'; index++; continue }
    if (next === '&') { result += match; index++; continue }
    if (next === '`') { result += line.slice(0, offset); index++; continue }
    if (next === "'") { result += line.slice(offset + match.length); index++; continue }
    if (next === '<') {
      const close = replacement.indexOf('>', index + 2)
      if (close !== -1) {
        const name = replacement.slice(index + 2, close)
        result += named?.[name] ?? ''
        index = close
        continue
      }
    }
    const digits = /^\d{1,2}/.exec(replacement.slice(index + 1))?.[0]
    if (digits) {
      const groupNumber = Number(digits)
      result += groupNumber >= 1 && groupNumber <= groups.length ? (groups[groupNumber - 1] ?? '') : `$${digits}`
      index += digits.length
      continue
    }
    result += '$'
  }
  return result
}

export function adjustCase(match: string, replacement: string): string {
  if (/[A-Za-z]/.test(match) && match === match.toUpperCase()) return replacement.toUpperCase()
  if (/^[A-Z]/.test(match) && match.slice(1) === match.slice(1).toLowerCase()) {
    return replacement.charAt(0).toUpperCase() + replacement.slice(1)
  }
  return replacement
}

export function isDistPath(path: string): boolean {
  // `dist`, `dist_electron`, `dist-electron`, `dist2`, ... — but not `distance`
  // (a letter right before or after "dist" means it's a different word).
  return /(^|[^A-Za-z])dist([^A-Za-z]|$)/.test(path)
}

function extensionFor(name: string): string {
  const lastDotIndex = name.lastIndexOf('.')
  return lastDotIndex < 0 ? '' : name.slice(lastDotIndex + 1).toLowerCase()
}

function isBinaryName(name: string): boolean {
  return BINARY_EXT.has(extensionFor(name))
}

export function canOpenDirectory(): boolean {
  return typeof (window as any).showDirectoryPicker === 'function'
}

export async function directoryPermission(handle: FileSystemDirectoryHandle): Promise<PermissionState> {
  const handleLike = handle as any
  if (typeof handleLike.queryPermission !== 'function') return 'granted'
  try {
    return (await handleLike.queryPermission({ mode: 'readwrite' })) as PermissionState
  } catch {
    return 'denied'
  }
}

export async function requestDirectoryPermission(handle: FileSystemDirectoryHandle): Promise<PermissionState> {
  const handleLike = handle as any
  if (typeof handleLike.requestPermission !== 'function') return 'granted'
  try {
    return (await handleLike.requestPermission({ mode: 'readwrite' })) as PermissionState
  } catch {
    return 'denied'
  }
}

export function createWorkspace() {
  let roots: WorkspaceRoot[] = []
  const files = new Map<string, WsFile>()
  const collapsedRoots = new Set<string>()
  const expanded = new Set<string>()
  const emptyDirs = new Set<string>()
  const lazyRoots = new Set<string>()
  const listeners: Array<() => void> = []

  /* ── events ───────────────────────────────────────────────── */
  function onChange(listener: () => void): void {
    listeners.push(listener)
  }
  function emit(): void {
    for (const listener of listeners) listener()
  }

  /* ── directory access ─────────────────────────────────────── */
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

  function uniqueRootName(name: string): string {
    const taken = new Set(roots.map((rootCandidate) => rootCandidate.name))
    if (!taken.has(name)) return name
    let suffix = 2
    while (taken.has(`${name}-${suffix}`)) suffix++
    return `${name}-${suffix}`
  }

  function clearWorkspace(): void {
    files.clear()
    expanded.clear()
    emptyDirs.clear()
    lazyRoots.clear()
    collapsedRoots.clear()
    roots = []
    emit()
  }

  async function openDirectory(
    existing?: FileSystemDirectoryHandle,
  ): Promise<{ handle: FileSystemDirectoryHandle; opened: number; skipped: number }> {
    const directoryHandle = await pickDirectoryHandle(existing)
    files.clear()
    expanded.clear()
    emptyDirs.clear()
    lazyRoots.clear()
    collapsedRoots.clear()
    const rootName = uniqueRootName(directoryHandle.name || 'workspace')
    roots = [{ name: rootName, handle: directoryHandle }]
    const { files: readFiles, opened, skipped } = await readDirectory(directoryHandle, rootName)
    for (const file of readFiles) putEntry(file)
    emit()
    return { handle: directoryHandle, opened, skipped }
  }

  async function addDirectory(
    existing?: FileSystemDirectoryHandle,
  ): Promise<{ handle: FileSystemDirectoryHandle; opened: number; skipped: number }> {
    const directoryHandle = await pickDirectoryHandle(existing)
    const rootName = uniqueRootName(directoryHandle.name || 'workspace')
    roots.push({ name: rootName, handle: directoryHandle })
    const { files: readFiles, opened, skipped } = await readDirectory(directoryHandle, rootName)
    for (const file of readFiles) putEntry(file)
    emit()
    return { handle: directoryHandle, opened, skipped }
  }

  async function readDirectory(
    directoryHandle: FileSystemDirectoryHandle,
    rootName?: string,
  ): Promise<{ files: RefreshFile[]; opened: number; skipped: number }> {
    const prefixOf = (relativePath: string): string => (rootName ? `${rootName}/${relativePath}` : relativePath)
    const files: RefreshFile[] = []
    let opened = 0
    let skipped = 0
    const pending: Array<{ path: string; handle: any }> = []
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
    await walk(directoryHandle, '')
    const POOL = 16
    let index = 0
    const readOne = async (): Promise<void> => {
      while (index < pending.length) {
        const { path, handle } = pending[index++]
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
    files.sort((first, second) => first.path.localeCompare(second.path))
    return { files, opened, skipped }
  }

  function putEntry(file: RefreshFile): void {
    if (file.binary) putBinary(file.path, file.handle)
    else put(file.path, file.content ?? '', file.handle)
    if (file.lazy) {
      const entry = files.get(file.path)
      if (entry) entry.lazy = true
    }
  }

  function addLazyFiles(prefix: string, entries: Array<{ path: string; binary?: boolean; handle?: FileSystemFileHandle }>): void {
    const root = prefix.replace(/\/+$/, '') + '/'
    lazyRoots.add(root)
    for (const e of entries) {
      const path = root + e.path
      if (files.has(path)) continue
      putEntry({ path, content: '', binary: e.binary, handle: e.handle, lazy: true })
    }
    emit()
  }

  async function refreshDirectory(): Promise<RefreshStats | null> {
    const handleRoots = roots.filter((rootCandidate) => !!rootCandidate.handle)
    if (!handleRoots.length) return null
    const stats: RefreshStats = { opened: 0, added: 0, changed: 0, removed: 0, kept: 0, skipped: 0 }
    for (const root of handleRoots) {
      const { files: readFiles, opened, skipped } = await readDirectory(root.handle as FileSystemDirectoryHandle, root.name)
      const refreshResult = applyRefresh(readFiles, skipped, root.name)
      stats.opened += opened
      stats.added += refreshResult.added
      stats.changed += refreshResult.changed
      stats.removed += refreshResult.removed
      stats.kept += refreshResult.kept
      stats.skipped += refreshResult.skipped
    }
    return stats
  }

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

  async function addFiles(list: FileList | File[]): Promise<number> {
    const fileArray = Array.from(list)
    if (!fileArray.length) return 0
    const groups = new Map<string, File[]>()
    for (const file of fileArray) {
      const relativePath = (file as any).webkitRelativePath as string | undefined
      const topDirectory = relativePath ? relativePath.split('/')[0] : 'workspace'
      const bucket = groups.get(topDirectory) ?? []
      bucket.push(file)
      groups.set(topDirectory, bucket)
    }
    let addedCount = 0
    for (const [topDirectory, files] of groups) {
      let root = roots.find((rootCandidate) => rootCandidate.name === topDirectory)
      if (!root) {
        const rootName = uniqueRootName(topDirectory || 'workspace')
        root = { name: rootName, handle: null }
        roots.push(root)
      }
      for (const file of files) {
        const relativePath = (file as any).webkitRelativePath as string | undefined
        const rest = relativePath ? relativePath.slice(relativePath.indexOf('/') + 1) : file.name
        if (isBinaryName(file.name) || file.size > MAX_BYTES) {
          putBinary(`${root.name}/${rest}`, undefined, file.size)
          continue
        }
        put(`${root.name}/${rest}`, await file.text())
        addedCount++
      }
    }
    emit()
    return addedCount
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

  async function ensureLoaded(path: string): Promise<void> {
    const entry = files.get(path)
    if (!entry || !entry.lazy) return
    if (entry.binary || !entry.handle) {
      entry.lazy = false
      return
    }
    const disk = await (entry.handle as any).getFile()
    const text = await disk.text()
    entry.content = text
    entry.original = text
    entry.lazy = false
  }

  function paths(): string[] {
    return [...files.keys()].sort((first, second) => first.localeCompare(second))
  }

  function isDirty(path: string): boolean {
    const entry = files.get(path)
    return !!entry && entry.content !== entry.original
  }

  async function save(path: string, content: string): Promise<'disk' | 'memory'> {
    const entry = files.get(path)
    if (!entry) return 'memory'
    entry.content = content
    if (entry.handle) {
      const writable = await (entry.handle as any).createWritable()
      await writable.write(content)
      await writable.close()
      entry.original = content
      emit()
      return 'disk'
    }
    entry.original = content
    emit()
    return 'memory'
  }

  function rootFor(path: string): { root: WorkspaceRoot; rel: string } | null {
    const slashIndex = path.indexOf('/')
    if (slashIndex < 0) {
      const root = roots[0]
      return root ? { root, rel: path } : null
    }
    const rootName = path.slice(0, slashIndex)
    const root = roots.find((rootCandidate) => rootCandidate.name === rootName)
    if (!root) return null
    return { root, rel: path.slice(slashIndex + 1) }
  }

  function cleanEntryPath(input: string, label = 'path'): string {
    const normalized = input.replace(/\\/g, '/').trim().replace(/^\/+|\/+$/g, '')
    if (!normalized) throw new Error(`${label} is required`)
    if (normalized.includes('\u0000')) throw new Error(`${label} contains an invalid character`)
    const parts = normalized.split('/')
    if (parts.some((part) => !part || part === '.' || part === '..')) {
      throw new Error(`${label} must stay inside the workspace`)
    }
    return parts.join('/')
  }

  function resolveNewEntryPath(input: string): string {
    const normalized = cleanEntryPath(input)
    const rooted = roots.some(
      (rootCandidate) => normalized === rootCandidate.name || normalized.startsWith(`${rootCandidate.name}/`),
    )
    if (rooted || !roots.length) return normalized
    return `${roots[0].name}/${normalized}`
  }

  function parentOf(path: string): string {
    const slashIndex = path.lastIndexOf('/')
    return slashIndex < 0 ? '' : path.slice(0, slashIndex)
  }

  function rootAndRel(path: string): { root: WorkspaceRoot; rel: string } | null {
    const exactRoot = roots.find((rootCandidate) => rootCandidate.name === path)
    if (exactRoot) return { root: exactRoot, rel: '' }
    return rootFor(path)
  }

  function allDirectoryPaths(): string[] {
    const directories = new Set<string>()
    for (const root of roots) directories.add(root.name)
    for (const directory of emptyDirs) directories.add(directory)
    for (const filePath of files.keys()) {
      const parts = filePath.split('/')
      let current = ''
      for (let index = 0; index < parts.length - 1; index++) {
        current = current ? `${current}/${parts[index]}` : parts[index]
        directories.add(current)
      }
    }
    return [...directories].sort((first, second) => first.localeCompare(second))
  }

  function entryKind(path: string, directoryPaths = allDirectoryPaths()): 'file' | 'directory' | null {
    if (files.has(path)) return 'file'
    if (directoryPaths.includes(path)) return 'directory'
    return null
  }

  function directoryEntries(pathInput: string): WorkspaceDirectoryEntry[] {
    const path = pathInput ? cleanEntryPath(pathInput) : ''
    const directories = allDirectoryPaths()
    if (path && !directories.includes(path)) {
      if (files.has(path)) throw new Error(`${path} is a file, not a folder`)
      throw new Error(`no such folder: ${path}`)
    }
    const children = new Map<string, WorkspaceDirectoryEntry>()
    for (const directory of directories) {
      if (directory === path || parentOf(directory) !== path) continue
      children.set(directory, { path: directory, name: directory.split('/').pop()!, kind: 'directory' })
    }
    for (const filePath of files.keys()) {
      if (parentOf(filePath) !== path || children.has(filePath)) continue
      children.set(filePath, { path: filePath, name: filePath.split('/').pop()!, kind: 'file' })
    }
    return [...children.values()].sort((first, second) => {
      if (first.kind !== second.kind) return first.kind === 'directory' ? -1 : 1
      return first.name.localeCompare(second.name, undefined, { numeric: true })
    })
  }

  async function statPath(pathInput: string): Promise<WorkspaceEntryInfo | null> {
    const path = cleanEntryPath(pathInput)
    const file = files.get(path)
    if (file) {
      const info: WorkspaceEntryInfo = {
        path,
        name: file.name,
        kind: 'file',
        binary: !!file.binary,
        dirty: file.content !== file.original,
        loaded: !file.lazy,
      }
      if (file.handle) {
        try {
          const diskFile = await file.handle.getFile()
          info.size = diskFile.size
          info.lastModified = diskFile.lastModified
        } catch {
          // The in-memory entry is still useful when the backing file is gone.
        }
      }
      if (info.size === undefined && !file.binary && !file.lazy) {
        info.size = new TextEncoder().encode(file.content).length
      }
      return info
    }
    if (!allDirectoryPaths().includes(path)) return null
    return {
      path,
      name: path.split('/').pop()!,
      kind: 'directory',
      children: directoryEntries(path).length,
    }
  }

  async function directoryHandleAt(path: string, create: boolean): Promise<any | null> {
    const located = rootAndRel(path)
    if (!located?.root.handle) return null
    let directoryHandle: any = located.root.handle
    if (!located.rel) return directoryHandle
    for (const part of located.rel.split('/')) {
      directoryHandle = await directoryHandle.getDirectoryHandle(part, create ? { create: true } : undefined)
    }
    return directoryHandle
  }

  async function writeFileToDisk(path: string, data: string | Blob): Promise<FileSystemFileHandle | undefined> {
    const parentPath = parentOf(path)
    if (!parentPath) return undefined
    const directoryHandle = await directoryHandleAt(parentPath, true)
    if (!directoryHandle) return undefined
    const name = path.split('/').pop()!
    const fileHandle = (await directoryHandle.getFileHandle(name, { create: true })) as FileSystemFileHandle
    const writable = await fileHandle.createWritable()
    try {
      await writable.write(data)
      await writable.close()
    } catch (error) {
      try {
        await writable.abort()
      } catch {
        // The original write error is the useful one.
      }
      throw error
    }
    return fileHandle
  }

  async function removeDiskEntry(path: string, recursive: boolean): Promise<boolean> {
    const located = rootAndRel(path)
    if (!located?.root.handle) return false
    const parentPath = parentOf(path)
    if (!parentPath) throw new Error('The workspace root cannot be removed')
    const directoryHandle = await directoryHandleAt(parentPath, false)
    if (!directoryHandle) return false
    await directoryHandle.removeEntry(path.split('/').pop()!, { recursive })
    return true
  }

  async function removePath(
    pathInput: string,
    options: { recursive?: boolean; expect?: 'file' | 'directory' } = {},
  ): Promise<'disk' | 'memory'> {
    const path = cleanEntryPath(pathInput)
    const kind = entryKind(path)
    if (!kind) throw new Error(`${path} is not in the workspace`)
    if (options.expect && kind !== options.expect) {
      throw new Error(`${path} is ${kind === 'file' ? 'a file' : 'a folder'}, not ${options.expect === 'file' ? 'a file' : 'a folder'}`)
    }
    if (roots.some((rootCandidate) => rootCandidate.name === path)) {
      throw new Error('The workspace root cannot be removed')
    }
    if (kind === 'directory' && !options.recursive) {
      const prefix = `${path}/`
      const hasChildren =
        [...files.keys()].some((filePath) => filePath.startsWith(prefix)) ||
        allDirectoryPaths().some((directory) => directory !== path && directory.startsWith(prefix))
      if (hasChildren) throw new Error(`${path} is not empty — pass recursive: true to delete it and its contents`)
    }

    let where: 'disk' | 'memory' = 'memory'
    try {
      if (await removeDiskEntry(path, kind === 'directory' && !!options.recursive)) where = 'disk'
    } catch (error) {
      throw new Error(`Could not delete ${path}: ${(error as Error).message}`)
    }

    if (kind === 'file') {
      files.delete(path)
    } else {
      const prefix = `${path}/`
      for (const filePath of [...files.keys()]) {
        if (filePath.startsWith(prefix)) files.delete(filePath)
      }
      for (const directory of [...emptyDirs]) {
        if (directory === path || directory.startsWith(prefix)) emptyDirs.delete(directory)
      }
      for (const directory of [...expanded]) {
        if (directory === path || directory.startsWith(prefix)) expanded.delete(directory)
      }
      for (const lazyRoot of [...lazyRoots]) {
        if (lazyRoot === prefix || lazyRoot.startsWith(prefix)) lazyRoots.delete(lazyRoot)
      }
    }
    emit()
    return where
  }

  async function deleteFile(path: string): Promise<'disk' | 'memory'> {
    return removePath(path, { expect: 'file' })
  }

  async function copyPath(sourceInput: string, destinationInput: string, preserveState = false): Promise<string> {
    const source = cleanEntryPath(sourceInput, 'source')
    const sourceKind = entryKind(source)
    if (!sourceKind) throw new Error(`${source} is not in the workspace`)
    if (roots.some((rootCandidate) => rootCandidate.name === source)) {
      throw new Error('The workspace root cannot be copied')
    }
    const destination = resolveNewEntryPath(destinationInput)
    if (destination === source) throw new Error('Source and destination are the same path')
    if (entryKind(destination)) throw new Error(`${destination} already exists`)
    if (sourceKind === 'directory' && destination.startsWith(`${source}/`)) {
      throw new Error('A folder cannot be copied inside itself')
    }
    const destinationParent = parentOf(destination)
    if (destinationParent && entryKind(destinationParent) === 'file') {
      throw new Error(`${destinationParent} is a file, not a folder`)
    }

    const destinationRoot = rootAndRel(destination)?.root
    const destinationOnDisk = !!destinationRoot?.handle
    let wroteDestination = false

    try {
      if (sourceKind === 'file') {
        const sourceEntry = files.get(source)!
        if (sourceEntry.lazy) await ensureLoaded(source)
        const fresh = files.get(source)!
        let data: string | Blob = fresh.content
        if (fresh.binary) {
          if (!fresh.handle) {
            if (destinationOnDisk) throw new Error(`${source} is binary but has no readable file behind it`)
            data = ''
          } else {
            data = await fresh.handle.getFile()
          }
        } else if (preserveState) {
          data = fresh.original
        }

        let targetHandle: FileSystemFileHandle | undefined
        if (destinationOnDisk) {
          wroteDestination = true
          targetHandle = await writeFileToDisk(destination, data)
        }
        if (fresh.binary) {
          putBinary(destination, targetHandle)
        } else {
          put(destination, fresh.content, targetHandle)
          if (preserveState) files.get(destination)!.original = fresh.original
        }
      } else {
        const prefix = `${source}/`
        const sourceDirectories = allDirectoryPaths().filter(
          (directory) => directory === source || directory.startsWith(prefix),
        )
        const sourceFiles = [...files.keys()].filter((filePath) => filePath.startsWith(prefix))
        const targetDirectories = sourceDirectories.map(
          (directory) => `${destination}${directory.slice(source.length)}`,
        )

        if (destinationOnDisk) {
          for (const directory of targetDirectories) {
            wroteDestination = true
            await directoryHandleAt(directory, true)
          }
        }

        const copiedFiles: Array<{ sourcePath: string; targetPath: string; handle?: FileSystemFileHandle }> = []
        for (const sourcePath of sourceFiles) {
          const sourceEntry = files.get(sourcePath)!
          if (sourceEntry.lazy) await ensureLoaded(sourcePath)
          const fresh = files.get(sourcePath)!
          let data: string | Blob = fresh.content
          if (fresh.binary) {
            if (!fresh.handle) {
              if (destinationOnDisk) throw new Error(`${sourcePath} is binary but has no readable file behind it`)
              data = ''
            } else {
              data = await fresh.handle.getFile()
            }
          } else if (preserveState) {
            data = fresh.original
          }
          const targetPath = `${destination}${sourcePath.slice(source.length)}`
          const handle = destinationOnDisk ? await writeFileToDisk(targetPath, data) : undefined
          copiedFiles.push({ sourcePath, targetPath, handle })
        }

        for (const directory of targetDirectories) {
          emptyDirs.add(directory)
          expanded.add(directory)
        }
        for (const copied of copiedFiles) {
          const fresh = files.get(copied.sourcePath)!
          if (fresh.binary) {
            putBinary(copied.targetPath, copied.handle)
          } else {
            put(copied.targetPath, fresh.content, copied.handle)
            if (preserveState) files.get(copied.targetPath)!.original = fresh.original
          }
        }
      }
      emit()
      return destination
    } catch (error) {
      if (wroteDestination && destinationOnDisk) {
        try {
          await removeDiskEntry(destination, true)
        } catch {
          // Best-effort rollback; the original error is more useful.
        }
      }
      throw error
    }
  }

  async function movePath(sourceInput: string, destinationInput: string): Promise<string> {
    const source = cleanEntryPath(sourceInput, 'source')
    const sourceKind = entryKind(source)
    if (!sourceKind) throw new Error(`${source} is not in the workspace`)
    const destination = resolveNewEntryPath(destinationInput)
    if (destination === source) return source
    if (entryKind(destination)) throw new Error(`${destination} already exists`)
    if (sourceKind === 'directory' && destination.startsWith(`${source}/`)) {
      throw new Error('A folder cannot be moved inside itself')
    }

    if (parentOf(source) === parentOf(destination)) {
      const newName = destination.slice(destination.lastIndexOf('/') + 1)
      return rename(source, newName)
    }

    await copyPath(source, destination, true)
    try {
      await removePath(source, { recursive: sourceKind === 'directory' })
    } catch (error) {
      try {
        await removePath(destination, { recursive: sourceKind === 'directory' })
      } catch {
        // Best-effort rollback; the original error is more useful.
      }
      throw error
    }
    return destination
  }

  async function rename(path: string, newName: string): Promise<string> {
    const name = newName.trim()
    if (!name) throw new Error('A name is required.')
    if (name === '.' || name === '..' || /[/\\]/.test(name)) {
      throw new Error('Enter a plain name, not a path.')
    }
    const slashIndex = path.lastIndexOf('/')
    if (slashIndex < 0) throw new Error('Root folders cannot be renamed.')
    const parent = path.slice(0, slashIndex)
    const oldName = path.slice(slashIndex + 1)
    if (name === oldName) return path
    const newPath = `${parent}/${name}`
    const prefix = `${path}/`
    const newPrefix = `${newPath}/`

    if (files.has(newPath) || emptyDirs.has(newPath)) {
      throw new Error(`${newPath} already exists.`)
    }
    for (const existingPath of files.keys()) {
      if (existingPath.startsWith(newPrefix)) throw new Error(`${newPath} already exists.`)
    }
    for (const existingPath of emptyDirs) {
      if (existingPath.startsWith(newPrefix)) throw new Error(`${newPath} already exists.`)
    }

    const located = rootFor(path)
    const isFile = files.has(path)
    if (located?.root.handle) {
      try {
        let directoryHandle: any = located.root.handle
        const parentRel = parent.slice(located.root.name.length + 1)
        if (parentRel) {
          for (const part of parentRel.split('/')) directoryHandle = await directoryHandle.getDirectoryHandle(part)
        }
        const child: any = isFile
          ? await directoryHandle.getFileHandle(oldName)
          : await directoryHandle.getDirectoryHandle(oldName)
        if (typeof child.move !== 'function') {
          throw new Error('This browser cannot rename entries in place')
        }
        await child.move(name)
      } catch (err) {
        throw new Error(`Could not rename ${path}: ${(err as Error).message}`)
      }
    }

    const remap = (sourcePath: string): string =>
      sourcePath === path ? newPath : sourcePath.startsWith(prefix) ? newPrefix + sourcePath.slice(prefix.length) : sourcePath
    const moved = new Map<string, WsFile>()
    for (const [existingPath, entry] of files) {
      const next = remap(existingPath)
      if (next !== existingPath) {
        entry.path = next
        entry.name = next.split('/').pop()!
      }
      moved.set(next, entry)
    }
    files.clear()
    for (const [existingPath, entry] of moved) files.set(existingPath, entry)
    for (const existingPath of [...emptyDirs]) {
      const next = remap(existingPath)
      if (next !== existingPath) {
        emptyDirs.delete(existingPath)
        emptyDirs.add(next)
      }
    }
    for (const existingPath of [...expanded]) {
      const next = remap(existingPath)
      if (next !== existingPath) {
        expanded.delete(existingPath)
        expanded.add(next)
      }
    }
    emit()
    return newPath
  }

  async function createFile(path: string, content = ''): Promise<'disk' | 'memory'> {
    let target = path.replace(/^\/+/, '').trim()
    if (!target) throw new Error('A file name is required.')
    if (!roots.some((rootCandidate) => target === rootCandidate.name || target.startsWith(`${rootCandidate.name}/`))) {
      target = roots[0] ? `${roots[0].name}/${target}` : target
    }
    if (files.has(target)) throw new Error(`${target} already exists.`)
    const located = rootFor(target)
    if (located?.root.handle) {
      const relParts = located.rel.split('/')
      const name = relParts.pop() as string
      try {
        let directoryHandle: any = located.root.handle
        for (const part of relParts) directoryHandle = await directoryHandle.getDirectoryHandle(part, { create: true })
        const fileHandle = await directoryHandle.getFileHandle(name, { create: true })
        const writable = await fileHandle.createWritable()
        await writable.write(content)
        await writable.close()
        put(target, content, fileHandle)
        const expandedParts = target.split('/')
        expandedParts.pop()
        let expandedPath = ''
        for (const partName of expandedParts) {
          expandedPath = expandedPath ? `${expandedPath}/${partName}` : partName
          expanded.add(expandedPath)
        }
        emit()
        return 'disk'
      } catch (err) {
        throw new Error(`Could not create ${target} on disk: ${(err as Error).message}`)
      }
    }
    create(target, content)
    return 'memory'
  }

  function create(path: string, content = ''): void {
    let target = path.replace(/^\/+/, '').trim()
    if (!target) throw new Error('A file name is required.')
    if (!roots.some((rootCandidate) => target === rootCandidate.name || target.startsWith(`${rootCandidate.name}/`))) {
      target = roots[0] ? `${roots[0].name}/${target}` : target
    }
    put(target, content)
    const parts = target.split('/')
    parts.pop()
    let currentPath = ''
    for (const partName of parts) {
      currentPath = currentPath ? `${currentPath}/${partName}` : partName
      expanded.add(currentPath)
    }
    emit()
  }

  async function createFolder(path: string): Promise<'disk' | 'memory'> {
    let normalised = path.replace(/^\/+|\/+$/g, '').trim()
    if (!normalised) throw new Error('A folder name is required.')
    if (!roots.some((rootCandidate) => normalised === rootCandidate.name || normalised.startsWith(`${rootCandidate.name}/`))) {
      normalised = roots[0] ? `${roots[0].name}/${normalised}` : normalised
    }
    if (files.has(normalised)) throw new Error(`${normalised} is already a file.`)
    const prefix = `${normalised}/`
    for (const existing of files.keys()) {
      if (existing.startsWith(prefix)) throw new Error(`${normalised} already exists.`)
    }

    emptyDirs.add(normalised)
    const parts = normalised.split('/')
    let currentPath = ''
    for (const part of parts) {
      currentPath = currentPath ? `${currentPath}/${part}` : part
      expanded.add(currentPath)
    }

    const located = rootFor(normalised)
    if (located?.root.handle) {
      try {
        let directoryHandle: any = located.root.handle
        for (const part of located.rel.split('/')) directoryHandle = await directoryHandle.getDirectoryHandle(part, { create: true })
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

  function reveal(path: string): void {
    if (path.includes('/')) {
      const rootName = path.slice(0, path.indexOf('/'))
      collapsedRoots.delete(rootName)
    }
    const parts = path.split('/')
    parts.pop()
    let currentPath = ''
    for (const part of parts) {
      currentPath = currentPath ? `${currentPath}/${part}` : part
      expanded.add(currentPath)
    }
  }

  function toggleRoot(rootName: string): void {
    if (collapsedRoots.has(rootName)) collapsedRoots.delete(rootName)
    else collapsedRoots.add(rootName)
    emit()
  }

  function isRootCollapsed(rootName: string): boolean {
    return collapsedRoots.has(rootName)
  }

  function collapseAll(): void {
    if (!expanded.size) return
    expanded.clear()
    emit()
  }

  /* ── tree ─────────────────────────────────────────────────── */
  function treeRoots(): TreeNode[] {
    const rootNodes: TreeNode[] = []
    const dirIndex = new Map<string, TreeNode>()
    for (const root of roots) {
      const node: TreeNode = { name: root.name, path: root.name, kind: 'dir', children: [] }
      rootNodes.push(node)
      dirIndex.set(root.name, node)
    }

    for (const path of paths()) {
      const slashIndex = path.indexOf('/')
      if (slashIndex < 0) continue
      const rootName = path.slice(0, slashIndex)
      const rootNode = dirIndex.get(rootName)
      if (!rootNode) continue
      const parts = path.slice(slashIndex + 1).split('/')
      let parent = rootNode
      let currentPath = rootName
      for (let index = 0; index < parts.length; index++) {
        const name = parts[index]
        currentPath = `${currentPath}/${name}`
        const isLast = index === parts.length - 1
        if (isLast) {
          parent.children.push({ name, path: currentPath, kind: 'file', children: [] })
        } else {
          let folderNode = dirIndex.get(currentPath)
          if (!folderNode) {
            folderNode = { name, path: currentPath, kind: 'dir', children: [] }
            dirIndex.set(currentPath, folderNode)
            parent.children.push(folderNode)
          }
          parent = folderNode
        }
      }
    }

    for (const dirPath of emptyDirs) {
      const slashIndex = dirPath.indexOf('/')
      if (slashIndex < 0) continue
      const rootName = dirPath.slice(0, slashIndex)
      const rootNode = dirIndex.get(rootName)
      if (!rootNode) continue
      const parts = dirPath.slice(slashIndex + 1).split('/')
      let parent = rootNode
      let currentPath = rootName
      for (const name of parts) {
        currentPath = `${currentPath}/${name}`
        let node = dirIndex.get(currentPath)
        if (!node) {
          node = { name, path: currentPath, kind: 'dir', children: [] }
          dirIndex.set(currentPath, node)
          parent.children.push(node)
        }
        parent = node
      }
    }

    const sort = (nodes: TreeNode[]): void => {
      nodes.sort((firstNode, secondNode) => {
        if (firstNode.kind !== secondNode.kind) return firstNode.kind === 'dir' ? -1 : 1
        return firstNode.name.localeCompare(secondNode.name, undefined, { numeric: true })
      })
      for (const treeNode of nodes) sort(treeNode.children)
    }
    for (const rootNode of rootNodes) sort(rootNode.children)
    return rootNodes
  }

  /* ── search ───────────────────────────────────────────────── */
  function search(query: string, limit = 200, opts: SearchOptions = {}): SearchHit[] {
    const regex = searchRegex(query, opts)
    if (!regex) return []
    const hits: SearchHit[] = []
    for (const entry of files.values()) {
      if (entry.binary || !entry.content) continue
      if (isDistPath(entry.path)) continue
      const lines = entry.content.split('\n')
      for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
        regex.lastIndex = 0
        const match = regex.exec(lines[lineIndex])
        if (!match) continue
        let matches = 1
        regex.lastIndex = match.index + match[0].length
        while (regex.exec(lines[lineIndex]) !== null && matches < 10000) matches++
        if (match[0].length === 0) matches = 1
        hits.push({ path: entry.path, line: lineIndex + 1, text: lines[lineIndex], col: match.index, matches, matchLen: match[0].length })
        if (hits.length >= limit) return hits
      }
    }
    return hits
  }

  function replaceAll(
    query: string,
    replacement: string,
    opts: SearchOptions,
    scopePath: string | undefined,
    apply: (path: string, next: string) => void,
  ): { files: string[]; count: number } {
    const regex = searchRegex(query, opts)
    const touched: string[] = []
    let count = 0
    if (!regex) return { files: touched, count }
    for (const entry of files.values()) {
      if (entry.binary || !entry.content) continue
      if (isDistPath(entry.path)) continue
      if (scopePath !== undefined && entry.path !== scopePath) continue
      regex.lastIndex = 0
      let fileCount = 0
      const next = entry.content.replace(regex, (match, ...rest) => {
        fileCount++
        count++
        if (!opts.regex) return opts.preserveCase ? adjustCase(match, replacement) : replacement
        const named = typeof rest[rest.length - 1] === 'object' && rest[rest.length - 1] !== null
          ? rest.pop() as Record<string, string> : undefined
        const line = rest.pop() as unknown as string
        const offset = rest.pop() as unknown as number
        const groups = rest.filter((captured): captured is string => typeof captured === 'string')
        const expanded = expandReplacement(replacement, match, offset, line, groups, named)
        return opts.preserveCase ? adjustCase(match, expanded) : expanded
      })
      if (fileCount > 0) {
        apply(entry.path, next)
        touched.push(entry.path)
      }
    }
    return { files: touched, count }
  }
  return {
    get roots() { return roots },
    get files() { return files },
    get isRealDirectory() { return roots.some((rootCandidate) => !!rootCandidate.handle) },
    get rootHandle() { return roots[0]?.handle ?? null },
    get rootName() { return roots[0]?.name ?? 'untitled' },
    get displayName() {
      if (!roots.length) return 'untitled'
      if (roots.length === 1) return roots[0].name
      return `${roots[0].name} + ${roots.length - 1}`
    },
    get identity() {
      return roots.map((rootCandidate) => rootCandidate.name).join('|')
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
    resolveNewPath: resolveNewEntryPath,
    directoryPaths: allDirectoryPaths,
    listDirectory: directoryEntries,
    stat: statPath,
    delete: deleteFile,
    deletePath: removePath,
    copy: copyPath,
    move: movePath,
    rename,
    create,
    createFile,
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
