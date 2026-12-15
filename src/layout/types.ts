import type { ThemeName } from '../monaco'
import type { monaco } from '../monaco'
import type { ChatPanel } from '../chats'

export interface LayoutDeps {
  elements: LayoutElements
  uiState: UiState
  saveUi: () => void
  editor: monaco.editor.IStandaloneCodeEditor
  getChat: () => ChatPanel | null | undefined
}

export interface LayoutElements {
  body: HTMLElement
  scrim: HTMLElement
  btnToggleRight: HTMLElement
  btnTheme: HTMLElement
  sbAi: HTMLElement
  searchInput: HTMLInputElement
  chatResizer: HTMLElement
  sidebarResizer: HTMLElement
  editorHost: HTMLElement
}

export interface UiState {
  chatCollapsed: boolean
  sidebarCollapsed: boolean
  chatWidth: number
  sidebarWidth: number
  theme: ThemeName
}

export type ViewName = 'explorer' | 'search' | 'scm'
