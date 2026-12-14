import type { monaco } from '../monaco/monaco'
import type { MenuEntry } from '../types'
import type { createWorkspace } from '../workspace/workspace'

export type Workspace = ReturnType<typeof createWorkspace>

export interface TabsElements {
  tabs: HTMLElement
  welcome: HTMLElement
  mdPreview: HTMLElement
  htmlPreview: HTMLIFrameElement
  sbIndent: HTMLElement
  sbLang: HTMLElement
}

export interface TabsDeps {
  elements: TabsElements
  workspace: Workspace
  models: Map<string, monaco.editor.ITextModel>
  editor: monaco.editor.IStandaloneCodeEditor
  openMenu: (entries: MenuEntry[], label: string, clickX: number, clickY: number) => void
  getChat: () => { setActiveFile: () => void } | null | undefined
  renderTree: () => void
  renderRecentFolders: () => void
  scheduleSaveSession: () => void
  openGitDiffTab: (path: string, staged: boolean, keepFocus?: boolean, origPath?: string) => Promise<void> | void
  hideDiffView: () => void
  closeSettings: () => void
  closeSettingsJson: () => void
  renameFromMenu: (path: string) => void
  copyToClipboard: (text: string, message: string) => void
  absolutePathFor: (path: string) => string
  saveFromMenu: (path: string) => void
  deleteFromMenu: (path: string) => void
  escapeHtml: (rawText: string) => string
}
