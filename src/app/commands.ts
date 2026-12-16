import { hostAvailable, lastHostPath } from '../host/bridge/host-fs'
import { openQuickOpen } from '../quick-open'
import { toggleTheme } from '../layout'
import type { Workspace } from '../tabs/types'
import { loadLastWorkspace } from '../workspace'
import { confirmDiscardIfDirty, shellBridge } from './shell'
import { toast } from '../ui'

const pickerReady = import.meta.env.DEV ? import('../host/picker/picker') : null

export interface CommandsDeps {
  workspace: Workspace
  scmChangedFiles: () => Array<{ path: string }>
  openFolder: () => void
  reopenLastFolder: () => void
  addFolder: () => void
  openWorkspaceFile: () => void
  saveWorkspaceFile: () => void
  refreshWorkspace: () => void
  newFile: () => void
  newFolder: () => void
  newWindow: () => void
  saveActive: () => void
  saveAll: () => void
  openSettings: () => void
}

const fileMenuBtn = document.getElementById('btn-file-menu')
const fileMenu = document.getElementById('file-menu')

export function fileMenuOpen(): boolean {
  return !!fileMenu && !fileMenu.classList.contains('is-hidden')
}

export function setFileMenuOpen(open: boolean): void {
  if (!fileMenu || !fileMenuBtn) return
  fileMenu.classList.toggle('is-hidden', !open)
  fileMenuBtn.setAttribute('aria-expanded', String(open))
  if (open) void refreshFileMenu()
}

async function refreshFileMenu(): Promise<void> {
  const reopen = document.getElementById('menu-reopen') as HTMLButtonElement | null
  if (reopen) {
    const handles = await loadLastWorkspace()
    let hostPath = ''
    if (import.meta.env.DEV) hostPath = lastHostPath()
    reopen.disabled = !handles?.length && !hostPath
    reopen.title = handles?.length
      ? `Reopen ${handles.map((directoryHandle) => directoryHandle.name).join(' + ')}`
      : hostPath
        ? `Reopen ${hostPath}`
        : 'No folder has been opened in this browser yet'
  }
  if (import.meta.env.DEV) {
    const hostItem = document.getElementById('menu-open-host') as HTMLButtonElement | null
    if (hostItem) {
      const available = await hostAvailable()
      hostItem.disabled = !available
      hostItem.title = available
        ? 'Open a folder on the machine running the dev server'
        : 'Only available when CodeChat is served by its dev server'
    }
  }
  const changed = deps!.scmChangedFiles().length > 0
  for (const command of ['save', 'save-all']) {
    const item = document.querySelector<HTMLButtonElement>(`.menu-item[data-command="${command}"]`)
    if (item) item.disabled = !changed
  }
  const saveWorkspace = document.querySelector<HTMLButtonElement>('.menu-item[data-command="save-workspace"]')
  if (saveWorkspace) saveWorkspace.disabled = !deps!.workspace.roots.length
}

let deps: CommandsDeps | null = null

export function initCommands(d: CommandsDeps): void {
  deps = d
  const commands: Record<string, () => void> = {
    'open-folder': () => void deps!.openFolder(),
    ...(import.meta.env.DEV ? { 'open-host-folder': () => void pickerReady!.then((m) => m.openHostPicker()) } : {}),
    'reopen-folder': () => void deps!.reopenLastFolder(),
    'add-folder': () => void deps!.addFolder(),
    'open-workspace': () => void deps!.openWorkspaceFile(),
    'save-workspace': () => void deps!.saveWorkspaceFile(),
    refresh: () => void deps!.refreshWorkspace(),
    'new-file': () => deps!.newFile(),
    'new-folder': () => void deps!.newFolder(),
    'new-window': () => deps!.newWindow(),
    save: () => void deps!.saveActive(),
    'save-all': () => void deps!.saveAll(),
    'quick-open': () => openQuickOpen(),
    'toggle-theme': () => toggleTheme(),
    settings: () => deps!.openSettings(),
    reload: () => {
      void (async () => {
        if (!(await confirmDiscardIfDirty())) return
        const shell = shellBridge()
        if (shell) {
          // Equivalent of the outdated modal's "Rebuild & Restart": rebuild, then the
          // app relaunches itself. On failure the shell stays alive — surface the error.
          const btn = document.getElementById('btn-reload')
          btn?.setAttribute('disabled', '')
          const result = await shell.rebuild()
          btn?.removeAttribute('disabled')
          if (!result.ok) toast(`Rebuild failed: ${(result.error ?? '').split('\n').slice(-6).join(' ')}`, 'err')
          return
        }
        window.location.reload()
      })()
    },
  }

  for (const buttonEl of document.querySelectorAll<HTMLElement>('[data-command]')) {
    buttonEl.addEventListener('click', () => commands[buttonEl.dataset.command!]?.())
  }

  fileMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation()
    setFileMenuOpen(!fileMenuOpen())
  })
  fileMenu?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('.menu-item')) setFileMenuOpen(false)
  })
  document.addEventListener('click', () => setFileMenuOpen(false))
}
