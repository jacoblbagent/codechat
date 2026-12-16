
import { BASE, BRIDGE, LAST_KEY } from './constants'
import { joinPath } from '../../lib/paths'

export { joinPath }
import type { HostEntry, HostInfo, HostTree, HostOpen, HostPaths, HostFileHandleLike, HostDirectoryHandleLike, GitStatus, GitCommitEntry } from './types'

async function request<ResultType>(route: string, init?: RequestInit): Promise<ResultType> {
  if (!BRIDGE) throw new Error('Host folders are only available from the dev server')
  const response = await fetch(`${BASE}/api/host/${route}`, init)
  if (!response.ok) {
    let message = response.statusText || `HTTP ${response.status}`
    try {
      const body = (await response.json()) as { error?: string }
      if (body?.error) message = body.error
    } catch {
    }
    throw new Error(message)
  }
  return (await response.json()) as ResultType
}

function post<ResultType>(route: string, body: unknown): Promise<ResultType> {
  return request<ResultType>(route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

let infoPromise: Promise<HostInfo | null> | null = null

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

export async function hostList(directoryPath: string): Promise<{ path: string; parent: string | null; entries: HostEntry[] }> {
  return request(`list?path=${encodeURIComponent(directoryPath)}`)
}

export async function hostTree(directoryPath: string): Promise<HostTree> {
  return request(`tree?path=${encodeURIComponent(directoryPath)}`)
}

export async function hostPaths(directoryPath: string): Promise<HostPaths> {
  return request(`paths?path=${encodeURIComponent(directoryPath)}`)
}

export async function hostOpenFile(path: string): Promise<HostOpen> {
  return request(`open?path=${encodeURIComponent(path)}`)
}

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
  }
}

export function forgetHostPath(): void {
  try {
    localStorage.removeItem(LAST_KEY)
  } catch {
  }
}

/* ── handles ─────────────────────────────────────────────────── */

function createHostFileHandle(initialPath: string): HostFileHandleLike {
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
      const response = await fetch(`${BASE}/api/host/read?path=${encodeURIComponent(path)}`)
      if (!response.ok) throw new Error(`Could not read ${path.split('/').pop() || path}`)
      return new File([await response.arrayBuffer()], path.split('/').pop() || path, { type: 'application/octet-stream' })
    },

    async createWritable(): Promise<{ write(data: string | Blob): Promise<void>; close(): Promise<void>; abort(): Promise<void> }> {
      const chunks: Array<string | Blob> = []
      return {
        write: async (data: string | Blob) => {
          chunks.push(data)
        },
        close: async () => {
          if (chunks.every((chunk): chunk is string => typeof chunk === 'string')) {
            await post('write', { path, content: chunks.join('') })
            return
          }
          const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer())
          let binary = ''
          for (let offset = 0; offset < bytes.length; offset += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
          }
          await post('write', { path, contentBase64: btoa(binary) })
        },
        abort: async () => {
          chunks.length = 0
        },
      }
    },

    async move(newName: string): Promise<void> {
      const newPath = toSibling(newName)
      await post('rename', { from: path, to: newPath })
      path = newPath
    },
  }
}

function createHostDirectoryHandle(initialPath: string): HostDirectoryHandleLike {
  let path = initialPath
  const toSibling = (newName: string): string => {
    const separatorIndex = path.lastIndexOf('/')
    return separatorIndex < 0 ? newName : `${path.slice(0, separatorIndex)}/${newName}`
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

    async getFileHandle(name: string, _options?: { create?: boolean }): Promise<HostFileHandleLike> {
      return createHostFileHandle(joinPath(path, name))
    },

    async removeEntry(name: string, options?: { recursive?: boolean }): Promise<void> {
      await post('delete', { path: joinPath(path, name), recursive: !!options?.recursive })
    },

    async move(newName: string): Promise<void> {
      const newPath = toSibling(newName)
      await post('rename', { from: path, to: newPath })
      path = newPath
    },
  }
}

export function hostDirectoryHandle(path: string): FileSystemDirectoryHandle {
  return createHostDirectoryHandle(path) as unknown as FileSystemDirectoryHandle
}

export function hostRootOf(handle: FileSystemDirectoryHandle | null): string {
  const h = handle as { isHostHandle?: boolean; path?: string } | null
  return h?.isHostHandle === true && typeof h.path === 'string' ? h.path : ''
}

export function hostFileHandle(path: string): FileSystemFileHandle {
  return createHostFileHandle(path) as unknown as FileSystemFileHandle
}

/* ── git (dev server only) ─────────────────────────────────────────── */

export function gitStatus(directoryPath: string): Promise<GitStatus> {
  return request<GitStatus>(`git-status?path=${encodeURIComponent(directoryPath)}`)
}

export function gitFileDiff(
  directoryPath: string,
  file: string,
  staged: boolean,
  origPath?: string,
): Promise<{ binary: boolean; original: string; modified: string }> {
  const origQuery = origPath ? `&orig=${encodeURIComponent(origPath)}` : ''
  return request(`git-file?path=${encodeURIComponent(directoryPath)}&file=${encodeURIComponent(file)}&staged=${staged ? '1' : '0'}${origQuery}`)
}

export function gitLog(directoryPath: string, limit = 30): Promise<{ commits: GitCommitEntry[] }> {
  return request(`git-log?path=${encodeURIComponent(directoryPath)}&limit=${limit}`)
}

export function gitIgnored(directoryPath: string): Promise<{ ignored: string[] }> {
  return request<{ ignored: string[] }>(`git-ignored?path=${encodeURIComponent(directoryPath)}`)
}

export function gitStage(directoryPath: string, file?: string): Promise<{ ok: true }> {
  return post('git-stage', { path: directoryPath, file })
}

export function gitUnstage(directoryPath: string, file?: string): Promise<{ ok: true }> {
  return post('git-unstage', { path: directoryPath, file })
}

export function gitDiscard(directoryPath: string, file: string): Promise<{ ok: true }> {
  return post('git-discard', { path: directoryPath, file })
}

export function gitCommit(directoryPath: string, message: string): Promise<{ ok: true; output: string }> {
  return post('git-commit', { path: directoryPath, message })
}

export async function hostReadFile(path: string): Promise<string> {
  if (!BRIDGE) throw new Error('Host folders are only available from the dev server')
  const response = await fetch(`${BASE}/api/host/read?path=${encodeURIComponent(path)}`)
  if (!response.ok) throw new Error(response.statusText || `HTTP ${response.status}`)
  return response.text()
}
