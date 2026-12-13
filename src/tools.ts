/**
 * Everything tool-related for the chat's agent mode, in one file:
 *
 * - The OpenAI-style function schemas the model sees (`AGENT_TOOL_DEFS`).
 * - `runAgentTool`, the executor — it never throws; every failure goes back
 *   to the model as an `error: ...` tool message.
 * - `createAgentTools(deps)`, which binds the workspace-facing host the
 *   executor runs against (`agentHost`) and `applyAgentEdit`, the shared
 *   edit path also used by search-and-replace. Writes go through the same
 *   path as the user's own edits: an open model gets an undoable edit,
 *   otherwise the in-memory buffer changes and Ctrl+S saves — nothing
 *   skips the disk semantics the rest of the app uses.
 */

import type * as monaco from 'monaco-editor'
import type { createWorkspace } from './workspace/workspace'

export type Workspace = ReturnType<typeof createWorkspace>

export interface AgentToolResult {
  ok: boolean
  /** Sent back to the model as the tool message. Truncated. */
  output: string
}

export interface AgentHost {
  /** Newline-separated paths under an optional prefix, capped. */
  listFiles(prefix: string): string | Promise<string>
  /** Full (or truncated) file contents, or an error message. */
  readFile(path: string): Promise<AgentToolResult>
  /** Exact, unique search/replace inside one file. */
  editFile(path: string, oldString: string, newString: string): Promise<AgentToolResult>
  /** Create or overwrite a whole file. */
  writeFile(path: string, content: string): Promise<AgentToolResult>
  /** Case-insensitive substring search; `path:line: text` rows. */
  searchFiles(query: string): Promise<AgentToolResult>
}

export const AGENT_TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description:
        'List workspace file paths, optionally under a directory prefix (e.g. "src"). Use this to discover what exists before reading or editing.',
      parameters: {
        type: 'object',
        properties: {
          prefix: { type: 'string', description: 'Only list paths under this directory prefix. Omit to list everything.' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file from the workspace. Always read a file before editing it.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative path, e.g. "src/styles.css".' },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description:
        'Replace an exact string in a file with a new string. old_string must match exactly once (include enough surrounding context to be unique). Prefer this over write_file for changes to existing files.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative path.' },
          old_string: { type: 'string', description: 'Exact text to replace, copied from read_file output.' },
          new_string: { type: 'string', description: 'Replacement text.' },
        },
        required: ['path', 'old_string', 'new_string'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description:
        'Create a new file, or overwrite an existing file completely. Use for new files or full rewrites; use edit_file for targeted changes.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative path, e.g. "src/components/Card.tsx".' },
          content: { type: 'string', description: 'Full file contents.' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_files',
      description: 'Case-insensitive substring search across the workspace. Returns path:line: text rows.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Literal text to find.' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
] as const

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

export interface ToolkitDeps {
  workspace: Workspace
  models: Map<string, monaco.editor.ITextModel>
  editor: monaco.editor.IStandaloneCodeEditor
  scheduleAutoSave(): void
}

export interface AgentTools {
  /** Shared edit path: open models get an undoable edit, background files change in memory. */
  applyAgentEdit(path: string, next: string): void
  agentHost: AgentHost
}

function normAgentPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '').trim()
}

export function createAgentTools(deps: ToolkitDeps): AgentTools {
  const { workspace, models, editor, scheduleAutoSave } = deps

  function applyAgentEdit(path: string, next: string): void {
    const file = workspace.get(path)
    const model = models.get(path)
    if (model && !model.isDisposed()) {
      // Background model or the visible one — either way the edit rides the
      // model's undo stack. The visible editor's onDidChangeModelContent keeps
      // the workspace in sync on its own; a background model does not fire the
      // sync for this path, so set the buffer text directly too.
      const visible = model === editor.getModel()
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: next }], () => null)
      if (!visible && file) file.content = next
    } else if (file) {
      file.content = next
    }
    workspace.emit()
    scheduleAutoSave()
  }

  const agentHost: AgentHost = {
    listFiles(prefix: string): string {
      const p = normAgentPath(prefix)
      const isDistElectron = (path: string) =>
        path === 'dist-electron' || path.startsWith('dist-electron/') || path.includes('/dist-electron/')
      const all = workspace.paths().filter((path) =>
        !p || path === p || path.startsWith(`${p}/`)
      ).filter((path) => !path.includes('/node_modules/') && !path.startsWith('node_modules/') && !isDistElectron(path))
      if (!all.length) return p ? `no files under ${p}/` : 'no files in the workspace'
      const cap = 300
      const shown = all.slice(0, cap).join('\n')
      return all.length > cap ? `${shown}\n… and ${all.length - cap} more — narrow with the prefix argument` : shown
    },

    async readFile(path: string): Promise<AgentToolResult> {
      const p = normAgentPath(path)
      const f = workspace.get(p)
      if (!f) return { ok: false, output: `error: no such file: ${p} — use list_files to see what exists` }
      if (f.binary) return { ok: false, output: `error: ${p} is a binary file` }
      if (f.lazy) await workspace.ensureLoaded(p)
      const text = workspace.get(p)?.content ?? ''
      return { ok: true, output: text || '(empty file)' }
    },

    async editFile(path: string, oldString: string, newString: string): Promise<AgentToolResult> {
      const p = normAgentPath(path)
      const f = workspace.get(p)
      if (!f) return { ok: false, output: `error: no such file: ${p}` }
      if (f.binary) return { ok: false, output: `error: ${p} is binary` }
      if (f.lazy) await workspace.ensureLoaded(p)
      const content = f.content
      const first = content.indexOf(oldString)
      if (first === -1) {
        return { ok: false, output: `error: old_string not found in ${p} — read the file and copy the exact text` }
      }
      if (content.indexOf(oldString, first + Math.max(oldString.length, 1)) !== -1) {
        return { ok: false, output: `error: old_string appears more than once in ${p} — include more surrounding context` }
      }
      applyAgentEdit(p, content.slice(0, first) + newString + content.slice(first + oldString.length))
      return { ok: true, output: `edited ${p}` }
    },

    async writeFile(path: string, content: string): Promise<AgentToolResult> {
      const p = normAgentPath(path)
      if (!p || p.includes('..')) return { ok: false, output: 'error: path must stay inside the workspace' }
      const existing = workspace.get(p)
      if (existing?.binary) return { ok: false, output: `error: ${p} is binary` }
      if (existing?.lazy) await workspace.ensureLoaded(p)
      if (existing) {
        applyAgentEdit(p, content)
        return { ok: true, output: `overwrote ${p}` }
      }
      workspace.create(p, content)
      return { ok: true, output: `created ${p}` }
    },

    async searchFiles(query: string): Promise<AgentToolResult> {
      const hits = workspace.search(query, 50)
      if (!hits.length) return { ok: true, output: 'no matches' }
      return { ok: true, output: hits.map((h) => `${h.path}:${h.line}: ${h.text.trim()}`).join('\n') }
    },
  }

  return { applyAgentEdit, agentHost }
}
