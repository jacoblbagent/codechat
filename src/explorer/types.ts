import type { Workspace } from '../tabs/types'

export interface ExplorerTreeElements {
  tree: HTMLElement
  wsName: HTMLElement
  explorerTitle: HTMLElement | null
  selectionCount: HTMLElement | null
}

export interface ExplorerTreeDeps {
  elements: ExplorerTreeElements
  workspace: Workspace
  tabState: { activePath: string | null }
  openFile: (path: string) => void
  escapeHtml: (raw: string) => string
  updateWindowTitle: () => void
  syncBranchLabel: () => void
}
