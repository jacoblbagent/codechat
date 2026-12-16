import type { ChatPanel } from './chats'
import { escapeHtml } from './lib/markdown'
import { OLLAMA_BASE } from './ollama'
import {
  defineTheme,
  editorOptions,
  installCursorHistory,
  installPathClick,
  CURSOR_HISTORY_MAX,
  CURSOR_SETTLE_MS,
  installSemanticColours,
  languageFor,
  monaco,
} from './monaco'
import { createModelPicker, type ModelPickerDeps } from './ollama'
import { createSourceControl } from './source-control/scm'
import { GIT_REFRESH_INTERVAL_MS } from './source-control'
import { settingById, createSettingsState } from './settings'
import { createSettingsJsonView } from './settings'
import { createSettingsPage } from './settings'
import { createWorkspace } from './workspace'
import { diffStat } from './source-control'
import { gitNumstat } from './host/bridge/git-stats'
import { hostRootOf } from './host/bridge/host-fs'
import { installHostUi } from './host/picker/host-ui'
import { renderRecentFolders } from './host/picker/recents'
import { currentHostFolder, updateWindowTitle } from './host/picker/window'
import { createAgentTools, runAgentTool } from './agent'
import type { Session } from './tabs'
import {
  addFolder,
  applyDirectory,
  applyRelaunchState,
  initFiles,
  installFileListeners,
  newFile,
  newFolder,
  openFolder,
  openLinkedFile,
  openWorkspaceFile,
  refreshWorkspace,
  reopenLastFolder,
  restoreLastFolder,
  runAutoSave,
  saveActive,
  saveAll,
  savePath,
  saveWorkspaceFile,
} from './files'
import { initQuickOpen, isQuickOpenOpen, openQuickOpen, closeQuickOpen } from './quick-open'
import { fileMenuOpen, initCommands, setFileMenuOpen } from './app/commands'
import { attachSelectionToChat, installKeymap } from './app/keymap'
import { initShell, shellBridge } from './app/shell'
import { toast, initToasts } from './ui'
import { createArchitectureModal } from './ui/architecture-modal'

import {
  initContextMenu,
  openMenu,
  renameFromMenu,
  saveFromMenu,
  deleteFromMenu,
  copyToClipboard,
  absolutePathFor,
} from './ui/context-menu'
import { initExplorerTree, renderTree, installTreeListeners } from './explorer'
import {
  initTabs, installTabListeners, tabState, isSpecialId, previewSource,
  openFile, closeTab, renderTabs, clearTabSelectionIfAny, remapPathEverywhere,
} from './tabs'
import { initTabSession, loadSession, saveSession, scheduleSaveSession } from './tabs/session'
import {
  initLayout, installActivityBar, installResizers, applyUi, setView,
  isNarrow, setSidebarOpen, setChatOpen, closeDrawers,
  setChatCollapsed, setSidebarCollapsed, toggleChatPanel, toggleTheme,
} from './layout'
import { initSearch, installSearchListeners } from './search'

/* ══════════════════════════════════════════════════════════════
   Element handles
   ══════════════════════════════════════════════════════════════ */

const queryById = <T extends HTMLElement = HTMLElement>(elementId: string): T =>
  document.getElementById(elementId) as T

if (import.meta.env.DEV) installHostUi()

const elements = {
  body: document.querySelector('.workbench') as HTMLElement,
  tree: queryById('tree'),
  tabs: queryById('tabs'),
  tabSelectionCount: queryById('tab-selection-count'),
  editorHost: queryById('editor'),
  welcome: queryById('welcome'),
  mdPreview: queryById('md-preview'),
  htmlPreview: queryById<HTMLIFrameElement>('html-preview'),
  diffView: queryById('diff-view'),
  diffTitle: queryById('diff-title'),
  diffKind: queryById('diff-kind'),
  diffEditor: queryById('diff-editor'),
  diffOpenFile: queryById<HTMLButtonElement>('diff-open-file'),
  diffClose: queryById<HTMLButtonElement>('diff-close'),
  wsName: queryById('ws-name'),
  explorerTitle: queryById('explorer-title'),
  selectionCount: queryById('selection-count'),
  searchInput: queryById<HTMLInputElement>('search-input'),
  searchResults: queryById('search-results'),
  searchBox: queryById('search-box'),
  searchSummary: queryById('search-summary'),
  replaceInput: queryById<HTMLInputElement>('replace-input'),
  toasts: queryById('toasts'),
  chatResizer: queryById('chat-resizer'),
  sidebarResizer: queryById('sidebar-resizer'),
  scrim: queryById('scrim'),
  btnToggleRight: queryById('btn-toggle-right'),
  btnTheme: queryById('btn-theme'),
  sbPos: queryById('sb-pos'),
  sbIndent: queryById('sb-indent'),
  sbLang: queryById('sb-lang'),
  sbProblems: queryById('sb-problems'),
  sbAi: queryById('sb-ai'),
  sbBranchName: queryById('sb-branch-name'),
  scmList: queryById('scm-list'),
  scmBranchRows: queryById('scm-branch-rows'),
  scmEmpty: queryById('scm-empty'),
  scmMessage: queryById<HTMLTextAreaElement>('scm-message'),
  scmCommit: queryById<HTMLButtonElement>('btn-scm-commit'),
  scmLegal: queryById('scm-commit-legal'),
  scmEmptyTitle: queryById('scm-empty-title'),
  scmEmptyHint: queryById('scm-empty-hint'),
  thinkSelect: queryById<HTMLSelectElement>('think-select'),
  ctxSelect: queryById<HTMLSelectElement>('ctx-select'),
  btnSettings: queryById('btn-open-settings'),
}

