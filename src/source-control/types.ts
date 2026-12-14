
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
