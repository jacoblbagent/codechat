import type { Turn, StoredTurn, AssistantSegment } from './types'

export function escapeText(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/** Normalize a model-emitted file reference to a workspace-relative path:
 *  trims, drops a leading ./ or /, and strips a trailing :line[:col]. */
export function normRef(raw: string): string {
  let p = raw.trim().replace(/^["'`]+|["'`]+$/g, '')
  p = p.replace(/^\.\//, '')
  p = p.replace(/:\d+(:\d+)?$/, '')
  return p
}

/** Fence tag for a path's extension — the fence is for the model's benefit. */
export function langFromPath(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  const map: Record<string, string> = {
    ts: 'ts', tsx: 'tsx', js: 'js', jsx: 'jsx', mjs: 'js', cjs: 'js',
    json: 'json', md: 'markdown', css: 'css', scss: 'scss', html: 'html',
    py: 'python', rs: 'rust', go: 'go', sh: 'bash', bash: 'bash', zsh: 'bash',
    yml: 'yaml', yaml: 'yaml', toml: 'toml', sql: 'sql', c: 'c', h: 'c',
    cpp: 'cpp', java: 'java', kt: 'kotlin', rb: 'ruby', php: 'php', swift: 'swift',
    vue: 'vue', svelte: 'svelte', xml: 'xml', svg: 'xml', txt: '',
  }
  return map[ext] ?? ''
}

/** One-line argument summary for a tool call: the first string value, clipped. */
export function toolArgsSummary(argsJson: string): string {
  try {
    const args = JSON.parse(argsJson || '{}') as Record<string, unknown>
    const flat = Object.entries(args)
      .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
      .join(', ')
    return flat.length > 120 ? `${flat.slice(0, 120)}…` : flat
  } catch {
    return argsJson.length > 120 ? `${argsJson.slice(0, 120)}…` : argsJson
  }
}

/** Stable key for a tool call: parsed args with sorted keys, so reordered
 *  JSON from the model still matches. Falls back to the raw string. */
export function stableArgsKey(name: string, argsJson: string): string {
  const sortValue = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortValue)
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {}
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        out[k] = sortValue((v as Record<string, unknown>)[k])
      }
      return out
    }
    return v
  }
  try {
    return `${name}:${JSON.stringify(sortValue(JSON.parse(argsJson || '{}')))}`
  } catch {
    return `${name}:${argsJson}`
  }
}

/** Concatenated text of a turn (user: content; assistant: text segments). */
export function turnText(turn: Turn): string {
  if (turn.role === 'assistant' && turn.segments) {
    let out = ''
    for (const s of turn.segments) {
      if (s.type === 'text') out += s.text
    }
    return out
  }
  return turn.content ?? ''
}

/** True when the turn made any tool calls. */
export function turnHasTools(turn: Turn): boolean {
  return (turn.segments ?? []).some((s) => s.type === 'toolCalls' && s.calls.length > 0)
}

/** Rebuild an assistant turn's segments from a stored turn, migrating the pre-segments shape. */
export function sanitizeSegments(t: StoredTurn): AssistantSegment[] {
  const segments: AssistantSegment[] = []
  const toolSegCalls = (calls: { name: string; args: string; ok?: boolean; output?: string }[]): AssistantSegment | null => {
    const clean = calls
      .filter((c) => !!c && typeof c.name === 'string' && typeof c.args === 'string')
      .map((c) => ({
        name: c.name,
        args: c.args,
        ...(c.ok !== undefined ? { ok: !!c.ok } : {}),
        ...(typeof c.output === 'string' ? { output: c.output } : {}),
      }))
    return clean.length ? { type: 'toolCalls', calls: clean } : null
  }
  if (Array.isArray(t.segments)) {
    for (const s of t.segments) {
      if (!s || typeof s !== 'object') continue
      if (s.type === 'text' && typeof (s as { text?: unknown }).text === 'string') {
        segments.push({ type: 'text', text: (s as { text: string }).text })
      } else if (s.type === 'toolCalls' && Array.isArray((s as { calls?: unknown }).calls)) {
        const seg = toolSegCalls((s as { calls: { name: string; args: string; ok?: boolean; output?: string }[] }).calls)
        if (seg) segments.push(seg)
      }
    }
  }
  if (!segments.length && (typeof t.content === 'string' || Array.isArray(t.toolCalls))) {
    // Legacy shape: one content string plus a trailing toolCalls list.
    if (typeof t.content === 'string' && t.content.trim()) {
      segments.push({ type: 'text', text: t.content })
    }
    if (Array.isArray(t.toolCalls) && t.toolCalls.length) {
      const seg = toolSegCalls(t.toolCalls)
      if (seg) segments.push(seg)
    }
  }
  return segments
}

/**
 * "Thinking…" while it streams, then how long it took — falling back to the
 * reasoning's size when the phase was too short to be worth timing (which also
 * happens when every chunk arrives in the same tick).
 */
export function thinkLabel(turn: Turn, chars: number, streaming: boolean): string {
  if (streaming || !turn.thinkEnd) return 'Thinking…'
  const ms = turn.thinkStart ? turn.thinkEnd - turn.thinkStart : 0
  return ms >= 100 ? `Thought for ${(ms / 1000).toFixed(1)}s` : `Thought · ${chars.toLocaleString()} chars`
}

/** A tab label taken from the message that opened the conversation. */
export function titleFrom(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat) return 'New chat'
  return flat.length > 34 ? `${flat.slice(0, 33)}…` : flat
}
