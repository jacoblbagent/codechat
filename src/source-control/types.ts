import type { GitFileEntry } from '../host'
import type { WsFile } from '../workspace'


export interface CommitFile {
  path: string
  content: string
}

export interface Commit {
  id: string
  message: string
  at: number
  files: CommitFile[]
}

export interface RootState {
  commits: Commit[]
  staged: string[]
}

export interface Stored {
  order: string[]
  roots: Record<string, RootState>
}

export interface DiffStat {
  added: number
  removed: number
}

export interface ScmChange {
  file: WsFile
  stat: DiffStat
}

export interface GitState {
  root: string
  branch: string
  upstream: string
  ahead: number
  behind: number
  staged: GitFileEntry[]
  unstaged: GitFileEntry[]
  untracked: GitFileEntry[]
}

export interface GitHistoryEntry {
  id: string
  subject: string
  at: number
}

export type GitPhase = 'unknown' | 'ready' | 'local'

export interface DiffArgs {
  path: string
  staged: boolean
  origPath?: string
  rootName?: string
}
