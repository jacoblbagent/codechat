import type { ToastKind } from '../ui'

const pickerReady = import.meta.env.DEV ? import('../host/picker/picker') : null
const pickerStateReady = import.meta.env.DEV ? import('../host/picker/picker-state') : null

export interface KeymapDeps {
  elements: { body: HTMLElement }
  uiState: { chatCollapsed: boolean; sidebarCollapsed: boolean }
  workspace: {
    roots: Array<{ hostPath?: string }>
    rootHandle: FileSystemDirectoryHandle | null
  }
  hostRootOf: (handle: FileSystemDirectoryHandle | null) => string
  toast: (message: string, kind?: ToastKind) => void
  isNarrow: () => boolean
  setSidebarOpen: (open: boolean) => void
  setChatOpen: (open: boolean) => void
  setChatCollapsed: (collapsed: boolean) => void
  setSidebarCollapsed: (collapsed: boolean) => void
  toggleChatPanel: () => void
  toggleTheme: () => void
  newFile: () => void
  newFolder: () => void
  refreshWorkspace: () => void
  openFolder: () => void
  openQuickOpen: () => void
  closeQuickOpen: () => void
  isQuickOpenOpen: () => boolean
  openSettings: () => void
  closeSettings: () => void
  saveActive: () => void
  clearTabSelectionIfAny: () => boolean
  fileMenuOpen: () => boolean
  setFileMenuOpen: (open: boolean) => void
  getSettingsPage: () => { isOpen: boolean }
  getSettingsJson: () => { isOpen: boolean; close: () => void } | null
  getChat: () => {
    newChat: () => void
    attachChatSelection: () => boolean
    addSelectionToChat: () => boolean
  } | null
  closeDrawers: () => void
}

let deps: KeymapDeps | null = null

function revealChat(): void {
  if (deps!.isNarrow()) deps!.setChatOpen(true)
  else if (deps!.uiState.chatCollapsed) deps!.setChatCollapsed(false)
}

export function attachSelectionToChat(): void {
  const chat = deps!.getChat()
  if (chat?.attachChatSelection()) {
    revealChat()
    return
  }
  if (!chat?.addSelectionToChat()) return
  revealChat()
}

export function installKeymap(d: KeymapDeps): void {
  deps = d

  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.code !== 'Backquote') return
    e.preventDefault()
    e.stopPropagation()
    if (!import.meta.env.DEV) {
      deps!.toast('Terminal is only available on the dev server', 'info')
      return
    }
    const terminalCwd = deps!.workspace.roots.find((workspaceRoot) => !!workspaceRoot.hostPath)?.hostPath
      ?? deps!.hostRootOf(deps!.workspace.rootHandle)
    void import('../host/terminal').then((terminalModule) => {
      terminalModule.wireTerminal()
      return terminalModule.toggleTerminal(terminalCwd)
    })
  }, true)

  const onKeydown = async (e: KeyboardEvent): Promise<void> => {
    const modKey = e.ctrlKey || e.metaKey

    if (modKey && !e.altKey && e.key.toLowerCase() === 'l') {
      if (e.defaultPrevented) return
      e.preventDefault()
      attachSelectionToChat()
      return
    }

    if (modKey && e.altKey && e.key.toLowerCase() === 'c') {
      e.preventDefault()
      deps!.toggleChatPanel()
      return
    }
    if (modKey && e.altKey && e.key.toLowerCase() === 't') {
      e.preventDefault()
      deps!.toggleTheme()
      return
    }
    if (modKey && e.altKey && e.key.toLowerCase() === 'n') {
      e.preventDefault()
      deps!.newFile()
      return
    }
    if (modKey && e.altKey && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      void deps!.newFolder()
      return
    }
    if (modKey && e.altKey && e.key.toLowerCase() === 'r') {
      e.preventDefault()
      void deps!.refreshWorkspace()
      return
    }
    if (modKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') {
      e.preventDefault()
      if (import.meta.env.DEV) void pickerReady!.then((m) => m.openHostPicker())
      else void deps!.openFolder()
      return
    }
    if (modKey && e.altKey && e.key.toLowerCase() === 'o') {
      e.preventDefault()
      void deps!.openFolder()
      return
    }
    if (import.meta.env.DEV) {
      if (modKey && e.altKey && e.key.toLowerCase() === 'h') {
        e.preventDefault()
        void pickerReady!.then((m) => m.openHostPicker())
        return
      }
    }
    if (modKey && !e.shiftKey && e.key.toLowerCase() === 'p') {
      e.preventDefault()
      deps!.openQuickOpen()
      return
    }
    if (modKey && !e.shiftKey && e.key === ',') {
      e.preventDefault()
      deps!.openSettings()
      return
    }
    if (modKey && e.key.toLowerCase() === 's') {
      e.preventDefault()
      void deps!.saveActive()
      return
    }
    if (modKey && e.key.toLowerCase() === 'b') {
      e.preventDefault()
      if (deps!.isNarrow()) deps!.setSidebarOpen(!deps!.elements.body.classList.contains('sidebar-open'))
      else deps!.setSidebarCollapsed(!deps!.uiState.sidebarCollapsed)
      return
    }
    if (e.key === 'Escape') {
      if (deps!.clearTabSelectionIfAny()) return
      if (deps!.fileMenuOpen()) {
        deps!.setFileMenuOpen(false)
        return
      }
      if (import.meta.env.DEV) {
        const { isHostPickerOpen } = await pickerStateReady!
        if (isHostPickerOpen()) {
          const { closeHostPicker } = await pickerReady!
          closeHostPicker()
          return
        }
      }
      if (deps!.isQuickOpenOpen()) {
        deps!.closeQuickOpen()
        return
      }
      if (deps!.getSettingsPage().isOpen) {
        deps!.closeSettings()
        return
      }
      const settingsJson = deps!.getSettingsJson()
      if (settingsJson?.isOpen) {
        settingsJson.close()
        return
      }
      deps!.closeDrawers()
      return
    }
    if (modKey && e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      deps!.getChat()?.newChat()
    }
  }

  window.addEventListener('keydown', (e) => { void onKeydown(e) })
}
