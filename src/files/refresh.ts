import { renderTree } from '../explorer'
import { hostAvailable, hostFileHandle, hostTree } from '../host/bridge/host-fs'
import { renderRecentFolders } from '../host/picker/recents'
import { joinPath } from '../lib/paths'
import { activateTab, hidePreviews, isSpecialId, previewSource, renderTabs, tabState } from '../tabs'
import { toast } from '../ui'
import type { RefreshStats } from '../workspace'
import { deps } from './state'

async function readWorkspaceSource(): Promise<RefreshStats | null> {
  const d = deps!
  if (d.workspace.isRealDirectory) {
    if (import.meta.env.DEV && (await hostAvailable())) {
      const stats: RefreshStats = { opened: 0, added: 0, changed: 0, removed: 0, kept: 0, skipped: 0 }
      let didHost = false
      for (const root of d.workspace.roots) {
        if (!root.hostPath) continue
        didHost = true
        const tree = await hostTree(root.hostPath)
        const refreshStats = d.workspace.applyRefresh(
          tree.files.map((file) => ({
            path: `${root.name}/${file.path}`,
            content: file.content,
            binary: file.binary,
            handle: hostFileHandle(joinPath(tree.root, file.path)),
          })),
          tree.skipped,
          root.name,
        )
        stats.opened += refreshStats.opened
        stats.added += refreshStats.added
        stats.changed += refreshStats.changed
        stats.removed += refreshStats.removed
        stats.kept += refreshStats.kept
        stats.skipped += refreshStats.skipped
      }
      if (didHost) return stats
    }
    const stats = await d.workspace.refreshDirectory()
    if (!stats) toast('This workspace has no folder behind it to re-read', 'err')
    return stats
  }

  toast('Nothing to refresh — this workspace has no source behind it', 'info')
  return null
}

function showRefreshed(stats: RefreshStats): void {
  const d = deps!
  const surviving: string[] = []
  for (const path of tabState.openTabs) {
    const known = isSpecialId(path) ? d.workspace.get(previewSource(path)) : d.workspace.get(path)
    if (known) {
      surviving.push(path)
      continue
    }
    const model = d.models.get(path)
    if (model && !model.isDisposed()) model.dispose()
    d.models.delete(path)
  }
  tabState.openTabs = surviving

  const activeGone =
    tabState.activePath && !(isSpecialId(tabState.activePath) ? d.workspace.get(previewSource(tabState.activePath)) : d.workspace.get(tabState.activePath))
  if (activeGone) {
    tabState.activePath = null
    hidePreviews()
    d.editor.setModel(null)
    d.elements.welcome.classList.remove('is-hidden')
    if (import.meta.env.DEV) renderRecentFolders()
  }

  for (const path of tabState.openTabs) {
    if (isSpecialId(path)) continue
    const file = d.workspace.get(path)
    if (!file || file.binary || d.workspace.isDirty(path)) continue
    const model = d.models.get(path)
    if (model && !model.isDisposed() && model.getValue() !== file.content) model.setValue(file.content)
  }

  const target = tabState.activePath ?? tabState.openTabs[0] ?? null
  const targetOk = target && (isSpecialId(target) ? d.workspace.get(previewSource(target)) : d.workspace.get(target))
  if (target && targetOk) {
    const position = d.editor.getPosition()
    const scroll = d.editor.getScrollTop()
    activateTab(target, true, false)
    if (!isSpecialId(target)) {
      if (position) d.editor.setPosition(position)
      d.editor.setScrollTop(scroll)
    }
  }
  renderTree()
  renderTabs()
  d.renderScm()
  d.chat?.()?.setActiveFile()

  const bits: string[] = []
  if (stats.changed) bits.push(`${stats.changed} updated`)
  if (stats.added) bits.push(`${stats.added} added`)
  if (stats.removed) bits.push(`${stats.removed} removed`)
  if (stats.kept) bits.push(`${stats.kept} kept with unsaved edits`)
  toast(
    bits.length ? `Refreshed ${d.workspace.displayName} — ${bits.join(', ')}` : 'Already up to date',
    bits.length ? 'ok' : 'info',
  )
}

export async function refreshWorkspace(): Promise<void> {
  const button = document.getElementById('btn-refresh')
  if (button) button.classList.add('is-spinning')
  try {
    const stats = await readWorkspaceSource()
    if (stats) showRefreshed(stats)
  } catch (err) {
    toast(`Refresh failed: ${(err as Error).message}`, 'err')
  } finally {
    if (button) button.classList.remove('is-spinning')
  }
}
