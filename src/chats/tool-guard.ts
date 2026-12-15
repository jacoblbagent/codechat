import type { ToolRoundOutcome } from './types'
import {
  MAX_TOOL_ROUNDS,
  ROUND_WARN,
  STALL_WARN,
  STALL_LIMIT,
  TOOL_CALL_LIMITS,
  MUTATING_TOOLS,
} from './constants'
import { stableArgsKey } from './helpers'

/* ── Tool-loop guard ──────────────────────────────────────────
   One instance per assistant turn. The panel asks `before()` whether a call
   may run, reports each result to `after()`, and calls `endRound()` once per
   model round-trip to get an optional note for the model and/or a stop reason.

   State is split into epochs: every successful mutating call starts a new
   epoch, which re-allows reads/searches (their results may now differ) and
   resets the per-tool discovery budgets. */

function parseArgs(argsJson: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(argsJson || '{}')
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

// Collapses the variants small models cycle through ("file" / "files" /
// "file_" / "File ") to one key, so a near-duplicate counts as a repeat.
function looseText(value: unknown): string {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '').replace(/s$/, '')
}

function loosePath(value: unknown): string {
  return String(value ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '').toLowerCase()
}

// Key for near-duplicate detection; null for tools where only exact repeats
// count (reads with a line range, all mutations).
function looseKey(name: string, argsJson: string): string | null {
  const args = parseArgs(argsJson)
  switch (name) {
    case 'search_files':
      return `${name}|${looseText(args.query)}|${loosePath(args.path)}|${args.regex === true}`
    case 'find_files':
      return `${name}|${looseText(args.pattern)}`
    case 'list_files':
      return `${name}|${loosePath(args.prefix)}`
    case 'list_directory':
      return `${name}|${loosePath(args.path)}|${args.recursive === true}`
    case 'read_file':
      return `${name}|${loosePath(args.path)}|${args.start_line ?? ''}|${args.end_line ?? ''}`
    case 'file_info':
      return `${name}|${loosePath(args.path)}`
    default:
      return null
  }
}

// Results that carry no new information even when the call succeeded.
function isEmptyResult(output: string): boolean {
  return /^(no matches|no files|\(empty directory)/i.test(output.trim())
}

function outputKey(name: string, output: string): string {
  return `${name}:${output.length}:${output.slice(0, 400)}:${output.slice(-400)}`
}

export function createToolGuard() {
  let epoch = 0
  let rounds = 0
  let stalled = 0
  let stopReason: string | null = null
  let roundProductive = false
  const seenCalls = new Map<string, string>() // epoch-scoped key -> first call's args
  const seenOutputs = new Set<string>()
  const budget = new Map<string, number>() // per-tool calls this epoch

  // Returns null when the call may run, or the tool message to send instead.
  function before(name: string, argsJson: string): string | null {
    if (stopReason) return `error: ${stopReason} — this call was not run. Answer with the results you already have.`

    if (!MUTATING_TOOLS.has(name)) {
      const exact = `${epoch}|${stableArgsKey(name, argsJson)}`
      const loose = looseKey(name, argsJson)
      const looseScoped = loose ? `${epoch}|${loose}` : null
      if (seenCalls.has(exact) || (looseScoped && seenCalls.has(looseScoped))) {
        return 'error: this call (or a near-identical one) was already made and nothing has changed since — its result is above. Do not repeat it: use that result, try a genuinely different approach, or answer.'
      }
      seenCalls.set(exact, argsJson)
      if (looseScoped) seenCalls.set(looseScoped, argsJson)
    }

    const limit = TOOL_CALL_LIMITS[name]
    if (limit !== undefined) {
      const used = (budget.get(name) ?? 0) + 1
      budget.set(name, used)
      if (used > limit) {
        stopReason = `${name} limit reached (${limit} calls without a change)`
        return `error: ${stopReason} — this call was not run. Answer with the results you already have.`
      }
    }
    return null
  }

  // Records a result; returns a note to append to the tool message (or '').
  function after(name: string, ok: boolean, output: string): string {
    if (ok && MUTATING_TOOLS.has(name)) {
      epoch += 1
      budget.clear()
      roundProductive = true
      return ''
    }
    if (ok && !isEmptyResult(output)) {
      const key = outputKey(name, output)
      if (!seenOutputs.has(key)) {
        seenOutputs.add(key)
        roundProductive = true
      }
    }
    const limit = TOOL_CALL_LIMITS[name]
    const used = budget.get(name) ?? 0
    if (limit !== undefined && used === limit - 1) {
      return `\n\nnote: 1 ${name} call left before tool use ends for this turn.`
    }
    return ''
  }

  // Call once after each round's calls ran (or were blocked).
  function endRound(): ToolRoundOutcome {
    rounds += 1
    stalled = roundProductive ? 0 : stalled + 1
    roundProductive = false
    if (stopReason) return { stop: stopReason }
    if (stalled >= STALL_LIMIT) {
      stopReason = `no progress in ${stalled} tool rounds`
      return { stop: stopReason }
    }
    if (rounds >= MAX_TOOL_ROUNDS) {
      stopReason = `tool round limit (${MAX_TOOL_ROUNDS}) reached`
      return { stop: stopReason }
    }
    const notes: string[] = []
    if (stalled === STALL_WARN) {
      notes.push(`note: the last ${stalled} tool rounds produced nothing new. Change approach or answer with what you have; ${STALL_LIMIT - stalled} more unproductive rounds end tool use.`)
    }
    const left = MAX_TOOL_ROUNDS - rounds
    if (left === ROUND_WARN) {
      notes.push(`note: ${left} tool rounds left this turn — finish the change and summarize.`)
    }
    return notes.length ? { note: notes.join('\n') } : {}
  }

  return {
    before,
    after,
    endRound,
    get rounds() { return rounds },
    get stopReason() { return stopReason },
  }
}

export type ToolGuard = ReturnType<typeof createToolGuard>
