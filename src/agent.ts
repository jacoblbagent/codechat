/**
 * The agent's tools. The model gets OpenAI-style function schemas; execution
 * lives here against an `AgentHost` that the app (main.ts) implements over the
 * workspace, so edits go through the same buffers Ctrl+S saves — nothing is
 * written to disk behind the user's back, and open files stay undoable.
 */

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