/* ══════════════════════════════════════════════════════════════
   State
   ══════════════════════════════════════════════════════════════ */

const workspace = createWorkspace()
const settingsState = createSettingsState({
  getEditor: () => editor,
  elements: { thinkSelect: elements.thinkSelect, ctxSelect: elements.ctxSelect },
  getChat: () => chat,
  getSettingsJson: () => settingsJson,
  syncModelSurfaces: () => syncModelSurfaces(),
  applyUi: () => applyUi(),
  runAutoSave: () => { void runAutoSave() },
})
const uiState = settingsState.uiState

const models = new Map<string, monaco.editor.ITextModel>()

/* ══════════════════════════════════════════════════════════════
   Monaco editor
   ══════════════════════════════════════════════════════════════ */

defineTheme()

const initialOptions = {
  ...editorOptions(),
  ...settingsState.monacoCoreOptions(),
  model: null,
  value: '',
} as unknown as monaco.editor.IStandaloneEditorConstructionOptions

const editor = monaco.editor.create(elements.editorHost, initialOptions)
const {
  renderScm,
  refreshGit,
  refreshGitSoon,
  refreshActiveDiffSoon,
  scmChangedFiles,
  syncBranchLabel,
  openGitDiffTab,
  hideDiffView,
  resetForNewFolder,
} = createSourceControl({
  elements,
  workspace,
  models,
  editor,
  renderTree: () => renderTree(),
  savePath: (path) => savePath(path),
  closeSettings: () => closeSettings(),
  closeSettingsJson: () => settingsJson?.close(),
  syncChatActiveFile: () => chat?.setActiveFile(),
})

/* ── Boot: wire the extracted modules ────────────────────────
   init* only captures deps (hoisted function declarations + the shared
   handles), so this can run before the rest of the wiring. Install calls
   (activity bar, resizers, tab/search listeners) register real listeners and
   must run once, after every dep is in scope. */
