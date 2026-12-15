/* ══════════════════════════════════════════════════════════════
   Context menu
   ══════════════════════════════════════════════════════════════
   Popup menu machinery (open/close/render, global listeners) plus the
   tree/tab menu builders. Wired once at boot via initContextMenu. */

import { copyText } from '../lib/clipboard'
import { joinPath } from '../lib/paths'
import { closeTab, openFile, remapPathEverywhere, renderTabs, tabState, CLOSE_TAB_CHORD, SAVE_CHORD, PREVIEW_PREFIX } from '../tabs'
import type { MenuEntry } from './types'
import type { createWorkspace } from '../workspace'
import { confirmDelete, showPrompt, toast } from './index'

export type Workspace = ReturnType<typeof createWorkspace>

export interface ContextMenuDeps {
  tree: HTMLElement
  workspace: Workspace
  escapeHtml: (raw: string) => string
  getChat: () => { setActiveFile(): void } | null
  renderTree: () => void
  renderScm: () => void
  savePath: (path: string) => Promise<'disk' | 'memory'>
}

let deps: ContextMenuDeps | null = null

const popupMenu = document.createElement('div')

export function initContextMenu(d: ContextMenuDeps): void {
  deps = d

  popupMenu.className = 'popup-menu is-hidden'
  popupMenu.setAttribute('role', 'menu')
  document.body.appendChild(popupMenu)

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (menuOpen() && !popupMenu.contains(e.target as Node)) hideMenu()
    },
    true,
  )

  window.addEventListener('resize', hideMenu)
  window.addEventListener('blur', hideMenu)

  document.addEventListener('keydown', (e) => {
    if (!menuOpen()) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      hideMenu()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    e.stopPropagation()
    const items = [...popupMenu.querySelectorAll<HTMLButtonElement>('.menu-item:not(:disabled)')]
    if (!items.length) return
    const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement)
    const step = e.key === 'ArrowDown' ? 1 : -1
    items[(activeIndex + step + items.length) % items.length].focus()
  })
}

function absolutePathFor(path: string): string {
  const located = deps!.workspace.rootFor(path)
  if (import.meta.env.DEV && located?.root.hostPath) {
    return joinPath(located.root.hostPath, located.rel)
  }
  return path
}

function copyToClipboard(text: string, message: string): void {
  void copyText(text).then((copied) => toast(copied ? message : 'Clipboard unavailable', copied ? 'ok' : 'err'))
}

function renameFromMenu(path: string): void {
  const oldName = path.split('/').pop() ?? path
  void showPrompt('Rename', path, oldName, 'Rename').then((input) => {
    if (input == null) return
    void deps!.workspace.rename(path, input).then(
      (newPath) => {
        if (newPath !== path) remapPathEverywhere(path, newPath)
        renderTabs()
        deps!.renderTree()
        deps!.renderScm()
        deps!.getChat()?.setActiveFile()
        if (newPath !== path) toast(`Renamed to ${newPath.split('/').pop()}`, 'ok')
      },
      (err: Error) => toast(err.message, 'err'),
    )
  })
}

function renderMenu(entries: MenuEntry[], label: string): void {
  popupMenu.innerHTML = ''
  popupMenu.setAttribute('aria-label', label)
  for (const entry of entries) {
    if (entry.sep) {
      const separatorEl = document.createElement('div')
      separatorEl.className = 'menu-sep'
      separatorEl.setAttribute('role', 'separator')
      popupMenu.appendChild(separatorEl)
      continue
    }
    const item = document.createElement('button')
    item.type = 'button'
    item.className = 'menu-item'
    item.setAttribute('role', 'menuitem')
    item.disabled = !!entry.disabled
    if (entry.title) item.title = entry.title
    item.innerHTML = deps!.escapeHtml(entry.label) + (entry.shortcut ? `<kbd>${entry.shortcut}</kbd>` : '')
    item.addEventListener('click', () => {
      hideMenu()
      entry.run()
    })
    popupMenu.appendChild(item)
  }
}

export function openMenu(entries: MenuEntry[], label: string, clickX: number, clickY: number): void {
  renderMenu(entries, label)
  popupMenu.classList.remove('is-hidden')
  const rect = popupMenu.getBoundingClientRect()
  const left = Math.max(6, Math.min(clickX, window.innerWidth - rect.width - 6))
  const menuTop = Math.max(6, Math.min(clickY, window.innerHeight - rect.height - 6))
  popupMenu.style.left = `${left}px`
  popupMenu.style.top = `${menuTop}px`
  popupMenu.querySelector<HTMLButtonElement>('.menu-item:not(:disabled)')?.focus()
}

