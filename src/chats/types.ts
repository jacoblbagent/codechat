import type { ReasoningEffort, TokenUsage, ToolCall } from '../ollama'
import type { AgentToolResult } from '../agent'
import type { createSessionIdPopover } from '../session-id'
import type { createChatPanel } from './panel'

export type ChatStatus = 'idle' | 'ready' | 'busy' | 'error'

export interface ChatContext {
  path: string | null
  language: string
  content: string
  selection: string
  selectionLines: { start: number; end: number } | null
}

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
  openFile: (path: string, line?: number) => void
  listPaths: () => string[]
}

export interface ImageAttachment {
  name: string
  mime: string
  dataUrl: string
}

export interface Turn {
  role: 'user' | 'assistant'
  content?: string
  images?: ImageAttachment[]
  attachment?: { code: string; language: string; where: string }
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
  attachment?: { code: string; language: string; where: string }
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
  pinned: ChatSession['pinned']
  images?: ImageAttachment[]
  turns: StoredTurn[]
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
  pinned: { code: string; language: string; where: string } | null
  draft: string
  images: ImageAttachment[]
  streaming: boolean
  controller: AbortController | null
  rafPending: boolean
  status: ChatStatus
  stick: boolean
  lastContext?: { chars: number; truncated: boolean }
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
  pin: HTMLElement
  pinLabel: HTMLElement
  imageStrip: HTMLElement
  imagePicker: HTMLInputElement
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
  reorder(ordered: ChatSession[]): void
}

export type ChatPanel = ReturnType<typeof createChatPanel>