initToasts(elements.toasts)
initContextMenu({
  tree: elements.tree,
  workspace,
  escapeHtml: (raw) => escapeHtml(raw),
  getChat: () => chat,
  renderTree: () => renderTree(),
  renderScm: () => renderScm(),
  savePath: (path) => savePath(path),
})
initExplorerTree({
  elements: {
    tree: elements.tree,
    wsName: elements.wsName,
    explorerTitle: elements.explorerTitle,
    selectionCount: elements.selectionCount,
  },
  workspace,
  tabState,
  openFile: (path) => openFile(path),
  escapeHtml: (raw) => escapeHtml(raw),
  updateWindowTitle: () => updateWindowTitle(workspace),
  syncBranchLabel: () => syncBranchLabel(),
})
initLayout({
  elements,
  uiState,
  saveUi: () => settingsState.saveUi(),
  editor,
  getChat: () => chat,
})
initTabSession({ workspace })
initTabs({
  elements,
  workspace,
  models,
  editor,
  openMenu,
  getChat: () => chat,
  renderTree: () => renderTree(),
  renderRecentFolders: () => renderRecentFolders(),
  scheduleSaveSession: () => scheduleSaveSession(),
  openGitDiffTab: (path, staged, keepFocus, origPath) => openGitDiffTab(path, staged, keepFocus, origPath),
  hideDiffView: () => hideDiffView(),
  closeSettings: () => closeSettings(),
  closeSettingsJson: () => settingsJson?.close(),
  renameFromMenu,
  copyToClipboard,
  absolutePathFor,
  saveFromMenu,
  deleteFromMenu,
  escapeHtml: (raw) => escapeHtml(raw),
})
initSearch({
  elements,
  workspace,
  editor,
  applyAgentEdit: (path, next) => applyAgentEdit(path, next),
  escapeHtml: (raw) => escapeHtml(raw),
})
initQuickOpen({
  workspace,
  openFile: (path, line) => {
    openFile(path)
    if (line) {
      setTimeout(() => {
        const maxLine = editor.getModel()?.getLineCount() ?? line
        const target = Math.max(1, Math.min(line, maxLine))
        editor.revealLineInCenter(target)
        editor.setSelection({
          startLineNumber: target, startColumn: 1,
          endLineNumber: target, endColumn: 1,
        })
        editor.focus()
      }, 40)
    }
  },
})
initFiles({
  elements,
  workspace,
  editor,
  models,
  settingsState,
  chat: () => chat,
  cursorHistory: { reset: () => cursorHistory.reset() },
  scmChangedFiles,
  refreshGit,
  refreshGitSoon,
  refreshActiveDiffSoon,
  resetForNewFolder,
  renderScm,
})
installFileListeners()
if (import.meta.env.DEV) {
  void import('./host/picker/picker').then((m) => m.initHostPicker({
    workspace,
    toast,
    applyDirectory: (opened, skipped, session) => applyDirectory(opened, skipped, session),
    loadSession: (root) => loadSession(root),
    renderTree: () => renderTree(),
    saveSession: () => saveSession(),
  }))
}
initCommands({
  workspace,
  scmChangedFiles,
  openFolder: () => void openFolder(),
  reopenLastFolder: () => void reopenLastFolder(),
  addFolder: () => void addFolder(),
  openWorkspaceFile: () => void openWorkspaceFile(),
  saveWorkspaceFile: () => void saveWorkspaceFile(),
  refreshWorkspace: () => void refreshWorkspace(),
  newFile,
  newFolder: () => void newFolder(),
  newWindow,
  saveActive: () => void saveActive(),
  saveAll: () => void saveAll(),
  openSettings,
})
installKeymap({
  elements,
  uiState,
  workspace,
  hostRootOf,
  toast,
  isNarrow,
  setSidebarOpen,
  setChatOpen,
  setChatCollapsed,
  setSidebarCollapsed,
  toggleChatPanel,
  toggleTheme,
  newFile,
  newFolder: () => void newFolder(),
  refreshWorkspace: () => void refreshWorkspace(),
  openFolder: () => void openFolder(),
  openQuickOpen,
  closeQuickOpen,
  isQuickOpenOpen,
  openSettings,
  closeSettings,
  saveActive: () => void saveActive(),
  clearTabSelectionIfAny,
  fileMenuOpen,
  setFileMenuOpen,
  getSettingsPage: () => settingsPage,
  getSettingsJson: () => settingsJson,
  getChat: () => chat,
  closeDrawers,
})
initShell({ workspace })

/* ── Boot: install listeners ───────────────────────────────── */
installActivityBar()
installResizers()
installTabListeners()
installSearchListeners()
installTreeListeners()

for (const chord of [
  monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyL,
  monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyL,
]) {
  editor.addCommand(chord, () => attachSelectionToChat())
}

monaco.languages.typescript.typescriptDefaults.setEagerModelSync(true)
installSemanticColours()
monaco.languages.typescript.typescriptDefaults.setCompilerOptions({
  jsx: monaco.languages.typescript.JsxEmit.ReactJSX,
  allowNonTsExtensions: true,
  target: monaco.languages.typescript.ScriptTarget.ES2020,
})
monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions({
  noSemanticValidation: true,
  noSyntaxValidation: false,
  noSuggestionDiagnostics: true,
})
monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({
  noSemanticValidation: true,
  noSyntaxValidation: false,
  noSuggestionDiagnostics: true,
})

editor.onDidChangeCursorPosition((e) => {
  elements.sbPos.textContent = `Ln ${e.position.lineNumber}, Col ${e.position.column}`
  cursorHistory.scheduleCursorHistory()
})

/* ── Cursor history ───────────────────────────────────────────
   Lives in monaco/monaco.ts; this is the wiring. */
installPathClick({
  editor,
  workspace,
  openFile: (path) => openFile(path),
  getActivePath: () => currentModelPath(),
})

