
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
  skippedDirs?: string[]
}

export interface HostOpen {
  file: string
  root: string
  path: string
}

export interface HostPaths {
  root: string
  name: string
  files: Array<{ path: string; binary?: boolean }>
  skipped: number
  truncated: boolean
}

export interface HostFileHandleLike {
  kind: 'file'
  path: string
  isHostHandle: true
  name: string
  getFile(): Promise<File>
  createWritable(): Promise<{ write(data: string | Blob): Promise<void>; close(): Promise<void>; abort(): Promise<void> }>
  move(newName: string): Promise<void>
}

export interface HostDirectoryHandleLike {
  kind: 'directory'
  path: string
  isHostHandle: true
  name: string
  values(): AsyncGenerator<HostDirectoryHandleLike>
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<HostDirectoryHandleLike>
  getFileHandle(name: string, options?: { create?: boolean }): Promise<HostFileHandleLike>
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>
  move(newName: string): Promise<void>
}

export interface GitFileEntry {
  path: string
  origPath?: string
  status: string
  added: number
  removed: number
}

export interface GitStatus {
  repo: boolean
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

export type HostWorkspace = ReturnType<typeof import('../../workspace').createWorkspace>

export interface HostSession {
  root: string
  tabs: string[]
  active: string | null
}
