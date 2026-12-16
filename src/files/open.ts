import type { RelaunchState } from '../app/types'
import { renderTree } from '../explorer'
import { hostAvailable, hostOpenFile } from '../host/bridge/host-fs'
import { renderRecentFolders } from '../host/picker/recents'
import { loadHostTree } from '../host/picker/tree'
import { loadSession, saveSession } from '../tabs/session'
import { openFile, renderTabs, tabState, type Session } from '../tabs'
import { toast } from '../ui'
import {
  canOpenDirectory,
  clearLastWorkspace,
  directoryPermission,
  loadLastWorkspace,
  saveLastWorkspace,
} from '../workspace'
import { deps } from './state'

export function applyDirectory(opened: number, skipped: number, session: Session | null): void {
  const d = deps!
  d.resetForNewFolder()
  tabState.openTabs = []
  d.cursorHistory.reset()
  tabState.activePath = null
  d.editor.setModel(null)
  d.elements.welcome.classList.remove('is-hidden')
  if (import.meta.env.DEV) renderRecentFolders()
  d.chat?.()?.setActiveFile()
  renderTabs()
  renderTree()
  toast(`Opened ${d.workspace.displayName} — ${opened} files${skipped ? `, ${skipped} skipped` : ''}`, 'ok')

  const remembered = (session?.tabs ?? []).filter((path) => {
    const file = d.workspace.get(path)
    return !!file && !file.binary
  })
  if (remembered.length) {
    for (const path of remembered) openFile(path, true, false)
    const active = session?.active && remembered.includes(session.active) ? session.active : remembered[0]
    openFile(active, true, false)
    return
  }
  const first = d.workspace.paths()[0]
  if (first) openFile(first, true, false)
  void d.refreshGit()
}

export async function openFolder(): Promise<void> {
  const d = deps!
  if (!canOpenDirectory()) {
    pickFilesFallback(true)
    return
  }
  try {
    const { handle, opened, skipped } = await d.workspace.openDirectory()
    await saveLastWorkspace([handle])
    applyDirectory(opened, skipped, loadSession(d.workspace.identity))
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return
    toast((err as Error).message, 'err')
  }
}

export async function addFolder(): Promise<void> {
  const d = deps!
  try {
    if (import.meta.env.DEV && (await hostAvailable())) {
      const { openHostPickerFor } = await import('../host/picker/picker')
      await openHostPickerFor(true)
      return
    }
    if (!canOpenDirectory()) {
      pickFilesFallback(true)
      return
    }
    const { handle, opened } = await d.workspace.addDirectory()
    const realHandles = d.workspace.roots.filter((workspaceRoot) => !!workspaceRoot.handle).map((workspaceRoot) => workspaceRoot.handle as FileSystemDirectoryHandle)
    await saveLastWorkspace(realHandles)
    renderTree()
    saveSession()
    toast(`Added ${handle.name} — ${opened} file${opened === 1 ? '' : 's'}`, 'ok')
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return
    toast((err as Error).message, 'err')
  }
}

export async function reopenHandles(handles: FileSystemDirectoryHandle[]): Promise<boolean> {
  const d = deps!
  const granted: FileSystemDirectoryHandle[] = []
  const prompt: FileSystemDirectoryHandle[] = []
  for (const handle of handles) {
    const permission = await directoryPermission(handle)
    if (permission === 'granted') granted.push(handle)
    else if (permission === 'prompt') prompt.push(handle)
  }
  if (granted.length) {
    d.workspace.clearWorkspace()
    let opened = 0
    let skipped = 0
    for (const handle of granted) {
      try {
        const result = d.workspace.roots.length
          ? await d.workspace.addDirectory(handle)
          : await d.workspace.openDirectory(handle)
        opened += result.opened
        skipped += result.skipped
      } catch {
      }
    }
    await saveLastWorkspace(granted)
    applyDirectory(opened, skipped, loadSession(d.workspace.identity))
  }
  if (prompt.length) {
    toast(`${d.workspace.displayName} — permission needs a click`, 'info', 15000, {
      label: 'Reopen',
      onClick: () => void reopenHandles(prompt),
    })
    return true
  }
  if (!granted.length) {
    await clearLastWorkspace()
    return false
  }
  return true
}

export async function restoreLastFolder(): Promise<void> {
  if (!canOpenDirectory()) return
  const handles = await loadLastWorkspace()
  if (!handles?.length) return
  await reopenHandles(handles)
}

export async function reopenLastFolder(): Promise<void> {
  if (import.meta.env.DEV) {
    const { restoreHostFolder } = await import('../host/picker/picker')
    if (await restoreHostFolder()) return
  }
  const handles = await loadLastWorkspace()
  if (!handles?.length) {
    toast('No folder has been opened in this browser yet', 'info')
    return
  }
  await reopenHandles(handles)
}

function pickFilesFallback(directory: boolean): void {
  const d = deps!
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  if (directory) {
    input.setAttribute('webkitdirectory', '')
    input.setAttribute('directory', '')
  }
  input.addEventListener('change', async () => {
    if (!input.files?.length) return
    const addedCount = await d.workspace.addFiles(input.files)
    renderTree()
    toast(`Added ${addedCount} file${addedCount === 1 ? '' : 's'} to the workspace`, 'ok')
    const first = d.workspace.paths()[0]
    if (first) openFile(first, true, false)
  })
  input.click()
}

export async function openLinkedFile(): Promise<boolean> {
  const d = deps!
  const wanted = new URLSearchParams(location.search).get('open')
  if (!wanted) return false
  if (!(await hostAvailable())) return false
  try {
    const target = await hostOpenFile(wanted)
    const { opened, skipped } = await loadHostTree(d.workspace, target.root)
    applyDirectory(opened, skipped, loadSession(d.workspace.identity))
    openFile(target.path, true)
    d.elements.tree.querySelector('.row.is-active')?.scrollIntoView({ block: 'nearest' })
  } catch (err) {
    toast(`Could not open ${wanted}: ${(err as Error).message}`, 'err')
    return false
  }
  history.replaceState(null, '', location.pathname + location.hash)
  return true
}

export async function applyRelaunchState(state: RelaunchState): Promise<boolean> {
  const d = deps!
  if (!state?.hostPath) return false
  const { opened, skipped } = await loadHostTree(d.workspace, state.hostPath)
  applyDirectory(opened, skipped, {
    root: d.workspace.identity,
    tabs: (state.tabs ?? []).filter((tabId): tabId is string => typeof tabId === 'string'),
    active: typeof state.active === 'string' ? state.active : null,
  })
  return true
}