const cursorHistory = installCursorHistory({
  editor,
  isFilePath: (path): path is string => !!path && !isSpecialId(path) && !!workspace.get(path),
  openFile: (path, keepFocus) => openFile(path, keepFocus),
  getActivePath: () => tabState.activePath,
  backBtn: document.getElementById('btn-back') as HTMLButtonElement | null,
  forwardBtn: document.getElementById('btn-forward') as HTMLButtonElement | null,
  historyMax: CURSOR_HISTORY_MAX,
  settleMs: CURSOR_SETTLE_MS,
})

editor.onDidChangeModelContent(() => {
  const path = currentModelPath()
  if (!path) return
  const model = editor.getModel()
  if (!model) return
  const file = workspace.get(path)
  if (!file || file.binary) return
  file.content = model.getValue()
  renderTabs()
  renderTree()
  renderScm()
  settingsState.scheduleAutoSave()
})

monaco.editor.onDidChangeMarkers((uris) => {
  let total = 0
  let errors = 0
  for (const modelUri of monaco.editor.getModels()) {
    if (modelUri.isDisposed()) continue
    const markers = monaco.editor.getModelMarkers({ resource: modelUri.uri })
    total += markers.length
    errors += markers.filter((marker) => marker.severity === monaco.MarkerSeverity.Error).length
  }
  void uris
  elements.sbProblems.textContent = total
    ? `${errors} error${errors === 1 ? '' : 's'}, ${total} problem${total === 1 ? '' : 's'}`
    : '0 problems'
  elements.sbProblems.title = total ? 'Syntax problems in open files (semantic analysis is off)' : 'No problems detected'
})

function currentModelPath(): string | null {
  return tabState.activePath && isSpecialId(tabState.activePath) ? previewSource(tabState.activePath) : tabState.activePath
}

