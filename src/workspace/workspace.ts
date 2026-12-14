
import { BINARY_EXT, SKIP_DIRS, MAX_BYTES } from './constants'
import type { WsFile, TreeNode, SearchHit, SearchOptions, RefreshFile, RefreshStats, WorkspaceRoot } from './types'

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
  return /(^|[^A-Za-z0-9])dist([^A-Za-z0-9]|$)/.test(path)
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

  async function deleteFile(path: string): Promise<'disk' | 'memory'> {
    if (!files.has(path)) throw new Error(`${path} is not in the workspace`)
    let where: 'disk' | 'memory' = 'memory'
    const located = rootFor(path)
    if (located?.root.handle) {
      const parts = located.rel.split('/')
      const name = parts.pop() as string
      try {
        let directoryHandle: any = located.root.handle
        for (const part of parts) directoryHandle = await directoryHandle.getDirectoryHandle(part)
        await directoryHandle.removeEntry(name)
        where = 'disk'
      } catch (err) {
        throw new Error(`Could not delete ${path}: ${(err as Error).message}`)
      }
    }
    files.delete(path)
    emit()
    return where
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
