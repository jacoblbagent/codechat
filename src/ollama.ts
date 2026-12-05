/**
 * Ollama client — talks to the local Ollama daemon through its
 * OpenAI-compatible chat-completions endpoint with server-sent-event
 * streaming. No key, no cloud: the model runs on this machine.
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

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/** Reasoning effort. `off` omits the field entirely, so the request is unchanged. */
export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high'

export interface StreamOptions {
  model?: string
  temperature?: number
  /** How much reasoning the model should do before answering. */
  reasoning?: ReasoningEffort
  signal?: AbortSignal
  onDelta: (chunk: string) => void
  onReasoning?: (chunk: string) => void
}

export class ApiError extends Error {
  status: number
  detail: string
  constructor(status: number, detail: string) {
    super(`Ollama ${status}: ${detail}`)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
  }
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

/** Stream a completion, invoking onDelta for each text fragment. */
export async function streamChat(messages: ChatMessage[], opts: StreamOptions): Promise<void> {
  // 0.2 is the app's fixed sampling temperature: the Settings view deliberately
  // exposes no control for it, so this default is the single source of truth.
  const {
    model = DEFAULT_MODEL,
    temperature = 0.2,
    reasoning = 'off',
    signal,
    onDelta,
    onReasoning,
  } = opts

  const body: Record<string, unknown> = { model, messages, temperature, stream: true }
  if (reasoning !== 'off') {
    body.reasoning = { effort: reasoning }
  }

  let res: Response
  try {
    res = await fetch(`${OLLAMA_BASE}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err
    throw new ApiError(0, `Could not reach Ollama at ${OLLAMA_BASE} — is the daemon running?`)
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new ApiError(res.status, describe(res.status, body))
  }
  if (!res.body) throw new ApiError(500, 'The response had no body stream.')

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const handleLine = (raw: string): boolean => {
    const line = raw.trim()
    if (!line || line.startsWith(':')) return false
    if (!line.startsWith('data:')) return false
    const payload = line.slice(5).trim()
    if (payload === '[DONE]') return true
    try {
      const json = JSON.parse(payload)
      if (json.error) {
        const msg = typeof json.error === 'string' ? json.error : json.error?.message ?? 'Stream error'
        throw new ApiError(json.error?.code ?? 500, msg)
      }
      const delta = json.choices?.[0]?.delta
      if (!delta) return false
      if (typeof delta.content === 'string' && delta.content) onDelta(delta.content)
      const reasoningDelta = delta.reasoning ?? delta.reasoning_content
      if (typeof reasoningDelta === 'string' && reasoningDelta && onReasoning) {
        onReasoning(reasoningDelta)
      }
    } catch (err) {
      if (err instanceof ApiError) throw err
      /* partial JSON across chunk boundaries — ignore, next chunk completes it */
    }
    return false
  }

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (handleLine(line)) return
    }
  }
  if (buffer) handleLine(buffer)
}

/* The model catalogue lives in `models.ts` — it is read from the local Ollama
   daemon rather than hard-coded here. */
