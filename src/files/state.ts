import type { monaco } from '../monaco'
import type { SettingDef } from '../settings'
import type { Workspace } from '../tabs/types'

export interface FilesSettingsState {
  applySaveTransforms: (value: string) => string
  scheduleAutoSave: () => void
  applyBulk: (fn: () => void) => void
  isSettingModified: (settingDef: SettingDef) => boolean
  getSetting: (settingDef: SettingDef) => unknown
  setSetting: (settingDef: SettingDef, value: unknown) => void
}

export interface FilesDeps {
  elements: {
    welcome: HTMLElement
    tree: HTMLElement
  }
  workspace: Workspace
  editor: monaco.editor.IStandaloneCodeEditor
  models: Map<string, monaco.editor.ITextModel>
  settingsState: FilesSettingsState
  chat: () => { setActiveFile: () => void } | null
  cursorHistory: { reset: () => void }
  scmChangedFiles: () => Array<{ path: string }>
  refreshGit: () => Promise<void>
  refreshGitSoon: () => void
  refreshActiveDiffSoon: () => void
  resetForNewFolder: () => void
  renderScm: () => void
}

export let deps: FilesDeps | null = null

export function initFiles(d: FilesDeps): void {
  deps = d
}
