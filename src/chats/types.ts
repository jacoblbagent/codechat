import type { ReasoningEffort, TokenUsage, ToolCall } from '../ollama'
import type { AgentToolResult } from '../agents'

export type ChatStatus = 'idle' | 'ready' | 'busy' | 'error'

export interface ChatContext {
  path: string | null
  language: string
  content: string
  selection: string
  /** 1-based line range of `selection`, when there is one. */
  selectionLines: { start: number; end: number } | null
}

export interface ChatConfig {
  maxContextChars: number
  model: string
  reasoning: ReasoningEffort
  /** Agent mode: the model gets workspace tools and may edit files itself. */
  agent: boolean
  /** Context window (tokens) for Ollama's num_ctx. 0 keeps the model's own. */
  numCtx: number
}

export interface ChatDeps {
  getContext: () => ChatContext
  getConfig: () => ChatConfig
  toast: (message: string, kind?: 'ok' | 'err') => void
  openSettings: () => void
  /** Execute one agent tool call against the workspace. Wired in main.ts. */
  runAgentTool: (name: string, argsJson: string) => Promise<AgentToolResult>
  /** True when a (normalized) workspace-relative path exists. */
  fileExists: (path: string) => boolean
  /** Open a (normalized) workspace-relative path in the editor. */
  openFile: (path: string, line?: number) => void
  /** Every workspace-relative path, for the @-mention picker. */
  listPaths: () => string[]
}

/** An image staged in the composer or attached to a sent turn. */
export interface ImageAttachment {
  name: string
  mime: string
  /** JPEG data URL (always downscaled + re-encoded), no raw uploads. */
  dataUrl: string
}

export interface Turn {
  role: 'user' | 'assistant'
  /** User turns: the message text. Assistant turns: unused — see `segments`. */
  content?: string
  /** User turns only: image attachments carried by this turn. */
  images?: ImageAttachment[]
  /** User turns only: the Ctrl+L code chunk this message carried. */
  attachment?: { code: string; language: string; where: string }
  /** The conversation this turn belongs to. */
  session: ChatSession
  el?: HTMLElement
  bodyEl?: HTMLElement
  /** Set once the stream has finished, so late rAF renders can't strip the footer. */
  done?: boolean
  /** Reasoning streamed before the answer, when the model emitted any. */
  reasoning?: string
  /** Whether the reasoning panel is expanded; unset follows the streaming state. */
  thinkOpen?: boolean
  /** Bounds of the thinking phase, for the "Thought for 2.1s" label. */
  thinkStart?: number
  thinkEnd?: number
  /** Assistant turns: the ordered text/tool-call segments, in model order. */
  segments?: AssistantSegment[]
  /** Token usage reported on the final round, kept in memory for the insights popover. */
  usage?: TokenUsage
  /** Agent-mode tool rounds in this turn (0 in plain chat). */
  toolRounds?: number
}

/** One ordered piece of an assistant turn: streamed text, or a tool-call group. */
export type AssistantSegment =
  | { type: 'text'; text: string }
  | { type: 'toolCalls'; calls: ToolCallRecord[] }

/** One tool invocation, kept for rendering. */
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

/** One session as it is stored. Transient state (streaming, scroll) is not kept. */
export interface StoredTurn {
  role: 'user' | 'assistant'
  /** User turns only: the message text. */
  content?: string
  /** User turns only: image attachments, kept so the bubble renders after a reload. */
  images?: ImageAttachment[]
  /** User turns only: the Ctrl+L chunk this message carried, kept so the bubble renders after a reload. */
  attachment?: { code: string; language: string; where: string }
  reasoning?: string
  /** Assistant turns: the ordered text/tool-call segments, kept so they render after a reload. */
  segments?: StoredAssistantSegment[]
  /** @deprecated legacy form (pre-segments); migrated on load. */
  toolCalls?: { name: string; args: string; ok?: boolean; output?: string }[]
  thinkStart?: number
  thinkEnd?: number
  /** Whether the thinking panel was expanded (unset = default by state). */
  thinkOpen?: boolean
}

export interface StoredSession {
  id: string
  title: string
  draft: string
  pinned: ChatSession['pinned']
  /** Unsent images staged in the composer. */
  images?: ImageAttachment[]
  turns: StoredTurn[]
  /** Last time the stored content changed — the merge key when the host bridge
   *  shares this state between origins (Electron, tailnet browser). */
  updatedAt?: number
}

export interface StoredState {
  activeId: string
  seq: number
  sessions: StoredSession[]
}

/**
 * One conversation, and everything that must not leak into another one.
 *
 * Sessions are isolated by construction rather than by remembering to reset
 * things: the transcript, the in-flight request and its abort handle, the
 * Ctrl+L attachment, the composer draft and the DOM subtree all live here.
 * `send()` captures its session before its first
 * `await`, so switching tabs mid-stream cannot route a chunk, an error, a
 * toast or a scroll into whichever conversation happens to be on screen.
 */
export interface ChatSession {
  id: string
  title: string
  turns: Turn[]
  /** Signature of the last-serialized stored form, and when it last changed —
   *  this is what keeps the host-file merge picking the actually-newer side. */
  sig?: string
  updatedAt?: number
  /** This session's own scroll container — exactly one is visible at a time. */
  root: HTMLElement
  /** Transcript DOM is built on first activation, so restoring 20 sessions does
   *  not render 20 transcripts at boot. */
  rendered: boolean
  pinned: { code: string; language: string; where: string } | null
  draft: string
  /** Images staged in the composer, unsent — carried per session. */
  images: ImageAttachment[]
  streaming: boolean
  controller: AbortController | null
  rafPending: boolean
  status: ChatStatus
  /** Auto-scroll only while the user is at (or near) the bottom. Flipped off by
   *  any scroll-up gesture, back on when they return to the bottom. */
  stick: boolean
  /** Chars of context the last send carried, and whether it was truncated. */
  lastContext?: { chars: number; truncated: boolean }
}

/** One source feeding the next request, with its exact size. */
export interface CtxSegment {
  kind: 'file' | 'selection' | 'pinned'
  label: string
  chars: number
  truncated?: boolean
}
