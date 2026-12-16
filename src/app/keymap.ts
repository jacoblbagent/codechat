import type { ToastKind } from '../ui'

// Global keyboard shortcut handling for the app.
//
// Two entry points:
// - `installKeymap(deps)` registers the main keydown listener (all app shortcuts).
// - `attachSelectionToChat()` is exported so other modules can trigger the
//   "send current selection to chat" action (Ctrl/Cmd+L) programmatically.

// Lazy-loaded dev-only modules. Kept as promises so they are only fetched in
// development builds; in production these stay null and the shortcuts that
// depend on them fall back to non-dev behavior.
const pickerReady = import.meta.env.DEV ? import('../host/picker/picker') : null
const pickerStateReady = import.meta.env.DEV ? import('../host/picker/picker-state') : null

/**
 * Dependencies injected by the app shell at startup. Using dependency
 * injection keeps this module free of direct imports of UI state and lets
 * the keymap be tested in isolation.
 */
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

// The injected dependencies, captured by `installKeymap`. Non-null after
// installation; the `!` assertions below are safe because the keydown
// listener is only registered after `deps` is assigned.
let deps: KeymapDeps | null = null

/**
 * Make the chat panel visible so the user can see the result of an action.
 * On narrow screens the chat is a drawer that must be opened explicitly;
 * on wide screens it may just be collapsed.
 */
function revealChat(): void {
  if (deps!.isNarrow()) deps!.setChatOpen(true)
  else if (deps!.uiState.chatCollapsed) deps!.setChatCollapsed(false)
}

/**
 * Send the current editor selection to the chat panel (Ctrl/Cmd+L).
 * Tries attaching the selection to an existing chat first, then falls back
 * to adding it to a new chat. Reveals the chat panel if either succeeds.
 */
export function attachSelectionToChat(): void {
  const chat = deps!.getChat()
  if (chat?.attachChatSelection()) {
    revealChat()
    return
  }
  if (!chat?.addSelectionToChat()) return
  revealChat()
}

/**
 * Register all global keyboard shortcuts. Must be called once during app
 * startup with the full set of dependencies.
 */
export function installKeymap(d: KeymapDeps): void {
  deps = d

  // Ctrl/Cmd+` toggles the integrated terminal (dev server only).
  // Registered in the capture phase so it wins over other handlers.
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.code !== 'Backquote') return
    e.preventDefault()
    e.stopPropagation()
    if (!import.meta.env.DEV) {
      deps!.toast('Terminal is only available on the dev server', 'info')
      return
    }
    // Use the first workspace root with a host path as the terminal cwd,
    // falling back to the host root of the File System Access handle.
    const terminalCwd = deps!.workspace.roots.find((workspaceRoot) => !!workspaceRoot.hostPath)?.hostPath
      ?? deps!.hostRootOf(deps!.workspace.rootHandle)
    void import('../host/terminal').then((terminalModule) => {
      terminalModule.wireTerminal()
      return terminalModule.toggleTerminal(terminalCwd)
    })
  }, true)

  const onKeydown = async (e: KeyboardEvent): Promise<void> => {
    const modKey = e.ctrlKey || e.metaKey

    // Ctrl/Cmd+L: send the current selection to the chat.
    if (modKey && !e.altKey && e.key.toLowerCase() === 'l') {
      if (e.defaultPrevented) return
      e.preventDefault()
      attachSelectionToChat()
      return
    }

    // Ctrl/Cmd+Alt+C: toggle the chat panel.
    if (modKey && e.altKey && e.key.toLowerCase() === 'c') {
      e.preventDefault()
      deps!.toggleChatPanel()
      return
    }
    // Ctrl/Cmd+Alt+T: toggle the theme.
    if (modKey && e.altKey && e.key.toLowerCase() === 't') {
      e.preventDefault()
      deps!.toggleTheme()
      return
    }
    // Ctrl/Cmd+Alt+N: create a new file.
    if (modKey && e.altKey && e.key.toLowerCase() === 'n') {
      e.preventDefault()
      deps!.newFile()
      return
    }
    // Ctrl/Cmd+Alt+F: create a new folder.
    if (modKey && e.altKey && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      void deps!.newFolder()
      return
    }
    // Ctrl/Cmd+Alt+R: refresh the workspace tree.
    if (modKey && e.altKey && e.key.toLowerCase() === 'r') {
      e.preventDefault()
      void deps!.refreshWorkspace()
      return
    }
    // Ctrl/Cmd+O: open a folder. In dev, use the host file picker;
    // in production, fall back to the File System Access API.
    if (modKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') {
      e.preventDefault()
      if (import.meta.env.DEV) void pickerReady!.then((m) => m.openHostPicker())
      else void deps!.openFolder()
      return
    }
    // Ctrl/Cmd+Alt+O: always use the File System Access folder picker.
    if (modKey && e.altKey && e.key.toLowerCase() === 'o') {
      e.preventDefault()
      void deps!.openFolder()
      return
    }
    // Ctrl/Cmd+Alt+H: open the host file picker (dev only).
    if (import.meta.env.DEV) {
      if (modKey && e.altKey && e.key.toLowerCase() === 'h') {
        e.preventDefault()
        void pickerReady!.then((m) => m.openHostPicker())
        return
      }
    }
    // Ctrl/Cmd+P: open the quick-open palette.
    if (modKey && !e.shiftKey && e.key.toLowerCase() === 'p') {
      e.preventDefault()
      deps!.openQuickOpen()
      return
    }
    // Ctrl/Cmd+, : open settings.
    if (modKey && !e.shiftKey && e.key === ',') {
      e.preventDefault()
      deps!.openSettings()
      return
    }
    // Ctrl/Cmd+S: save the active file.
    if (modKey && e.key.toLowerCase() === 's') {
      e.preventDefault()
      void deps!.saveActive()
      return
    }
    // Ctrl/Cmd+B: toggle the sidebar. On narrow screens the sidebar is a
    // drawer, so toggle its open state instead of the collapsed flag.
    if (modKey && e.key.toLowerCase() === 'b') {
      e.preventDefault()
      if (deps!.isNarrow()) deps!.setSidebarOpen(!deps!.elements.body.classList.contains('sidebar-open'))
      else deps!.setSidebarCollapsed(!deps!.uiState.sidebarCollapsed)
      return
    }
    // Escape: close the topmost open UI layer, in priority order:
    // tab selection -> file menu -> host picker (dev) -> quick open ->
    // settings page -> settings JSON -> drawers.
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
    // Ctrl/Cmd+Shift+K: start a new chat.
    if (modKey && e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      deps!.getChat()?.newChat()
    }
  }

  window.addEventListener('keydown', (e) => { void onKeydown(e) })
}