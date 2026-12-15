/* ══════════════════════════════════════════════════════════════
   Explorer tree + multi-selection
   ══════════════════════════════════════════════════════════════
   Renders the workspace tree and owns the multi-selection state.
   Ctrl/Cmd+click toggles a file in the set; Shift+click replaces it with the
   range from the anchor; plain click opens the file and selects just it.
   visibleFilePaths is the ordered list of currently-visible file rows,
   rebuilt every renderTree pass, and drives the range. */

import { fileIcon, folderIcon } from '../monaco'
import { openTreeMenu, markRow, handleMenuKey } from '../ui/context-menu'
import type { TreeNode } from '../workspace'
import type { ExplorerTreeDeps } from './types'
import { ROW_BASE_PADDING_PX, ROW_INDENT_PX } from './constants'
import { isIgnoredPath } from './ignored'

let deps: ExplorerTreeDeps | null = null

export function initExplorerTree(d: ExplorerTreeDeps): void {
  deps = d
}

const els = () => deps!.elements
const workspace = () => deps!.workspace
const tabState = () => deps!.tabState
const openFile = (path: string) => deps!.openFile(path)
const escapeHtml = (raw: string) => deps!.escapeHtml(raw)

const selectedPaths = new Set<string>()
let selectionAnchor: string | null = null
let visibleFilePaths: string[] = []

function updateSelectionBadge(): void {
  const el = els().selectionCount
  if (!el) return
  const selectedPathCount = selectedPaths.size
  el.hidden = selectedPathCount < 2
  el.textContent = selectedPathCount >= 2 ? `${selectedPathCount} selected` : ''
}

function clearSelection(): void {
  if (!selectedPaths.size) return
  selectedPaths.clear()
  selectionAnchor = null
  renderTree()
}

function onFileRowClick(e: MouseEvent, path: string): void {
  if (e.metaKey || e.ctrlKey) {
    if (selectedPaths.has(path)) selectedPaths.delete(path)
    else {
      selectedPaths.add(path)
      selectionAnchor = path
    }
    renderTree()
    return
  }
  if (e.shiftKey && selectionAnchor && selectionAnchor !== path) {
    const anchorIndex = visibleFilePaths.indexOf(selectionAnchor)
    const targetFileIndex = visibleFilePaths.indexOf(path)
    if (anchorIndex !== -1 && targetFileIndex !== -1) {
      const [lowerBound, upperBound] = anchorIndex < targetFileIndex ? [anchorIndex, targetFileIndex] : [targetFileIndex, anchorIndex]
      selectedPaths.clear()
      for (let fileIndex = lowerBound; fileIndex <= upperBound; fileIndex++) selectedPaths.add(visibleFilePaths[fileIndex])
      renderTree()
      return
    }
  }
  selectionAnchor = path
  selectedPaths.clear()
  selectedPaths.add(path)
  openFile(path)
}

