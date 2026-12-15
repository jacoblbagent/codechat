import { showConfirm } from '../ui'
import type { ShellBridge } from './types'

export interface ShellWorkspace {
  files: Map<string, { path: string; binary?: boolean }>
  isDirty: (path: string) => boolean
}

export interface ShellDeps {
  workspace: ShellWorkspace
}

let deps: ShellDeps | null = null

export function shellBridge(): ShellBridge | null {
  return (window as any).codechatShell ?? null
}

function dirtyBuffers(): string[] {
  const outPaths: string[] = []
  for (const file of deps!.workspace.files.values()) {
    if (!file.binary && deps!.workspace.isDirty(file.path)) outPaths.push(file.path)
  }
  return outPaths
}

export async function confirmDiscardIfDirty(): Promise<boolean> {
  const dirty = dirtyBuffers()
  if (dirty.length === 0) return true
  return showConfirm(
    'Unsaved changes',
    `${dirty.length} unsaved ${dirty.length === 1 ? 'file' : 'files'}: ${dirty.slice(0, 3).join(', ')}${dirty.length > 3 ? ', …' : ''}`,
    'Restarting drops in-memory edits. Save first, or continue anyway.',
    'Restart Anyway',
  )
}

function showOutdatedPopup(): void {
  const shell = shellBridge()
  if (!shell) return
  const overlay = document.createElement('div')
  overlay.className = 'overlay'
  overlay.innerHTML =
    '<div class="palette confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="outdated-title">' +
    '<div class="confirm-head" id="outdated-title">CodeChat is outdated</div>' +
    '<div class="confirm-body">' +
    '<p class="confirm-note">The desktop app is running an older build than the source in this repo. Rebuild to pick up the latest changes, then it restarts with your files open.</p>' +
    '<p class="confirm-note outdated-error" hidden></p>' +
    '</div>' +
    '<div class="confirm-foot">' +
    '<button class="mini-btn" type="button" data-act="later">Later</button>' +
    '<button class="mini-btn" type="button" data-act="relaunch">Restart</button>' +
    '<button class="mini-btn is-danger" type="button" data-act="rebuild">Rebuild &amp; Restart</button>' +
    '</div>' +
    '</div>'
  const errEl = overlay.querySelector<HTMLElement>('.outdated-error')!
  const buttons = [...overlay.querySelectorAll<HTMLButtonElement>('[data-act]')]
  const setBusy = (busy: boolean, note?: string): void => {
    for (const actionButton of buttons) actionButton.disabled = busy
    if (note !== undefined) { errEl.textContent = note; errEl.hidden = false }
  }
  const close = (): void => overlay.remove()
  overlay.addEventListener('click', (e) => {
    const buttonEl = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act]')
    if (buttonEl) {
      const actionKind = buttonEl.dataset.act
      if (actionKind === 'later') return close()
      if (actionKind === 'relaunch' || actionKind === 'rebuild') {
        void (async () => {
          if (!(await confirmDiscardIfDirty())) return
          if (actionKind === 'relaunch') { void shell.relaunch(); return }
          setBusy(true, 'Rebuilding… this can take a minute.')
          const result = await shell.rebuild()
          if (!result.ok) setBusy(false, `Build failed: ${(result.error ?? '').split('\n').slice(-6).join(' ')}`)
        })()
        return
      }
    } else if (e.target === overlay) close()
  })
  overlay.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    close()
  })
  document.body.appendChild(overlay)
  overlay.querySelector<HTMLButtonElement>('[data-act="rebuild"]')?.focus()
}

export function initShell(d: ShellDeps): void {
  deps = d

  void (() => {
    const shell = shellBridge()
    if (!shell?.minimize || !shell.close) return
    const controls = document.getElementById('win-controls')
    if (!controls) return
    controls.hidden = false
    document.getElementById('btn-win-min')?.addEventListener('click', () => shell.minimize?.())
    document.getElementById('btn-win-close')?.addEventListener('click', () => {
      void (async () => { if (await confirmDiscardIfDirty()) shell.close?.() })()
    })
    const titlebarEl = document.querySelector<HTMLElement>('.titlebar')
    titlebarEl?.addEventListener('dblclick', (e) => {
      if ((e.target as HTMLElement).closest('button, input, a, .menu-pop')) return
      shell.toggleMaximize?.()
    })
  })()

  void (async () => {
    const shell = shellBridge()
    if (!shell) return
    try {
      const status = await shell.status()
      if (status?.outdated) showOutdatedPopup()
    } catch { }
  })()

  // Manual rebuild/reload: the dev server never hot-reloads or restarts on its
  // own and the Electron shell detects staleness only at boot, so this button is
  // the always-visible path to "pick up new source". Hidden everywhere without a
  // live dev server (the static Pages build has no source to re-fetch).
  void (() => {
    if (!import.meta.env.DEV) return
    document.getElementById('btn-reload')?.removeAttribute('hidden')
  })()
}
