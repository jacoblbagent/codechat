/**
 * Shared types for the agent tools. Everything tool-related lives in this
 * folder; see index.ts for the public surface.
 */

import type * as monaco from 'monaco-editor'
import type { createWorkspace } from '../workspace/workspace'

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