function hideMenu(): void {
  popupMenu.classList.add('is-hidden')
  document.querySelectorAll('.row.is-ctx').forEach((rowEl) => rowEl.classList.remove('is-ctx'))
}

function menuOpen(): boolean {
  return !popupMenu.classList.contains('is-hidden')
}

function deleteFromMenu(path: string): void {
  const onDisk = !!deps!.workspace.rootFor(path)?.root.handle
  void confirmDelete(path, onDisk).then((confirmed) => {
    if (!confirmed) return
    void deps!.workspace.delete(path).then(
      (where) => {
        closeTab(path)
        closeTab(PREVIEW_PREFIX + path)
        renderTabs()
        deps!.renderTree()
        deps!.renderScm()
        toast(where === 'disk' ? `Deleted ${path}` : `Removed ${path} from the workspace`, 'ok')
      },
      (err: Error) => toast(err.message, 'err'),
    )
  })
}

function saveFromMenu(path: string): void {
  void deps!.savePath(path).then(
    (where) => {
      renderTabs()
      deps!.renderTree()
      deps!.renderScm()
      toast(where === 'disk' ? `Saved ${path} to disk` : `Saved ${path} (in-memory workspace)`, 'ok')
    },
    (err: Error) => toast(`Save failed: ${err.message}`, 'err'),
  )
}

function treeMenuEntries(node: { path: string; kind: 'dir' | 'file' }): MenuEntry[] {
  const workspace = deps!.workspace
  const absolute = absolutePathFor(node.path)
  if (node.kind === 'dir') {
    const collapsed = workspace.isCollapsed(node.path)
    return [
      {
        label: collapsed ? 'Expand Folder' : 'Collapse Folder',
        run: () => workspace.toggleDir(node.path),
      },
      { label: 'Collapse All', run: () => workspace.collapseAll() },
      { sep: true },
      { label: 'Rename…', title: 'Rename this folder', run: () => renameFromMenu(node.path) },
      { label: 'Copy Path', title: absolute, run: () => copyToClipboard(absolute, `Copied ${absolute}`) },
      { label: 'Copy Relative Path', title: node.path, run: () => copyToClipboard(node.path, `Copied ${node.path}`) },
    ]
  }
  const isOpen = tabState.openTabs.includes(node.path)
  return [
    { label: 'Open', run: () => openFile(node.path) },
    { label: 'Close', shortcut: CLOSE_TAB_CHORD, disabled: !isOpen, run: () => closeTab(node.path) },
    { label: 'Save', shortcut: SAVE_CHORD, disabled: !workspace.isDirty(node.path), run: () => saveFromMenu(node.path) },
    { label: 'Rename…', title: 'Rename this file', run: () => renameFromMenu(node.path) },
    { sep: true },
    { label: 'Copy Path', title: absolute, run: () => copyToClipboard(absolute, `Copied ${absolute}`) },
    { label: 'Copy Relative Path', title: node.path, run: () => copyToClipboard(node.path, `Copied ${node.path}`) },
    { sep: true },
    {
      label: 'Reveal in Explorer',
      run: () => {
        workspace.reveal(node.path)
        deps!.renderTree()
      },
    },
    { sep: true },
    {
      label: 'Delete File…',
      title: workspace.rootFor(node.path)?.root.handle ? `Delete ${absolute}` : 'Open a folder to delete files',
      disabled: !workspace.rootFor(node.path)?.root.handle,
      run: () => deleteFromMenu(node.path),
    },
  ]
}

export function openTreeMenu(path: string, kind: 'dir' | 'file', clickX: number, clickY: number): void {
  openMenu(treeMenuEntries({ path, kind }), kind === 'dir' ? 'Folder actions' : 'File actions', clickX, clickY)
}

export function markRow(rowEl: HTMLElement): void {
  deps!.tree.querySelectorAll('.row.is-ctx').forEach((row) => row.classList.remove('is-ctx'))
  rowEl.classList.add('is-ctx')
}

export function handleMenuKey(e: KeyboardEvent, rowEl: HTMLElement, path: string, kind: 'dir' | 'file'): boolean {
  if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return false
  e.preventDefault()
  markRow(rowEl)
  const rect = rowEl.getBoundingClientRect()
  openTreeMenu(path, kind, rect.left + 18, rect.bottom - 2)
  return true
}

export {
  absolutePathFor,
  copyToClipboard,
  renameFromMenu,
  saveFromMenu,
  deleteFromMenu,
}
