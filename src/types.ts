import type { ReasoningEffort } from './ollama'
import type { ThemeName } from './monaco/monaco'
import type { DiffStat } from './source-control'
import type { WsFile } from './workspace/types'
import type { GitFileEntry } from './host/types'

export interface Settings {
  model: string
  reasoning: ReasoningEffort
  core: Record<string, unknown>
}

export interface UiState {
  chatCollapsed: boolean
  sidebarCollapsed: boolean
  chatWidth: number
  sidebarWidth: number
  theme: ThemeName
}

export interface ToastAction {
  label: string
  onClick: () => void
}

export interface CursorEntry { path: string; lineNumber: number; column: number }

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
}

export interface Session {
  root: string
  tabs: string[]
  active: string | null
}

export type MenuEntry =
  | { sep: true }
  | {
    sep?: false
    label: string
    shortcut?: string
    title?: string
    disabled?: boolean
    run: () => void
  }

export interface Segment { text: string; kind: 'plain' | 'match' | 'ins' }

export interface QuickItem {
  path: string
  label: string
  dir: string
}

export type ViewName = 'explorer' | 'search' | 'scm'

export interface RelaunchState {
  hostPath: string | null
  tabs?: string[]
  active?: string | null
}

export type ShellBridge = {
  status(): Promise<{ outdated: boolean; builtAt: number | null }>
  rebuild(): Promise<{ ok: boolean; error?: string }>
  relaunch(): Promise<{ ok: boolean }>
  restoreState?(): Promise<RelaunchState | null>
  minimize?(): void
  toggleMaximize?(): void
  close?(): void
  newWindow?(): void
}
