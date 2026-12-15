
import type * as monaco from 'monaco-editor'
import type { createWorkspace } from '../workspace/workspace'

export type Workspace = ReturnType<typeof createWorkspace>

export interface AgentToolResult {
  ok: boolean
  output: string
}

export interface ReadFileOptions {
  startLine?: number
  endLine?: number
}

export interface SearchFilesOptions {
  path?: string
  regex?: boolean
  caseSensitive?: boolean
  wholeWord?: boolean
  maxResults?: number
}

export interface AgentHost {
  listFiles(prefix: string): string | Promise<string>
  listDirectory(path: string, recursive: boolean): string | Promise<string>
  findFiles(pattern: string): string | Promise<string>
  readFile(path: string, options?: ReadFileOptions): Promise<AgentToolResult>
  editFile(path: string, oldString: string, newString: string): Promise<AgentToolResult>
  writeFile(path: string, content: string): Promise<AgentToolResult>
  appendFile(path: string, content: string): Promise<AgentToolResult>
  searchFiles(query: string, options?: SearchFilesOptions): Promise<AgentToolResult>
  fileInfo(path: string): Promise<AgentToolResult>
  createDirectory(path: string): Promise<AgentToolResult>
  deleteFile(path: string): Promise<AgentToolResult>
  deleteDirectory(path: string, recursive: boolean): Promise<AgentToolResult>
  movePath(source: string, destination: string): Promise<AgentToolResult>
  copyPath(source: string, destination: string): Promise<AgentToolResult>
  renameFile(path: string, newName: string): Promise<AgentToolResult>
}

export interface ToolkitDeps {
  workspace: Workspace
  models: Map<string, monaco.editor.ITextModel>
  editor: monaco.editor.IStandaloneCodeEditor
  scheduleAutoSave(): void
  savePath?: (path: string) => Promise<unknown> | void
  onPathMoved?: (from: string, to: string) => void
  onPathsDeleted?: (paths: string[]) => void
  /** Fired with the before/after content of every file the agent tools rewrite. */
  onFileChanged?: (path: string, before: string, after: string) => void
}

export interface AgentTools {
  applyAgentEdit(path: string, next: string): void
  agentHost: AgentHost
}
