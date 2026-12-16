import { escapeHtml } from '../../lib/escape'
import { joinPath } from '../../lib/paths'
import { folderIcon } from '../../monaco'
import type { ToastAction, ToastKind } from '../../ui'
import { forgetHostPath, hostAvailable, hostInfo, hostList, hostRootOf, lastHostPath } from '../bridge/host-fs'
import { recentHostFolders } from './recent-folders'
import { loadHostTree } from './tree'
import { currentHostFolder } from './window'
import type { HostEntry, HostSession, HostWorkspace } from '../bridge/types'

export interface HostPickerDeps {
  workspace: HostWorkspace
  toast: (message: string, kind?: ToastKind, ms?: number, action?: ToastAction) => void
  applyDirectory: (opened: number, skipped: number, session: HostSession | null) => void
  loadSession: (root: string) => HostSession | null
  renderTree: () => void
  saveSession: () => void
}

let deps: HostPickerDeps | null = null
let resolveDeps: (d: HostPickerDeps) => void = () => {}
const depsReady = new Promise<HostPickerDeps>((resolve) => { resolveDeps = resolve })

let hostPath = ''
let hostParent: string | null = null
let hostEntries: HostEntry[] = []
let hostSelected = ''
let hostPickerAddMode = false

const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T

function hostEls() {
  return {
    open: byId('host-open'),
    path: byId<HTMLInputElement>('host-path'),
    list: byId('host-list'),
    hint: byId('host-hint'),
    up: byId<HTMLButtonElement>('host-up'),
  }
}

export function renderHostRecents(): void {
  if (!import.meta.env.DEV) return
  const wrap = document.getElementById('host-recent')
  const rowEl = document.getElementById('host-recent-row')
  if (!wrap || !rowEl) return
  const current = currentHostFolder(deps!.workspace).replace(/\/+$/, '')
  const list = recentHostFolders().filter((refPath) => refPath.replace(/\/+$/, '') !== current)
  if (!list.length) {
    wrap.classList.add('is-hidden')
    return
  }
  wrap.classList.remove('is-hidden')
  rowEl.innerHTML = ''
  for (const path of list) {
    const buttonEl = document.createElement('button')
    buttonEl.className = 'recent-btn'
    buttonEl.type = 'button'
    buttonEl.title = `Open ${path}`
    const name = path.split('/').filter(Boolean).pop() || path
    buttonEl.innerHTML = `${folderIcon(false)}<span class="recent-name">${escapeHtml(name)}</span>`
    buttonEl.addEventListener('click', () => void openHostFolder(path))
    rowEl.appendChild(buttonEl)
  }
}

export async function openHostPicker(startAt?: string): Promise<void> {
  const d = await depsReady
  const info = await hostInfo()
  if (!info) {
    d.toast('Host folders need the dev server — a static build can only use the picker', 'err')
    return
  }
  hostEls().open.classList.remove('is-hidden')
  renderHostRecents()
  hostEls().hint.textContent = `shared root: ${info.root}`
  await browseHost(startAt || lastHostPath() || joinPath(info.root, 'Code'), info.root)
}

export function closeHostPicker(): void {
  hostEls().open.classList.add('is-hidden')
}

async function browseHost(target: string, fallback?: string): Promise<void> {
  const wanted = target.trim()
  if (!wanted) return
  try {
    const listing = await hostList(wanted)
    hostPath = listing.path
    hostParent = listing.parent
    hostEntries = listing.entries
    hostSelected = ''
  } catch (err) {
    if (fallback) return browseHost(fallback)
    deps!.toast((err as Error).message, 'err')
    return
  }
  hostEls().path.value = hostPath
  hostEls().up.disabled = !hostParent
  hostEls().hint.textContent = `${hostEntries.length} folder${hostEntries.length === 1 ? '' : 's'}`
  renderHostList()
}

function renderHostList(): void {
  hostEls().list.innerHTML = ''
  if (!hostEntries.length) {
    hostEls().list.innerHTML = '<div class="host-row host-empty muted">No subfolders here</div>'
    return
  }
  for (const entry of hostEntries) {
    const rowEl = document.createElement('div')
    rowEl.className = `host-row${entry.path === hostSelected ? ' is-sel' : ''}`
    rowEl.setAttribute('role', 'option')
    rowEl.dataset.path = entry.path
    rowEl.innerHTML = `${folderIcon(false)}<span class="host-row-name">${escapeHtml(entry.name)}</span>`
    rowEl.addEventListener('click', () => {
      hostSelected = entry.path
      renderHostList()
    })
    rowEl.addEventListener('dblclick', () => void browseHost(entry.path))
    hostEls().list.appendChild(rowEl)
  }
}

export async function openHostPickerFor(addMode: boolean): Promise<void> {
  hostPickerAddMode = addMode
  await openHostPicker()
}

export async function openHostFolder(path?: string, addMode = false): Promise<void> {
  const target = path ?? (hostSelected || hostPath)
  if (!target) return
  try {
    const d = await depsReady
    const { opened, skipped } = await loadHostTree(d.workspace, target, addMode)
    closeHostPicker()
    if (addMode) {
      d.renderTree()
      d.saveSession()
      d.toast(`Added ${target.split('/').pop() || target} — ${opened} file${opened === 1 ? '' : 's'}`, 'ok')
      return
    }
    d.applyDirectory(opened, skipped, d.loadSession(d.workspace.identity))
  } catch (err) {
    deps?.toast(`Could not open ${target}: ${(err as Error).message}`, 'err')
  }
}

export async function restoreHostFolder(): Promise<boolean> {
  const path = lastHostPath()
  if (!path) return false
  if (!(await hostAvailable())) return false
  try {
    const d = await depsReady
    const { opened, skipped } = await loadHostTree(d.workspace, path)
    d.applyDirectory(opened, skipped, d.loadSession(d.workspace.identity))
    return true
  } catch {
    forgetHostPath()
    return false
  }
}

export function initHostPicker(d: HostPickerDeps): void {
  deps = d
  resolveDeps(d)
  if (!import.meta.env.DEV) return

  hostEls().path.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      void browseHost(hostEls().path.value)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      closeHostPicker()
    }
  })
  document.getElementById('host-up')?.addEventListener('click', () => {
    if (hostParent) void browseHost(hostParent)
  })
  document.getElementById('host-confirm')?.addEventListener('click', () => {
    const addMode = hostPickerAddMode
    hostPickerAddMode = false
    void openHostFolder(undefined, addMode)
  })
  document.getElementById('host-cancel')?.addEventListener('click', closeHostPicker)
  hostEls().open.addEventListener('click', (e) => {
    if (e.target === hostEls().open) closeHostPicker()
  })
}
