import type { Turn, StoredTurn, AssistantSegment } from './types'

export function escapeText(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
}

export function normRef(rawRef: string): string {
  let normalizedPath = rawRef.trim().replace(/^["'`]+|["'`]+$/g, '')
  normalizedPath = normalizedPath.replace(/^\.\//, '')
  normalizedPath = normalizedPath.replace(/:\d+(:\d+)?$/, '')
  return normalizedPath
}

export function langFromPath(path: string): string {
  const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  const langByExtension: Record<string, string> = {
    ts: 'ts', tsx: 'tsx', js: 'js', jsx: 'jsx', mjs: 'js', cjs: 'js',
    json: 'json', md: 'markdown', css: 'css', scss: 'scss', html: 'html',
    py: 'python', rs: 'rust', go: 'go', sh: 'bash', bash: 'bash', zsh: 'bash',
    yml: 'yaml', yaml: 'yaml', toml: 'toml', sql: 'sql', c: 'c', h: 'c',
    cpp: 'cpp', java: 'java', kt: 'kotlin', rb: 'ruby', php: 'php', swift: 'swift',
    vue: 'vue', svelte: 'svelte', xml: 'xml', svg: 'xml', txt: '',
  }
  return langByExtension[extension] ?? ''
}

export function toolArgsSummary(argsJson: string): string {
  try {
    const args = JSON.parse(argsJson || '{}') as Record<string, unknown>
    const flat = Object.entries(args)
      .map(([propertyKey, value]) => `${propertyKey}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
      .join(', ')
    return flat.length > 120 ? `${flat.slice(0, 120)}…` : flat
  } catch {
    return argsJson.length > 120 ? `${argsJson.slice(0, 120)}…` : argsJson
  }
}

export function stableArgsKey(name: string, argsJson: string): string {
  const sortValue = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sortValue)
    if (value && typeof value === 'object') {
      const sortedObject: Record<string, unknown> = {}
      for (const propertyKey of Object.keys(value as Record<string, unknown>).sort()) {
        sortedObject[propertyKey] = sortValue((value as Record<string, unknown>)[propertyKey])
      }
      return sortedObject
    }
    return value
  }
  try {
    return `${name}:${JSON.stringify(sortValue(JSON.parse(argsJson || '{}')))}`
  } catch {
    return `${name}:${argsJson}`
  }
}

export function turnText(turn: Turn): string {
  if (turn.role === 'assistant' && turn.segments) {
    let text = ''
    for (const segment of turn.segments) {
      if (segment.type === 'text') text += segment.text
    }
    return text
  }
  return turn.content ?? ''
}

export function turnHasTools(turn: Turn): boolean {
  return (turn.segments ?? []).some((segment) => segment.type === 'toolCalls' && segment.calls.length > 0)
}

export function sanitizeSegments(storedTurn: StoredTurn): AssistantSegment[] {
  const segments: AssistantSegment[] = []
  const toolSegCalls = (calls: { name: string; args: string; ok?: boolean; output?: string }[]): AssistantSegment | null => {
    const clean = calls
      .filter((call) => !!call && typeof call.name === 'string' && typeof call.args === 'string')
      .map((call) => ({
        name: call.name,
        args: call.args,
        ...(call.ok !== undefined ? { ok: !!call.ok } : {}),
        ...(typeof call.output === 'string' ? { output: call.output } : {}),
      }))
    return clean.length ? { type: 'toolCalls', calls: clean } : null
  }
  if (Array.isArray(storedTurn.segments)) {
    for (const segment of storedTurn.segments) {
      if (!segment || typeof segment !== 'object') continue
      if (segment.type === 'text' && typeof (segment as { text?: unknown }).text === 'string') {
        segments.push({ type: 'text', text: (segment as { text: string }).text })
      } else if (segment.type === 'toolCalls' && Array.isArray((segment as { calls?: unknown }).calls)) {
        const seg = toolSegCalls((segment as { calls: { name: string; args: string; ok?: boolean; output?: string }[] }).calls)
        if (seg) segments.push(seg)
      }
    }
  }
  if (!segments.length && (typeof storedTurn.content === 'string' || Array.isArray(storedTurn.toolCalls))) {
    if (typeof storedTurn.content === 'string' && storedTurn.content.trim()) {
      segments.push({ type: 'text', text: storedTurn.content })
    }
    if (Array.isArray(storedTurn.toolCalls) && storedTurn.toolCalls.length) {
      const seg = toolSegCalls(storedTurn.toolCalls)
      if (seg) segments.push(seg)
    }
  }
  return segments
}

export function thinkLabel(turn: Turn, chars: number, streaming: boolean): string {
  if (streaming || !turn.thinkEnd) return 'Thinking…'
  const elapsedMs = turn.thinkStart ? turn.thinkEnd - turn.thinkStart : 0
  return elapsedMs >= 100 ? `Thought for ${(elapsedMs / 1000).toFixed(1)}s` : `Thought · ${chars.toLocaleString()} chars`
}

export function titleFrom(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat) return 'New chat'
  return flat.length > 34 ? `${flat.slice(0, 33)}…` : flat
}
