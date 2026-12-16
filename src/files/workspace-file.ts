import { hostAvailable } from '../host'
import { loadHostTree } from '../host/picker/tree'
import { JSON_SETTINGS, parseSettings, settingById } from '../settings'
import { openFile, renderTabs } from '../tabs'
import { saveSession } from '../tabs/session'
import { toast } from '../ui'
import {
  canOpenDirectory,
  parseWorkspaceFile,
  saveLastWorkspace,
  serializeWorkspaceFile,
} from '../workspace'
import { renderTree } from '../explorer'
import { deps } from './state'

export async function openWorkspaceFile(): Promise<void> {
  if (!canOpenDirectory()) {
    toast('Opening a workspace needs Chrome or Edge', 'err')
    return
  }
  let fileText: string
  let fallbackName = 'workspace.code-workspace'
  const picker = (window as any).showOpenFilePicker
  try {
    if (typeof picker === 'function') {
      const handles = await picker.call(window, {
        types: [{ description: 'Code Workspace', accept: { 'application/json': ['.code-workspace'] } }],
      })
      const handle = handles?.[0]
      if (!handle) return
      const file = await handle.getFile()
      fallbackName = handle.name || 'workspace.code-workspace'
      fileText = await file.text()
    } else {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = '.code-workspace,application/json'
      input.addEventListener('change', async () => {
        if (!input.files?.length) return
        const file = input.files[0]
        fallbackName = file.name || 'workspace.code-workspace'
        fileText = await file.text()
        await applyWorkspaceFile(fileText, fallbackName)
      })
      input.click()
      return
    }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return
    toast((err as Error).message, 'err')
    return
  }
  await applyWorkspaceFile(fileText, fallbackName)
}

export async function applyWorkspaceFile(fileText: string, fileName: string): Promise<void> {
  const d = deps!
  const { folders, settings, error } = parseWorkspaceFile(fileText)
  if (error) {
    toast(`Could not read ${fileName}: ${error}`, 'err')
    return
  }
  if (!folders.length) {
    toast(`${fileName} lists no folders`, 'err')
    return
  }
  d.workspace.clearWorkspace()
  let opened = 0
  let skipped = 0
  let added = 0
  for (const storedPath of folders) {
    const isAbsolute = storedPath.startsWith('/')
    try {
      if (import.meta.env.DEV && isAbsolute && (await hostAvailable())) {
        const { opened: openedCount, skipped: skippedCount } = await loadHostTree(d.workspace, storedPath, true)
        opened += openedCount
        skipped += skippedCount
        added++
        continue
      }
      if (!canOpenDirectory()) {
        skipped++
        continue
      }
      const handle = (await (window as any).showDirectoryPicker({ mode: 'readwrite', id: 'codechat' })) as FileSystemDirectoryHandle
      const { opened: openedCount, skipped: skippedCount } = await d.workspace.addDirectory(handle)
      opened += openedCount
      skipped += skippedCount
      added++
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        if (!added) {
          d.workspace.clearWorkspace()
          renderTree()
        }
        toast(`Opened ${added} of ${folders.length} folder${folders.length === 1 ? '' : 's'} in ${fileName}`, 'info')
        return
      }
      skipped++
    }
  }
  if (!added) {
    d.workspace.clearWorkspace()
    renderTree()
    toast(`No folders could be opened from ${fileName}`, 'err')
    return
  }
  if (settings) {
    const parsed = parseSettings(JSON.stringify(settings))
    if (parsed.error) {
      toast(`Settings in ${fileName} could not be read — ignored`, 'info')
    } else {
      d.settingsState.applyBulk(() => {
        for (const [settingId, value] of Object.entries(parsed.values)) {
          const settingDef = settingById(settingId)
          if (settingDef) d.settingsState.setSetting(settingDef, value)
        }
      })
      if (parsed.unknown.length) {
        toast(`${fileName}: ignored unknown settings — ${parsed.unknown.join(', ')}`, 'info')
      }
    }
  }
  const realHandles = d.workspace.roots.filter((workspaceRoot) => !!workspaceRoot.handle).map((workspaceRoot) => workspaceRoot.handle as FileSystemDirectoryHandle)
  await saveLastWorkspace(realHandles)
  renderTree()
  renderTabs()
  saveSession()
  toast(`Opened ${fileName} — ${added} folder${added === 1 ? '' : 's'}, ${opened} file${opened === 1 ? '' : 's'}`, 'ok')
  const first = d.workspace.paths()[0]
  if (first) openFile(first, true, false)
  void d.refreshGit()
}

export async function saveWorkspaceFile(): Promise<void> {
  const d = deps!
  if (!d.workspace.roots.length) {
    toast('Open a folder first', 'info')
    return
  }
  const folders = d.workspace.roots.map((workspaceRoot) => ({
    path: workspaceRoot.hostPath ?? workspaceRoot.name,
  }))
  const settings: Record<string, unknown> = {}
  for (const settingDef of JSON_SETTINGS) {
    if (settingDef.type === 'info') continue
    if (!d.settingsState.isSettingModified(settingDef)) continue
    const value = d.settingsState.getSetting(settingDef)
    if (value !== undefined && value !== null) settings[settingDef.id] = value
  }
  const text = serializeWorkspaceFile(folders, settings)

  const picker = (window as any).showSaveFilePicker
  try {
    if (typeof picker === 'function') {
      const handle = await picker.call(window, {
        suggestedName: 'workspace.code-workspace',
        types: [{ description: 'Code Workspace', accept: { 'application/json': ['.code-workspace'] } }],
        excludeAcceptAllOption: true,
      })
      const writable = await handle.createWritable()
      await writable.write(text)
      await writable.close()
      toast(`Saved workspace — ${folders.length} folder${folders.length === 1 ? '' : 's'}`, 'ok')
      return
    }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return
    toast((err as Error).message, 'err')
    return
  }
  try {
    const blob = new Blob([text], { type: 'application/json' })
    const blobUrl = URL.createObjectURL(blob)
    const anchorEl = document.createElement('a')
    anchorEl.href = blobUrl
    anchorEl.download = 'workspace.code-workspace'
    anchorEl.click()
    URL.revokeObjectURL(blobUrl)
    toast(`Saved workspace — ${folders.length} folder${folders.length === 1 ? '' : 's'}`, 'ok')
  } catch (err) {
    toast((err as Error).message, 'err')
  }
}
