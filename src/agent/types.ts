
import type * as monaco from 'monaco-editor'
import type { createWorkspace } from '../workspace/workspace'

export type Workspace = ReturnType<typeof createWorkspace>

export interface AgentToolResult {
  ok: boolean
  output: string
}

export interface AgentHost {
  listFiles(prefix: string): string | Promise<string>
  readFile(path: string): Promise<AgentToolResult>
  editFile(path: string, oldString: string, newString: string): Promise<AgentToolResult>
  writeFile(path: string, content: string): Promise<AgentToolResult>
  searchFiles(query: string): Promise<AgentToolResult>
}

export interface ToolkitDeps {
  workspace: Workspace
  models: Map<string, monaco.editor.ITextModel>
  editor: monaco.editor.IStandaloneCodeEditor
  scheduleAutoSave(): void
}

export interface AgentTools {
  applyAgentEdit(path: string, next: string): void
  agentHost: AgentHost
}
