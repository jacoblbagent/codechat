import { renderTree } from '../explorer'
import { isPreviewId, previewSource, renderTabs, tabState } from '../tabs'
import { toast } from '../ui'
import { deps } from './state'

let autoSaveWarned = false

export async function savePath(path: string): Promise<'disk' | 'memory'> {
  const d = deps!
  const file = d.workspace.get(path)
  if (!file) throw new Error(`No such file: ${path}`)
  const model = d.models.get(path)
  if (!model) {
    const saved = d.workspace.save(path, d.settingsState.applySaveTransforms(file.content))
    void saved.then(() => { d.refreshGitSoon(); d.refreshActiveDiffSoon() })
    return saved
  }
  const before = model.getValue()
  const after = d.settingsState.applySaveTransforms(before)
  if (after !== before) {
    d.editor.pushUndoStop()
    d.editor.executeEdits('save-transforms', [{ range: model.getFullModelRange(), text: after }])
    d.editor.pushUndoStop()
  }
  const saved = d.workspace.save(path, model.getValue())
  void saved.then(() => { d.refreshGitSoon(); d.refreshActiveDiffSoon() })
  return saved
}

export async function saveAll(): Promise<void> {
  const d = deps!
  const files = d.scmChangedFiles()
  if (!files.length) {
    toast('Nothing to save', 'ok')
    return
  }
  const failed: string[] = []
  for (const file of files) {
    try {
      await savePath(file.path)
    } catch {
      failed.push(file.path)
    }
  }
  renderTree()
  renderTabs()
  d.renderScm()
  const saved = files.length - failed.length
  toast(
    failed.length ? `Saved ${saved}, ${failed.length} failed: ${failed.join(', ')}` : `Saved ${saved} file${saved === 1 ? '' : 's'}`,
    failed.length ? 'err' : 'ok',
  )
}

export async function saveActive(): Promise<void> {
  const d = deps!
  if (!tabState.activePath) return
  const rawPath = tabState.activePath
  const path = previewSource(rawPath)
  if (!isPreviewId(rawPath) && !d.editor.getModel()) return
  try {
    const where = await savePath(path)
    renderTabs()
    renderTree()
    d.renderScm()
    toast(where === 'disk' ? `Saved ${path} to disk` : `Saved ${path} (in-memory workspace)`, 'ok')
  } catch (err) {
    toast(`Save failed: ${(err as Error).message}`, 'err')
  }
}

export async function runAutoSave(): Promise<void> {
  const d = deps!
  const path = tabState.activePath ? previewSource(tabState.activePath) : null
  if (!d.workspace.isRealDirectory || !path) return
  const file = d.workspace.get(path)
  const model = d.editor.getModel()
  if (!file?.handle || file.binary || !model) return
  if (!d.workspace.isDirty(path)) return
  try {
    await savePath(path)
    autoSaveWarned = false
    renderTabs()
    renderTree()
    d.renderScm()
  } catch (err) {
    if (!autoSaveWarned) {
      autoSaveWarned = true
      toast(`Auto save failed: ${(err as Error).message}`, 'err')
    }
  }
}
