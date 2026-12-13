/**
 * Binds the workspace-facing host to the app (main.ts). Writes go through the
 * same path as the user's own edits: an open model gets an undoable edit,
 * otherwise the in-memory buffer changes and Ctrl+S saves — nothing skips
 * the disk semantics the rest of the app uses.
 */

import type { AgentHost, AgentToolResult, AgentTools, ToolkitDeps } from './types'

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