export function renderTree(): void {
  const elements = els()
  elements.tree.innerHTML = ''
  visibleFilePaths = []
  for (const selectedPath of [...selectedPaths]) if (!workspace().get(selectedPath)) selectedPaths.delete(selectedPath)
  const rootTrees = workspace().treeRoots()

  const build = (list: TreeNode[], depth: number, container: HTMLElement): void => {
    for (const node of list) {
      const rowEl = document.createElement('div')
      rowEl.className = 'row'
      rowEl.style.paddingLeft = `${ROW_BASE_PADDING_PX + depth * ROW_INDENT_PX}px`
      rowEl.style.setProperty('--d', String(depth))
      if (depth > 0) rowEl.classList.add('guides')
      rowEl.setAttribute('role', 'treeitem')
      rowEl.tabIndex = 0
      rowEl.title = node.path

      if (node.kind === 'dir') {
        const collapsed = workspace().isCollapsed(node.path)
        rowEl.classList.toggle('is-open', !collapsed)
        rowEl.innerHTML =
          `<span class="twisty"><svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6 4l4 4-4 4"/></svg></span>` +
          `<span class="ico">${folderIcon(!collapsed)}</span>` +
          `<span class="name">${escapeHtml(node.name)}</span>`
        rowEl.addEventListener('click', () => workspace().toggleDir(node.path))
        rowEl.addEventListener('keydown', (e) => {
          if (handleMenuKey(e, rowEl, node.path, 'dir')) return
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            workspace().toggleDir(node.path)
          }
        })
        rowEl.addEventListener('contextmenu', (e) => {
          e.preventDefault()
          markRow(rowEl)
          openTreeMenu(node.path, 'dir', e.clientX, e.clientY)
        })
        container.appendChild(rowEl)
        if (!collapsed) build(node.children, depth + 1, container)
      } else {
        const file = workspace().get(node.path)
        if (node.path === tabState().activePath) rowEl.classList.add('is-active')
        if (selectedPaths.has(node.path)) rowEl.classList.add('is-selected')
        visibleFilePaths.push(node.path)
        rowEl.innerHTML =
          `<span class="twisty"></span>` +
          `<span class="ico">${fileIcon(node.name)}</span>` +
          `<span class="name">${escapeHtml(node.name)}</span>` +
          (workspace().isDirty(node.path) ? '<span class="dirty"></span>' : '')
        if (file?.binary) rowEl.style.opacity = '0.55'
        if (isIgnoredPath(node.path)) rowEl.classList.add('is-ignored')
        rowEl.addEventListener('click', (e) => onFileRowClick(e, node.path))
        rowEl.addEventListener('keydown', (e) => {
          if (handleMenuKey(e, rowEl, node.path, 'file')) return
          if (e.key === 'Enter') {
            e.preventDefault()
            openFile(node.path)
          }
        })
        rowEl.addEventListener('contextmenu', (e) => {
          e.preventDefault()
          markRow(rowEl)
          openTreeMenu(node.path, 'file', e.clientX, e.clientY)
        })
        container.appendChild(rowEl)
      }
    }
  }

  for (const rootNode of rootTrees) {
    const rootName = rootNode.name
    const collapsed = workspace().isRootCollapsed(rootName)
    const rootRow = document.createElement('div')
    rootRow.className = collapsed ? 'row' : 'row is-open'
    rootRow.style.paddingLeft = `${ROW_BASE_PADDING_PX}px`
    rootRow.setAttribute('role', 'treeitem')
    rootRow.tabIndex = 0
    rootRow.title = rootName
    rootRow.innerHTML =
      `<span class="twisty"><svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6 4l4 4-4 4"/></svg></span>` +
      `<span class="ico">${folderIcon(!collapsed)}</span>` +
      `<span class="name">${escapeHtml(rootName)}</span>`
    rootRow.addEventListener('click', () => workspace().toggleRoot(rootName))
    rootRow.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        workspace().toggleRoot(rootName)
      }
    })
    elements.tree.appendChild(rootRow)

    if (!collapsed) {
      if (rootNode.children.length) {
        build(rootNode.children, 1, elements.tree)
      } else {
        const hint = document.createElement('div')
        hint.className = 'row'
        hint.style.color = 'var(--fg-dim)'
        hint.textContent = 'No files'
        elements.tree.appendChild(hint)
      }
    }
  }

  if (!rootTrees.length) {
    const hint = document.createElement('div')
    hint.className = 'row'
    hint.style.color = 'var(--fg-dim)'
    hint.textContent = 'No files — open a folder.'
    elements.tree.appendChild(hint)
  }

  elements.wsName.textContent = workspace().displayName
  deps!.updateWindowTitle()
  if (elements.explorerTitle) {
    const single = workspace().roots.length === 1
    elements.explorerTitle.textContent = single ? `/${workspace().rootName}` : 'Explorer'
    elements.explorerTitle.classList.toggle('is-path', single)
    elements.explorerTitle.title = single ? `/${workspace().rootName}` : ''
  }
  deps!.syncBranchLabel()
  updateSelectionBadge()
}

export function installTreeListeners(): void {
  const elements = els()
  elements.tree.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && selectedPaths.size) {
      e.preventDefault()
      e.stopPropagation()
      clearSelection()
      return
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a' && visibleFilePaths.length) {
      e.preventDefault()
      selectedPaths.clear()
      for (const selectedPath of visibleFilePaths) selectedPaths.add(selectedPath)
      renderTree()
    }
  })
  elements.tree.addEventListener('click', (e) => {
    if (e.target === elements.tree) clearSelection()
  })
}
