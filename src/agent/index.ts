
import type { AgentHost, AgentToolResult, AgentTools, ToolkitDeps } from './types'
import { LIST_FILES_CAP, SEARCH_LIMIT, MAX_TOOL_OUTPUT } from './constants'

export type { Workspace, AgentToolResult, AgentHost, ToolkitDeps, AgentTools } from './types'
export { AGENT_TOOL_DEFS } from './constants'

function normAgentPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '').trim()
}

export function createAgentTools(deps: ToolkitDeps): AgentTools {
  const { workspace, models, editor, scheduleAutoSave } = deps

  function applyAgentEdit(path: string, next: string): void {
    const file = workspace.get(path)
    const model = models.get(path)
    if (model && !model.isDisposed()) {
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
      const normalizedPath = normAgentPath(prefix)
      const isDistElectron = (path: string) =>
        path === 'dist-electron' || path.startsWith('dist-electron/') || path.includes('/dist-electron/')
      const matchingPaths = workspace.paths().filter((path) =>
        !normalizedPath || path === normalizedPath || path.startsWith(`${normalizedPath}/`)
      ).filter((path) => !path.includes('/node_modules/') && !path.startsWith('node_modules/') && !isDistElectron(path))
      if (!matchingPaths.length) return normalizedPath ? `no files under ${normalizedPath}/` : 'no files in the workspace'
      const shown = matchingPaths.slice(0, LIST_FILES_CAP).join('\n')
      return matchingPaths.length > LIST_FILES_CAP ? `${shown}\n… and ${matchingPaths.length - LIST_FILES_CAP} more — narrow with the prefix argument` : shown
    },

    async readFile(path: string): Promise<AgentToolResult> {
      const normalizedPath = normAgentPath(path)
      const file = workspace.get(normalizedPath)
      if (!file) return { ok: false, output: `error: no such file: ${normalizedPath} — use list_files to see what exists` }
      if (file.binary) return { ok: false, output: `error: ${normalizedPath} is a binary file` }
      if (file.lazy) await workspace.ensureLoaded(normalizedPath)
      const text = workspace.get(normalizedPath)?.content ?? ''
      return { ok: true, output: text || '(empty file)' }
    },

    async editFile(path: string, oldString: string, newString: string): Promise<AgentToolResult> {
      const normalizedPath = normAgentPath(path)
      const file = workspace.get(normalizedPath)
      if (!file) return { ok: false, output: `error: no such file: ${normalizedPath}` }
      if (file.binary) return { ok: false, output: `error: ${normalizedPath} is binary` }
      if (file.lazy) await workspace.ensureLoaded(normalizedPath)
      const content = file.content
      const first = content.indexOf(oldString)
      if (first === -1) {
        return { ok: false, output: `error: old_string not found in ${normalizedPath} — read the file and copy the exact text` }
      }
      if (content.indexOf(oldString, first + Math.max(oldString.length, 1)) !== -1) {
        return { ok: false, output: `error: old_string appears more than once in ${normalizedPath} — include more surrounding context` }
      }
      applyAgentEdit(normalizedPath, content.slice(0, first) + newString + content.slice(first + oldString.length))
      return { ok: true, output: `edited ${normalizedPath}` }
    },

    async writeFile(path: string, content: string): Promise<AgentToolResult> {
      const normalizedPath = normAgentPath(path)
      if (!normalizedPath || normalizedPath.includes('..')) return { ok: false, output: 'error: path must stay inside the workspace' }
      const existing = workspace.get(normalizedPath)
      if (existing?.binary) return { ok: false, output: `error: ${normalizedPath} is binary` }
      if (existing?.lazy) await workspace.ensureLoaded(normalizedPath)
      if (existing) {
        applyAgentEdit(normalizedPath, content)
        return { ok: true, output: `overwrote ${normalizedPath}` }
      }
      workspace.create(normalizedPath, content)
      return { ok: true, output: `created ${normalizedPath}` }
    },

    async searchFiles(query: string): Promise<AgentToolResult> {
      const hits = workspace.search(query, SEARCH_LIMIT)
      if (!hits.length) return { ok: true, output: 'no matches' }
      return { ok: true, output: hits.map((searchHit) => `${searchHit.path}:${searchHit.line}: ${searchHit.text.trim()}`).join('\n') }
    },
  }

  return { applyAgentEdit, agentHost }
}

function clip(text: string): string {
  return text.length > MAX_TOOL_OUTPUT ? `${text.slice(0, MAX_TOOL_OUTPUT)}\n… [truncated at ${MAX_TOOL_OUTPUT} chars]` : text
}

function err(message: string): AgentToolResult {
  return { ok: false, output: `error: ${message}` }
}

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
  const readString = (argName: string): string | undefined => (typeof args[argName] === 'string' ? (args[argName] as string) : undefined)

  try {
    switch (name) {
      case 'list_files':
        return { ok: true, output: clip(await host.listFiles(readString('prefix') ?? '')) }
      case 'read_file': {
        const path = readString('path')
        if (!path) return err('read_file needs "path"')
        const result = await host.readFile(path)
        return { ok: result.ok, output: clip(result.output) }
      }
      case 'edit_file': {
        const path = readString('path')
        const oldString = typeof args.old_string === 'string' ? args.old_string : undefined
        const newString = typeof args.new_string === 'string' ? args.new_string : undefined
        if (!path || oldString === undefined || newString === undefined)
          return err('edit_file needs "path", "old_string" and "new_string"')
        const result = await host.editFile(path, oldString, newString)
        return { ok: result.ok, output: clip(result.output) }
      }
      case 'write_file': {
        const path = readString('path')
        const content = typeof args.content === 'string' ? args.content : undefined
        if (!path || content === undefined) return err('write_file needs "path" and "content"')
        const result = await host.writeFile(path, content)
        return { ok: result.ok, output: clip(result.output) }
      }
      case 'search_files': {
        const query = readString('query')
        if (!query) return err('search_files needs "query"')
        const result = await host.searchFiles(query)
        return { ok: result.ok, output: clip(result.output) }
      }
      default:
        return err(`unknown tool "${name}"`)
    }
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e))
  }
}
