
import { OLLAMA_BASE, DEFAULT_MODEL } from './constants'
import type { ApiErrorShape, ChatMessage, StreamOptions, StreamResult, TokenUsage, ToolCall } from './types'
export { OLLAMA_BASE, DEFAULT_MODEL }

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
  let message = body
  try {
    const parsed = JSON.parse(body)
    message = parsed?.error?.message ?? parsed?.message ?? parsed?.error ?? body
    if (typeof message !== 'string') message = JSON.stringify(message)
  } catch {
  }
  switch (status) {
    case 404:
      return `Model not found — pull it with \`ollama pull\` or pick another one. (${message})`
    default:
      return message || `Request failed with status ${status}`
  }
}

export async function streamChat(messages: ChatMessage[], opts: StreamOptions): Promise<StreamResult> {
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

  const toolNameById = new Map<string, string>()
  for (const chatMessage of messages) {
    for (const toolCall of chatMessage.tool_calls ?? []) toolNameById.set(toolCall.id, toolCall.name)
  }
  const nativeMessages = messages.map((chatMessage) => {
    if (chatMessage.role === 'assistant' && chatMessage.tool_calls?.length) {
      return {
        role: 'assistant',
        content: chatMessage.content ?? '',
        tool_calls: chatMessage.tool_calls.map((toolCall) => {
          let args: unknown = {}
          try {
            args = toolCall.arguments ? JSON.parse(toolCall.arguments) : {}
          } catch {
          }
          return { function: { name: toolCall.name, arguments: args } }
        }),
      }
    }
    if (chatMessage.role === 'tool') {
      return {
        role: 'tool',
        content: chatMessage.content,
        ...(chatMessage.tool_call_id ? { tool_name: toolNameById.get(chatMessage.tool_call_id) } : {}),
      }
    }
    return { role: chatMessage.role, content: chatMessage.content, ...(chatMessage.images?.length ? { images: chatMessage.images } : {}) }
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
  body.think = reasoning === 'off' ? false : reasoning
  if (tools?.length) body.tools = tools

  let response: Response
  try {
    response = await fetch(`${OLLAMA_BASE}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err
    throw apiError(0, `Could not reach Ollama at ${OLLAMA_BASE} — is the daemon running?`)
  }

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '')
    throw apiError(response.status, describe(response.status, bodyText))
  }
  if (!response.body) throw apiError(500, 'The response had no body stream.')

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const toolCalls: ToolCall[] = []

  let usage: TokenUsage | undefined
  const tokenCount = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined
  const handleLine = (rawLine: string): boolean => {
    const line = rawLine.trim()
    if (!line) return false
    let json: any
    try {
      json = JSON.parse(line)
    } catch {
      return false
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
    const message = json.message
    if (message) {
      if (typeof message.content === 'string' && message.content) onDelta(message.content)
      if (typeof message.thinking === 'string' && message.thinking && onReasoning) onReasoning(message.thinking)
      if (Array.isArray(message.tool_calls)) {
        for (const toolCall of message.tool_calls) {
          const name = toolCall?.function?.name
          if (typeof name !== 'string' || !name) continue
          const args = toolCall.function?.arguments
          toolCalls.push({
            id: typeof toolCall.id === 'string' && toolCall.id ? toolCall.id : `call_${Date.now()}_${toolCalls.length}`,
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

