
export interface ToolCall {
  id: string
  name: string
  arguments: string
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  tool_calls?: ToolCall[]
  tool_call_id?: string
  images?: string[]
}

export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high'

export interface StreamOptions {
  model?: string
  temperature?: number
  reasoning?: ReasoningEffort
  numCtx?: number
  tools?: unknown[]
  signal?: AbortSignal
  onDelta: (chunk: string) => void
  onReasoning?: (chunk: string) => void
}

export interface ApiErrorShape extends Error {
  status: number
  detail: string
}

export interface TokenUsage {
  promptTokens?: number
  completionTokens?: number
  cachedPromptTokens?: number
}

export interface StreamResult {
  toolCalls: ToolCall[]
  usage?: TokenUsage
}

export interface OllamaModel {
  id: string
  name: string
  context: number
  size: number
  created: number
  parameterSize: string
  quantization: string
}

export interface Cache {
  ts: number
  models: OllamaModel[]
}

export interface WireModel {
  name?: unknown
  modified_at?: unknown
  size?: unknown
  details?: {
    context_length?: unknown
    parameter_size?: unknown
    quantization_level?: unknown
  }
}

export interface ModelFilter {
  query?: string
}

export interface ModelPickerDeps {
  get: () => string
  set: (modelId: string) => void
  onChange?: () => void
  toasts?: (message: string) => void
}

export interface ContextInsightsData {
  model: string
  requestedCtx: number
  modelContext: number
  effectiveCtx: number
  usage?: TokenUsage
  toolRounds: number
  turns: number
  truncated: boolean
  contextChars: number
  maxContextChars: number
}