function wsRef(rawPath: string): string | null {
  let trimmedPath = rawPath.trim().replace(/^["'`]+|["'`]+$/g, '').replace(/^\.\//, '')
  trimmedPath = trimmedPath.replace(/:\d+(:\d+)?$/, '')
  if (trimmedPath.startsWith('/')) {
    if (!import.meta.env.DEV) return null
    for (const root of workspace.roots) {
      if (!root.hostPath) continue
      if (trimmedPath === root.hostPath) return null
      if (trimmedPath.startsWith(`${root.hostPath}/`)) {
        return `${root.name}/${trimmedPath.slice(root.hostPath.length + 1)}`
      }
    }
    return null
  }
  const firstSegment = trimmedPath.split('/')[0]
  if (workspace.roots.some((workspaceRoot) => workspaceRoot.name === firstSegment)) return trimmedPath
  return workspace.roots[0] ? `${workspace.roots[0].name}/${trimmedPath}` : trimmedPath
}

/* ══════════════════════════════════════════════════════════════
   Chat panel wiring
   ══════════════════════════════════════════════════════════════ */

let chat: ChatPanel | null = null

function chatContext() {
  const path = currentModelPath()
  const previewing = !!tabState.activePath && isSpecialId(tabState.activePath)
  const file = path ? workspace.get(path) : undefined
  const model = previewing ? null : editor.getModel()
  const selection = model ? editor.getSelection() : null
  return {
    path,
    language: path ? languageFor(path) : 'plaintext',
    content: file?.content ?? model?.getValue() ?? '',
    selection: model && selection && !selection.isEmpty() ? model.getValueInRange(selection) : '',
    selectionLines:
      model && selection && !selection.isEmpty()
        ? { start: selection.startLineNumber, end: selection.endLineNumber }
        : null,
  }
}

/* ── Agent tools ─────────────────────────────────────────────
   Everything tool-related lives in ./tools; this binds it to the workspace,
   the open models and the editor so writes ride the same undo/save path as
   the user's own edits. */
let chatFileChanged: ((path: string, before: string, after: string) => void) | null = null
const { applyAgentEdit, agentHost } = createAgentTools({
  workspace,
  models,
  editor,
  scheduleAutoSave: () => settingsState.scheduleAutoSave(),
  savePath: (path) => savePath(path),
  onFileChanged: (path, before, after) => chatFileChanged?.(path, before, after),
  onPathMoved: (from, to) => {
    remapPathEverywhere(from, to)
    renderTree()
    renderTabs()
    renderScm()
    chat?.setActiveFile()
  },
  onPathsDeleted: (paths) => {
    const deleted = new Set(paths)
    for (const tabId of [...tabState.openTabs]) {
      const sourcePath = isSpecialId(tabId) ? previewSource(tabId) : tabId
      if (deleted.has(sourcePath)) closeTab(tabId)
    }
    for (const [path, model] of [...models]) {
      if (!deleted.has(path)) continue
      if (!model.isDisposed()) model.dispose()
      models.delete(path)
    }
    renderTree()
    renderTabs()
    renderScm()
    chat?.setActiveFile()
  },
})

function openSettings(): void {
  settingsJson?.close()
  closeDrawers()
  settingsPage.open()
  settingsPage.refresh()
  syncSettingsButton()
}

function openSettingsJson(): void {
  closeSettings()
  closeDrawers()
  settingsJson?.open()
}

function closeSettings(): void {
  settingsPage.close()
  syncSettingsButton()
}

function syncSettingsButton(): void {
  elements.btnSettings.classList.toggle('is-active', settingsPage.isOpen)
  elements.btnSettings.setAttribute('aria-pressed', String(settingsPage.isOpen))
  elements.btnSettings.title = settingsPage.isOpen
    ? 'Close settings (Esc)'
    : 'Settings (Ctrl+,)'
}

/* ── Model selection ─────────────────────────────────────────
   Two triggers, one picker: the chat header badge and the `codechat.model`
   row in Settings. Both commit through `setSetting`, so the header, the
   settings row and the outgoing request can never disagree about the model. */

let chatPicker: ReturnType<typeof createModelPicker> | null = null
let settingsModelPicker: ReturnType<typeof createModelPicker> | null = null
let settingsJson: ReturnType<typeof createSettingsJsonView> | null = null

function syncModelSurfaces(): void {
  settingsPage.refresh()
  chatPicker?.sync()
  settingsModelPicker?.sync()
}

function modelPickerDeps(): ModelPickerDeps {
  return {
    get: () => settingsState.settings.model,
    set: (settingId: string) => {
      const settingDef = settingById('codechat.model')
      if (settingDef) settingsState.setSetting(settingDef, settingId)
    },
    toasts: (message: string) => toast(message, 'ok'),
  }
}

void import('./chats').then(({ createChatPanel }) => {
  chatFileChanged = (path, before, after) => chat?.noteFileChanged(path, before, after)
  chat = createChatPanel({
    getContext: chatContext,
    getConfig: () => ({
      model: settingsState.settings.model,
      reasoning: settingsState.settings.reasoning,
      agent: true,
      numCtx: settingsState.coreNumber('codechat.numCtx', 0),
      maxContextChars: settingsState.coreNumber('codechat.maxContextChars', 24000),
    }),
    runAgentTool: (name: string, argsJson: string) => runAgentTool(agentHost, name, argsJson),
    fileExists: (refPath: string) => {
      const workspaceRef = wsRef(refPath)
      return workspaceRef !== null && workspace.get(workspaceRef) !== undefined
    },
    gitStats: (paths: string[]) => gitNumstat(workspace.roots, paths),
    fileStat: (refPath: string) => {
      const workspaceRef = wsRef(refPath)
      if (!workspaceRef) return null
      const file = workspace.get(workspaceRef)
      if (!file || file.binary) return null
      return diffStat(file.original, file.content)
    },
    openFile: (refPath: string, line?: number) => {
      const workspaceRef = wsRef(refPath)
      if (!workspaceRef) return
      openFile(workspaceRef)
      if (line) {
        setTimeout(() => {
          editor.revealLineInCenter(line)
          editor.setSelection({
            startLineNumber: line, startColumn: 1,
            endLineNumber: line, endColumn: 1,
          })
          editor.focus()
        }, 40)
      }
    },
    listPaths: () => workspace.paths(),
    toast,
    openSettings,
  })
  chat.setActiveFile()
})

const modelBtn = document.getElementById('btn-model')
if (modelBtn) {
  chatPicker = createModelPicker(modelBtn, modelPickerDeps())
}

function newWindow(): void {
  const shell = shellBridge()
  if (shell?.newWindow) {
    shell.newWindow()
    return
  }
  const fresh = new URL(window.location.href)
  fresh.searchParams.set('fresh', '1')
  window.open(fresh.toString(), '_blank')
}

/* ══════════════════════════════════════════════════════════════
   Settings view
   ══════════════════════════════════════════════════════════════ */

/* ══════════════════════════════════════════════════════════════
   Settings
   ══════════════════════════════════════════════════════════════ */

settingsJson = createSettingsJsonView({
  get: (settingDef) => settingsState.getSetting(settingDef),
  apply: settingsState.applySettingsFromJson,
})

document.getElementById('btn-open-settings-json')?.addEventListener('click', () => openSettingsJson())
document.getElementById('btn-sj-ui')?.addEventListener('click', () => openSettings())
document.getElementById('btn-sj-close')?.addEventListener('click', () => settingsJson?.close())

const settingsPage = createSettingsPage({
  get: settingsState.getSetting,
  isModified: settingsState.isSettingModified,
  set: settingsState.setSetting,
  reset: settingsState.resetSetting,
  liveSelect: (_def, host, label) => {
    const buttonEl = document.createElement('button')
    buttonEl.type = 'button'
    buttonEl.className = 'sp-model-btn'
    const text = document.createElement('span')
    const chev = document.createElement('span')
    chev.className = 'sp-model-btn-chev'
    chev.textContent = '⌄'
    chev.setAttribute('aria-hidden', 'true')
    buttonEl.append(text, chev)
    host.appendChild(buttonEl)
    label.removeAttribute('for')

    settingsModelPicker = createModelPicker(buttonEl, modelPickerDeps())
    return () => {
      text.textContent = settingsState.settings.model
      buttonEl.title = settingsState.settings.model
    }
  },
})

document.getElementById('btn-open-settings')?.addEventListener('click', () => {
  if (settingsPage.isOpen) closeSettings()
  else openSettings()
})

createArchitectureModal(document.getElementById('btn-open-architecture'))

elements.thinkSelect.addEventListener('change', () => {
  const settingDef = settingById('codechat.reasoning')
  if (!settingDef) return
  settingsState.setSetting(settingDef, elements.thinkSelect.value)
  settingsPage.refresh()
  toast(settingsState.settings.reasoning === 'off' ? 'Thinking off' : `Thinking: ${settingsState.settings.reasoning}`, 'ok')
})

elements.ctxSelect.addEventListener('change', () => {
  const settingDef = settingById('codechat.numCtx')
  if (!settingDef) return
  settingsState.setSetting(settingDef, elements.ctxSelect.value)
  settingsPage.refresh()
  const selectedOption = elements.ctxSelect.selectedOptions[0]
  toast(`Context window: ${selectedOption ? selectedOption.textContent : elements.ctxSelect.value}`, 'ok')
})

/* ══════════════════════════════════════════════════════════════
   Boot
   ══════════════════════════════════════════════════════════════ */

workspace.onChange(() => {
  renderTree()
  renderTabs()
  renderScm()
  refreshGitSoon()
})

applyUi()
syncSettingsButton()
elements.thinkSelect.value = settingsState.settings.reasoning
elements.ctxSelect.value = String(settingsState.coreNumber('codechat.numCtx', 0))
renderTree()
renderTabs()
setView('explorer')

if (import.meta.env.DEV) renderRecentFolders()

void fetch(`${OLLAMA_BASE}/api/tags`).then(
  (response) => {
    if (!response.ok) toast(`Ollama answered ${response.status} — chat may not work`, 'info', 6000)
  },
  () => toast(`Ollama not reachable at ${OLLAMA_BASE} — start it to use chat`, 'info', 6000),
)

void (async () => {
  const freshWindow = new URLSearchParams(location.search).get('fresh') === '1'
  if (freshWindow) {
    elements.welcome.classList.remove('is-hidden')
    renderRecentFolders()
    return
  }
  if (import.meta.env.DEV) {
    const shell = shellBridge()
    if (shell?.restoreState) {
      const state = await shell.restoreState().catch(() => null)
      if (state && await applyRelaunchState(state).catch(() => false)) return
    }
    if (await openLinkedFile()) return
    const { restoreHostFolder } = await import('./host/picker/picker')
    if (await restoreHostFolder()) return
  }
  await restoreLastFolder()
})()

window.addEventListener('resize', () => editor.layout())

  if (import.meta.env.DEV) {
    ; (window as any).codechatShellState = () => ({
      hostPath: currentHostFolder(workspace) || null,
      rootName: workspace.displayName,
      tabs: tabState.openTabs.filter((tabId) => !isSpecialId(tabId)),
      active: tabState.activePath && !isSpecialId(tabState.activePath) ? tabState.activePath : null,
    })
  }

  ; (window as any).codechat = {
    workspace,
    editor,
    get chat() { return chat },
    monaco,
    get settings() {
      return settingsState.settings
    },
    get theme() {
      return uiState.theme
    },
    toggleTheme,
  }
