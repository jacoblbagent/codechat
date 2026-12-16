import { renderTree } from '../explorer'
import { GIT_REFRESH_INTERVAL_MS } from '../source-control'
import { toast } from '../ui'
import { newFile, newFolder } from './create'
import { openFolder } from './open'
import { refreshWorkspace } from './refresh'
import { deps } from './state'

export function installFileListeners(): void {
  document.getElementById('btn-open-folder')?.addEventListener('click', () => {
    void (async () => {
      if (import.meta.env.DEV) {
        const { hostAvailable } = await import('../host/bridge/host-fs')
        if (await hostAvailable()) {
          const { openHostPicker } = await import('../host/picker/picker')
          await openHostPicker()
          return
        }
      }
      await openFolder()
    })()
  })
  document.getElementById('btn-new-file')?.addEventListener('click', newFile)
  document.getElementById('btn-new-folder')?.addEventListener('click', () => void newFolder())
  document.getElementById('btn-collapse')?.addEventListener('click', () => {
    deps!.workspace.collapseAll()
  })
  document.getElementById('btn-refresh')?.addEventListener('click', () => void refreshWorkspace())

  window.addEventListener('focus', () => deps!.refreshGitSoon())
  window.setInterval(() => {
    if (document.visibilityState === 'visible') deps!.refreshGitSoon()
  }, GIT_REFRESH_INTERVAL_MS)

  window.addEventListener('dragover', (e) => e.preventDefault())
  window.addEventListener('drop', async (e) => {
    e.preventDefault()
    if (!e.dataTransfer?.files?.length) return
    const addedCount = await deps!.workspace.addFiles(e.dataTransfer.files)
    renderTree()
    toast(`Added ${addedCount} file${addedCount === 1 ? '' : 's'} to the workspace`, 'ok')
  })
}
