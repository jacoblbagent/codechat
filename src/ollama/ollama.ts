/**
 * Ollama client — talks to the local Ollama daemon through its native
 * /api/chat endpoint (newline-delimited JSON streaming). The OpenAI
 * compatibility endpoint ignores `options.num_ctx`, so the native endpoint is
 * what makes the context-window selector real. No key, no cloud: the model
 * runs on this machine.
 *
 * Endpoint resolution:
 *  - `VITE_OLLAMA_URL` at build time always wins;
 *  - on plain loopback (localhost / 127.0.0.1), straight to :11434;
 *  - anywhere else (e.g. the tailnet hostname), same-origin `/ollama`,
 *    which the dev/preview server proxies to 127.0.0.1:11434 — a remote
 *    browser can't reach this machine's loopback directly, and a foreign
 *    origin would need OLLAMA_ORIGINS on the daemon.
 */

const ENV_BASE = (import.meta.env.VITE_OLLAMA_URL as string | undefined)?.replace(/\/+$/, '')
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
const isLoopback =
  typeof window !== 'undefined' && window.location && LOOPBACK.has(window.location.hostname)

export const OLLAMA_BASE = ENV_BASE ?? (isLoopback || typeof window === 'undefined' ? 'http://localhost:11434' : '/ollama')

export const DEFAULT_MODEL = 'qwen3.6-27b:latest-ctx81920'

/** A tool call the model asked for, accumulated from streamed deltas. */
export interface ToolCall {
  id: string
  name: string
  /** Raw JSON arguments, exactly as the model streamed them. */
  arguments: string
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  /** Assistant turn only: the tool calls the model made. */
  tool_calls?: ToolCall[]
  /** Tool result messages only: which call this answers. */
  tool_call_id?: string
  /** User turn only: raw base64 image payloads (no data-URL prefix). */
  images?: string[]
}

/** Reasoning effort. `off` omits the field entirely, so the request is unchanged. */
export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high'

export interface StreamOptions {
  model?: string
  temperature?: number
  /** How much reasoning the model should do before answering. */
  reasoning?: ReasoningEffort
  /**
   * Context window (tokens) to keep for this request — Ollama's `num_ctx`.
   * 0/undefined keeps whatever the model was created with (ctx-baked tags
   * keep theirs).
   */
  numCtx?: number
  /** OpenAI-style tool definitions. Omit to send a plain chat request. */
  tools?: unknown[]
  signal?: AbortSignal
  onDelta: (chunk: string) => void
  onReasoning?: (chunk: string) => void
}

export interface ApiErrorShape extends Error {
  status: number
  detail: string
}

/**
 * Build the error raised for a failed or unreachable daemon request. Plain
 * function + mark so `catch` blocks can tell it from anything else.
 */
export function apiError(status: number, detail: string): ApiErrorShape {
  const err = new Error(`Ollama ${status}: ${detail}`) as ApiErrorShape
  err.name = 'ApiError'
  err.status = status
  err.detail = detail
  return err
}

export function isApiError(err: unknown): err is ApiErrorShape {
  return err instanceof Error && err.name === 'ApiError' && typeof (err as ApiErrorShape).status === 'number'
}

function describe(status: number, body: string): string {
  let msg = body
  try {
    const parsed = JSON.parse(body)
    msg = parsed?.error?.message ?? parsed?.message ?? parsed?.error ?? body
    if (typeof msg !== 'string') msg = JSON.stringify(msg)
  } catch {
    /* body wasn't JSON */
  }
  switch (status) {
    case 404:
      return `Model not found — pull it with \`ollama pull\` or pick another one. (${msg})`
    default:
      return msg || `Request failed with status ${status}`
  }
}

/** Token counts reported by Ollama on the final streaming chunk. */
export interface TokenUsage {
  /** Tokens in the full prompt, including cached tokens. */
  promptTokens?: number
  /** Tokens generated for the assistant message. */
  completionTokens?: number
  /** Prompt tokens served from Ollama's cache, when reported. */
  cachedPromptTokens?: number
}

/** What came back: tool calls and, when Ollama reports them, token usage. */
export interface StreamResult {
  toolCalls: ToolCall[]
  usage?: TokenUsage
}

