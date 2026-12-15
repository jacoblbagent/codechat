import type { monaco } from '../monaco'
import type { createWorkspace } from '../workspace'

export type Workspace = ReturnType<typeof createWorkspace>

export interface SearchElements {
  searchInput: HTMLInputElement
  searchResults: HTMLElement
  searchBox: HTMLElement
  searchSummary: HTMLElement
  replaceInput: HTMLInputElement
}

export interface SearchDeps {
  elements: SearchElements
  workspace: Workspace
  editor: monaco.editor.IStandaloneCodeEditor
  applyAgentEdit: (path: string, next: string) => void
  escapeHtml: (rawText: string) => string
}

export interface Segment { text: string; kind: 'plain' | 'match' | 'ins' }
