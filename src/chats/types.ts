import type { ReasoningEffort, TokenUsage } from '../ollama'
import type { AgentToolResult } from '../agent'
import type { createSessionIdPopover } from './session-id'

export type ChatStatus = 'idle' | 'ready' | 'busy' | 'error'

export interface ChatContext {
  path: string | null
  language: string
  content: string
  selection: string
  selectionLines: { start: number; end: number } | null
}

/** Configuration for a chat session, including model, reasoning, and context limits. */
export interface ChatConfig {
  maxContextChars: number
  model: string
  reasoning: ReasoningEffort
  agent: boolean
  numCtx: number
}

export interface ChatDeps {
  getContext: () => ChatContext
  getConfig: () => ChatConfig
  toast: (message: string, kind?: 'ok' | 'err') => void
  openSettings: () => void
  runAgentTool: (name: string, argsJson: string) => Promise<AgentToolResult>
  fileExists: (path: string) => boolean
  fileStat: (path: string) => { added: number; removed: number } | null
  /** Uncommitted git stats for the given workspace paths (dev host only). */
  gitStats?: (paths: string[]) => Promise<Record<string, { added: number; removed: number }>>
  openFile: (path: string, line?: number) => void
  listPaths: () => string[]
}

export interface ImageAttachment {
  name: string
  mime: string
  dataUrl: string
}

export interface ChatAttachment {
  code: string
  language: string
  where: string
}

export interface Turn {
  role: 'user' | 'assistant'
  content?: string
  images?: ImageAttachment[]
  attachments?: ChatAttachment[]
  session: ChatSession
  el?: HTMLElement
  bodyEl?: HTMLElement
  done?: boolean
  reasoning?: string
  thinkOpen?: boolean
  thinkStart?: number
  thinkEnd?: number
  segments?: AssistantSegment[]
  usage?: TokenUsage
  toolRounds?: number
}

export type AssistantSegment =
  | { type: 'text'; text: string }
  | { type: 'toolCalls'; calls: ToolCallRecord[] }

export interface ToolCallRecord {
  name: string
  args: string
  ok?: boolean
  output?: string
  running?: boolean
}

export type StoredAssistantSegment =
  | { type: 'text'; text: string }
  | { type: 'toolCalls'; calls: { name: string; args: string; ok?: boolean; output?: string }[] }

export interface StoredTurn {
  role: 'user' | 'assistant'
  content?: string
  images?: ImageAttachment[]
  attachments?: ChatAttachment[]
  /** Legacy single attachment from sessions saved before multi-attach. */
  attachment?: ChatAttachment
  reasoning?: string
  segments?: StoredAssistantSegment[]
  toolCalls?: { name: string; args: string; ok?: boolean; output?: string }[]
  thinkStart?: number
  thinkEnd?: number
  thinkOpen?: boolean
}

export interface StoredSession {
  id: string
  title: string
  draft: string
  tabPinned?: boolean
  pinned?: ChatAttachment[] | ChatAttachment | null
  images?: ImageAttachment[]
  turns: StoredTurn[]
  /** Files the agent rewrote during this chat, with cumulative +/- line counts. */
  changedFiles?: Record<string, { added: number; removed: number }>
  updatedAt?: number
}

export interface StoredState {
  activeId: string
  seq: number
  sessions: StoredSession[]
}

export interface ChatSession {
  id: string
  title: string
  turns: Turn[]
  sig?: string
  updatedAt?: number
  root: HTMLElement
  rendered: boolean
  pinned: ChatAttachment[]
  draft: string
  images: ImageAttachment[]
  streaming: boolean
  tabPinned: boolean
  controller: AbortController | null
  rafPending: boolean
  status: ChatStatus
  stick: boolean
  lastContext?: { chars: number; truncated: boolean }
  /** Files the agent rewrote during this chat, with cumulative +/- line counts. */
  changedFiles: Map<string, { added: number; removed: number }>
}

export interface CtxSegment {
  kind: 'file' | 'selection' | 'pinned'
  label: string
  chars: number
  truncated?: boolean
}

export type UiEl = {
  panel: HTMLElement
  scroll: HTMLElement
  tabs: HTMLElement
  empty: HTMLElement
  input: HTMLTextAreaElement
  send: HTMLButtonElement
  stop: HTMLButtonElement
  model: HTMLElement
  pins: HTMLElement
  imageStrip: HTMLElement
  imagePicker: HTMLInputElement
  filesChanged: HTMLElement
  filesChangedToggle: HTMLButtonElement
  filesChangedCount: HTMLElement
  filesChangedStat: HTMLElement
}

export interface ImageStagerDeps {
  session(): ChatSession
  toast(message: string, kind?: 'ok' | 'err'): void
  persist(): void
  imageStrip: HTMLElement
}

export interface MentionPickerDeps {
  input: HTMLTextAreaElement
  listPaths(): string[]
  fileExists(path: string): boolean
  onAccept?(): void
}

export interface MentionState {
  start: number
  query: string
  index: number
  matches: string[]
  el: HTMLDivElement
}

export interface SessionPersistenceDeps {
  list(): ChatSession[]
  activeId(): string
  seq(): number
  adopt(merged: StoredState): void
  streaming(): boolean
}

export interface TabStripDeps {
  el: HTMLElement
  list(): ChatSession[]
  activeId(): string
  popover(): ReturnType<typeof createSessionIdPopover> | null
  activate(id: string): void
  close(id: string): void
  togglePin(id: string): void
  reorder(ordered: ChatSession[]): void
}

/** Result of `ToolGuard.endRound()`: a note to append to the round's last tool
 *  message, and/or the reason tool use must end for this turn. */
export interface ToolRoundOutcome {
  note?: string
  stop?: string
}