/** Stream a completion, invoking onDelta for each text fragment. */
export async function streamChat(messages: ChatMessage[], opts: StreamOptions): Promise<StreamResult> {
  // 0.2 is the app's fixed sampling temperature: the Settings view deliberately
  // exposes no control for it, so this default is the single source of truth.
  const {
    model = DEFAULT_MODEL,
    temperature = 0.2,
    reasoning = 'off',
    numCtx,
    tools,
    signal,
    onDelta,
    onReasoning,
  } = opts

  // The native endpoint wants tool calls with `arguments` as an object and
  // tool replies linked by name; the app's internal shape is OpenAI-style.
  const toolNameById = new Map<string, string>()
  for (const m of messages) {
    for (const tc of m.tool_calls ?? []) toolNameById.set(tc.id, tc.name)
  }
  const nativeMessages = messages.map((m) => {
    if (m.role === 'assistant' && m.tool_calls?.length) {
      return {
        role: 'assistant',
        content: m.content ?? '',
        tool_calls: m.tool_calls.map((tc) => {
          let args: unknown = {}
          try {
            args = tc.arguments ? JSON.parse(tc.arguments) : {}
          } catch {
            // Leave {} — a malformed arguments string is the model's error to recover from.
          }
          return { function: { name: tc.name, arguments: args } }
        }),
      }
    }
    if (m.role === 'tool') {
      return {
        role: 'tool',
        content: m.content,
        ...(m.tool_call_id ? { tool_name: toolNameById.get(m.tool_call_id) } : {}),
      }
    }
    return { role: m.role, content: m.content, ...(m.images?.length ? { images: m.images } : {}) }
  })

  const body: Record<string, unknown> = {
    model,
    messages: nativeMessages,
    stream: true,
    options: {
      temperature,
      ...(numCtx && numCtx > 0 ? { num_ctx: Math.floor(numCtx) } : {}),
    },
  }
  // Off means off: thinking-capable models think by default on the native
  // endpoint, so send an explicit false rather than omitting the field.
  body.think = reasoning === 'off' ? false : reasoning
  if (tools?.length) body.tools = tools

  let res: Response
  try {
    res = await fetch(`${OLLAMA_BASE}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err
    throw apiError(0, `Could not reach Ollama at ${OLLAMA_BASE} — is the daemon running?`)
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => '')
    throw apiError(res.status, describe(res.status, bodyText))
  }
  if (!res.body) throw apiError(500, 'The response had no body stream.')

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  // Native streaming is NDJSON, not SSE. Tool calls arrive as complete
  // objects (arguments included), not split fragments.
  const toolCalls: ToolCall[] = []

  let usage: TokenUsage | undefined
  const tokenCount = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined
  const handleLine = (raw: string): boolean => {
    const line = raw.trim()
    if (!line) return false
    let json: any
    try {
      json = JSON.parse(line)
    } catch {
      return false // partial line across a chunk boundary — wait for the rest
    }
    if (json.error) {
      throw apiError(500, typeof json.error === 'string' ? json.error : String(json.error))
    }
    if (json.done === true) {
      const promptTokens = tokenCount(json.prompt_eval_count)
      const completionTokens = tokenCount(json.eval_count)
      const cachedPromptTokens = tokenCount(json.prompt_eval_cached_count)
      if (promptTokens !== undefined || completionTokens !== undefined || cachedPromptTokens !== undefined) {
        usage = { promptTokens, completionTokens, cachedPromptTokens }
      }
    }
    const msg = json.message
    if (msg) {
      if (typeof msg.content === 'string' && msg.content) onDelta(msg.content)
      if (typeof msg.thinking === 'string' && msg.thinking && onReasoning) onReasoning(msg.thinking)
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          const name = tc?.function?.name
          if (typeof name !== 'string' || !name) continue
          const args = tc.function?.arguments
          toolCalls.push({
            id: typeof tc.id === 'string' && tc.id ? tc.id : `call_${Date.now()}_${toolCalls.length}`,
            name,
            arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}),
          })
        }
      }
    }
    return json.done === true
  }

  const finish = (): StreamResult => ({ toolCalls, usage })

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (handleLine(line)) return finish()
    }
  }
  if (buffer) handleLine(buffer)
  return finish()
}

/* The model catalogue lives in `models.ts` — it is read from the local Ollama
   daemon rather than hard-coded here. */
