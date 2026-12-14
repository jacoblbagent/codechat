import type { monaco } from '../monaco/monaco'
import type { ChatPanel } from '../chats'
import type { UiState } from '../types'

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
