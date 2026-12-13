/**
 * The executor. Never throws — every failure goes back to the model as an
 * `error: ...` tool message.
 */

import type { AgentHost, AgentToolResult } from './types'

/** Cap on any single tool result, so one file can't blow the context. */
const MAX_TOOL_OUTPUT = 24000

function clip(s: string): string {
  return s.length > MAX_TOOL_OUTPUT ? `${s.slice(0, MAX_TOOL_OUTPUT)}\n… [truncated at ${MAX_TOOL_OUTPUT} chars]` : s
}

function err(message: string): AgentToolResult {
  return { ok: false, output: `error: ${message}` }
}

/** Execute one tool call. Never throws — failures go back to the model as text. */
export async function runAgentTool(
  host: AgentHost,
  name: string,
  argsJson: string,
): Promise<AgentToolResult> {
  let args: Record<string, unknown>
  try {
    args = argsJson.trim() ? (JSON.parse(argsJson) as Record<string, unknown>) : {}
  } catch {
    return err(`invalid JSON arguments: ${argsJson.slice(0, 200)}`)
  }
  const str = (k: string): string | undefined => (typeof args[k] === 'string' ? (args[k] as string) : undefined)

  try {
    switch (name) {
      case 'list_files':
        return { ok: true, output: clip(await host.listFiles(str('prefix') ?? '')) }
      case 'read_file': {
        const path = str('path')
        if (!path) return err('read_file needs "path"')
        const r = await host.readFile(path)
        return { ok: r.ok, output: clip(r.output) }
      }
      case 'edit_file': {
        const path = str('path')
        const oldString = typeof args.old_string === 'string' ? args.old_string : undefined
        const newString = typeof args.new_string === 'string' ? args.new_string : undefined
        if (!path || oldString === undefined || newString === undefined)
          return err('edit_file needs "path", "old_string" and "new_string"')
        const r = await host.editFile(path, oldString, newString)
        return { ok: r.ok, output: clip(r.output) }
      }
      case 'write_file': {
        const path = str('path')
        const content = typeof args.content === 'string' ? args.content : undefined
        if (!path || content === undefined) return err('write_file needs "path" and "content"')
        const r = await host.writeFile(path, content)
        return { ok: r.ok, output: clip(r.output) }
      }
      case 'search_files': {
        const query = str('query')
        if (!query) return err('search_files needs "query"')
        const r = await host.searchFiles(query)
        return { ok: r.ok, output: clip(r.output) }
      }
      default:
        return err(`unknown tool "${name}"`)
    }
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e))
  }
}
