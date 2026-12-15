
export interface WsFile {
  path: string
  name: string
  content: string
  original: string
  handle?: FileSystemFileHandle
  binary?: boolean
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
  text: string
  col: number
  matches: number
  matchLen: number
}

export interface SearchOptions {
  caseSensitive?: boolean
  wholeWord?: boolean
  regex?: boolean
  preserveCase?: boolean
}

export interface RefreshFile {
  path: string
  content?: string
  handle?: FileSystemFileHandle
  binary?: boolean
  lazy?: boolean
}

export interface RefreshStats {
  opened: number
  added: number
  changed: number
  removed: number
  kept: number
  skipped: number
}

export interface WorkspaceRoot {
  name: string
  handle: FileSystemDirectoryHandle | null
  hostPath?: string
}

export interface WorkspaceEntryInfo {
  path: string
  name: string
  kind: 'file' | 'directory'
  size?: number
  lastModified?: number
  binary?: boolean
  dirty?: boolean
  loaded?: boolean
  children?: number
}

export interface WorkspaceDirectoryEntry {
  path: string
  name: string
  kind: 'file' | 'directory'
}

export interface WorkspaceFileFolder {
  path: string
}

export interface WorkspaceFile {
  folders: WorkspaceFileFolder[]
  extensions?: { recommendations?: string[] }
  settings?: Record<string, unknown>
}
