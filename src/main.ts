import type { ChatPanel } from './chats'
import { copyText } from './clipboard'
import { renderMarkdown } from './markdown'
import { OLLAMA_BASE } from './ollama'
import {
  defineTheme,
  editorOptions,
  fileIcon,
  folderIcon,
  languageFor,
  languageLabel,
  monaco,
  setMonacoTheme,
  installCursorHistory,
} from './monaco/monaco'
import { diffStat } from './source-control'
import { clearLastWorkspace, loadLastWorkspace, saveLastWorkspace } from './workspace/fs-handles'
import { createModelPicker, type ModelPickerDeps } from './ollama'
import { fmtAgo, createRepo, type Commit, type CommitFile } from './source-control'
import { installSemanticColours } from './monaco/semantic'
import { settingById, type SettingDef, createSettingsState } from './settings'
import { JSON_SETTINGS, createSettingsJsonView, parseSettings } from './settings'
import { createSettingsPage } from './settings'
import { createWorkspace, canOpenDirectory, directoryPermission, requestDirectoryPermission } from './workspace/workspace'
import type { RefreshStats, WsFile, TreeNode } from './workspace/types'
import { serializeWorkspaceFile, parseWorkspaceFile } from './workspace/workspace-file'
import {
  forgetHostPath,
  hostAvailable,
  hostDirectoryHandle,
  hostFileHandle,
  hostInfo,
  hostList,
  hostOpenFile,
  hostPaths,
  gitCommit,
  gitDiscard,
  gitFileDiff,
  gitLog,
  gitStage,
  gitStatus,
  gitUnstage,
  hostReadFile,
  hostRootOf,
  hostTree,
  joinPath,
  lastHostPath,
  rememberHostPath,
} from './host/host-fs'
import type { GitFileEntry, HostEntry } from './host/types'
import { installHostUi } from './host/host-ui'
import { recentHostFolders, rememberRecentHostFolder } from './host/recent-folders'
import { createAgentTools, runAgentTool } from './agent'
import type {
  ToastAction,
  ScmChange,
  GitState,
  GitHistoryEntry,
  GitPhase,
  DiffArgs,
  Session,
  MenuEntry,
  QuickItem,
  RelaunchState,
  ShellBridge,
} from './types'
import {
  SESSION_KEY,
  OPEN_FILE_ICON,
  CURSOR_SETTLE_MS,
  GIT_REFRESH_DEBOUNCE_MS,
  DIFF_REFRESH_DEBOUNCE_MS,
  SESSION_SAVE_DEBOUNCE_MS,
  GIT_REFRESH_INTERVAL_MS,
  CURSOR_HISTORY_MAX,
  CLOSE_TAB_CHORD,
  SAVE_CHORD,
  THEME_TITLE,
  GIT_STATUS_TITLE,
} from './constants'

import { toast, initToasts, showPrompt, showConfirm, confirmAction, confirmDelete } from './ui'
import {
  initTabs, installTabListeners, tabState, isSpecialId, isPreviewId, isDiffId, previewSource, diffTabInfo,
  openFile, closeTab, activateTab, renderTabs, hidePreviews, remapPathEverywhere,
  hideMarkdownPreview, hideHtmlPreview,
} from './tabs'
import { PREVIEW_PREFIX, DIFF_PREFIX } from './tabs/constants'
import {
  initLayout, installActivityBar, installResizers, applyUi, setView, focusSearchField,
  isNarrow, relayout, syncScrim, syncChatButton, setSidebarOpen, setChatOpen, closeDrawers,
  setChatCollapsed, setSidebarCollapsed, isSidebarCollapsed, toggleChatPanel, toggleTheme,
  syncThemeButton,
} from './layout'
import { initSearch, installSearchListeners } from './search'

/* ── Auto save bookkeeping ────────────────────────────────────
   autoSaveWarned is the one thing auto save keeps in memory; the timer lives
   with the settings state (it is triggered by a settings change). */

let autoSaveWarned = false

async function runAutoSave(): Promise<void> {
  const path = tabState.activePath ? previewSource(tabState.activePath) : null
  if (!workspace.isRealDirectory || !path) return
  const file = workspace.get(path)
  const model = editor.getModel()
  if (!file?.handle || file.binary || !model) return
  if (!workspace.isDirty(path)) return
  try {
    await savePath(path)
    autoSaveWarned = false
    renderTabs()
    renderTree()
    renderScm()
  } catch (err) {
    if (!autoSaveWarned) {
      autoSaveWarned = true
      toast(`Auto save failed: ${(err as Error).message}`, 'err')
    }
  }
}

/* ══════════════════════════════════════════════════════════════
   Element handles
   ══════════════════════════════════════════════════════════════ */

const queryById = <T extends HTMLElement = HTMLElement>(elementId: string): T =>
  document.getElementById(elementId) as T

function hostEls() {
  return {
    open: queryById('host-open'),
    path: queryById<HTMLInputElement>('host-path'),
    list: queryById('host-list'),
    hint: queryById('host-hint'),
    up: queryById<HTMLButtonElement>('host-up'),
  }
}

if (import.meta.env.DEV) installHostUi()

const elements = {
  body: document.querySelector('.workbench') as HTMLElement,
  tree: queryById('tree'),
  tabs: queryById('tabs'),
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
  quickOpen: queryById('quick-open'),
  quickInput: queryById<HTMLInputElement>('quick-input'),
  quickList: queryById('quick-list'),
  quickHiddenToggle: queryById('quick-hidden-toggle'),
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
  scmEmpty: queryById('scm-empty'),
  scmMessage: queryById<HTMLTextAreaElement>('scm-message'),
  scmCommit: queryById<HTMLButtonElement>('btn-scm-commit'),
  scmCommitNote: queryById('scm-commit-note'),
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

const selectedPaths = new Set<string>()
let selectionAnchor: string | null = null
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

/* ── Boot: wire the extracted modules ────────────────────────
   init* only captures deps (hoisted function declarations + the shared
   handles), so this can run before the rest of the wiring. Install calls
   (activity bar, resizers, tab/search listeners) register real listeners and
   must run once, after every dep is in scope. */
initToasts(elements.toasts)
initLayout({
  elements,
  uiState,
  saveUi: () => settingsState.saveUi(),
  editor,
  getChat: () => chat,
})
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
  renameFromMenu: (path) => renameFromMenu(path),
  copyToClipboard: (text, message) => copyToClipboard(text, message),
  absolutePathFor: (path) => absolutePathFor(path),
  saveFromMenu: (path) => saveFromMenu(path),
  deleteFromMenu: (path) => deleteFromMenu(path),
  escapeHtml: (raw) => escapeHtml(raw),
})
initSearch({
  elements,
  workspace,
  editor,
  applyAgentEdit: (path, next) => applyAgentEdit(path, next),
  escapeHtml: (raw) => escapeHtml(raw),
})

/* ── Boot: install listeners ───────────────────────────────── */
installActivityBar()
installResizers()
installTabListeners()
installSearchListeners()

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

/* ══════════════════════════════════════════════════════════════
   Source Control — changes, staging, commits, history
   ══════════════════════════════════════════════════════════════

   A static browser IDE has no repository to talk to, so this does not pretend to
   be git — `src/source-control/index.ts` says exactly what a commit is here and what it is not.
   What the panel can honour is the workflow around it: which files have moved
   away from their last saved or committed content, which of those are staged for
   the next commit, the commit itself, and the history of what was committed. */

const repo = createRepo()
const expandedCommits = new Set<string>()

function scmChangedFiles(): WsFile[] {
  const outFiles: WsFile[] = []
  for (const file of workspace.files.values()) {
    if (!file.binary && workspace.isDirty(file.path)) outFiles.push(file)
  }
  return outFiles.sort((fileA, fileB) => fileA.path.localeCompare(fileB.path))
}

function scmChanges(): ScmChange[] {
  return scmChangedFiles().map((file) => ({ file, stat: diffStat(file.original, file.content) }))
}

function syncRepo(changed: WsFile[]): void {
  if (repo.root !== workspace.identity) repo.reset(workspace.identity)
  repo.pruneStaged(changed.map((scmChange) => scmChange.path))
}

function scmWriteBuffer(path: string, content: string, label: string): void {
  const model = models.get(path)
  if (model && !model.isDisposed()) {
    editor.pushUndoStop()
    editor.executeEdits(label, [{ range: model.getFullModelRange(), text: content }])
    editor.pushUndoStop()
  }
  const file = workspace.get(path)
  if (file) file.content = content
}

/* ── rows ─────────────────────────────────────────────────── */

function scmSection(title: string, count: number): HTMLElement {
  const head = document.createElement('div')
  head.className = 'scm-section'
  const label = document.createElement('span')
  label.className = 'scm-section-title'
  label.textContent = title
  const badge = document.createElement('span')
  badge.className = 'scm-section-count'
  badge.textContent = String(count)
  head.append(label, badge)
  return head
}

function scmSectionAction(parent: HTMLElement, label: string, title: string, actionKind: string): void {
  const buttonEl = document.createElement('button')
  buttonEl.type = 'button'
  buttonEl.className = 'mini-btn scm-section-action'
  buttonEl.dataset.scmBulk = actionKind
  buttonEl.title = title
  buttonEl.setAttribute('aria-label', title)
  buttonEl.textContent = label
  parent.appendChild(buttonEl)
}

function scmHistorySection(count: number): { head: HTMLElement; body: HTMLElement } {
  const head = document.createElement('button')
  head.type = 'button'
  head.className = 'scm-section scm-section-toggle'
  head.setAttribute('aria-expanded', String(!historyCollapsed))
  head.title = historyCollapsed ? 'Show commit history' : 'Hide commit history'

  const chev = document.createElement('span')
  chev.className = 'scm-section-chev' + (historyCollapsed ? '' : ' is-open')
  chev.setAttribute('aria-hidden', 'true')
  chev.innerHTML =
    '<svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3l5 5-5 5"/></svg>'

  const label = document.createElement('span')
  label.className = 'scm-section-title'
  label.textContent = 'History'
  const badge = document.createElement('span')
  badge.className = 'scm-section-count'
  badge.textContent = String(count)
  head.append(chev, label, badge)

  const body = document.createElement('div')
  body.className = 'scm-history-body'
  if (historyCollapsed) body.classList.add('is-hidden')

  head.addEventListener('click', () => {
    historyCollapsed = !historyCollapsed
    head.setAttribute('aria-expanded', String(!historyCollapsed))
    head.title = historyCollapsed ? 'Show commit history' : 'Hide commit history'
    chev.classList.toggle('is-open', !historyCollapsed)
    body.classList.toggle('is-hidden', historyCollapsed)
  })
  return { head, body }
}

function scmRow(change: ScmChange, staged: boolean): HTMLElement {
  const { file, stat } = change
  const rowEl = document.createElement('div')
  rowEl.className = 'scm-file'
  rowEl.dataset.path = file.path
  rowEl.title = file.path

  const mark = document.createElement('span')
  mark.className = 'scm-mark'
  mark.textContent = 'M'
  mark.title = 'Modified'

  const icon = document.createElement('span')
  icon.className = 'row-icon'
  icon.innerHTML = fileIcon(file.name)

  const name = document.createElement('span')
  name.className = 'scm-name'
  name.textContent = file.name

  const dirSpan = document.createElement('span')
  dirSpan.className = 'scm-dir'
  const slashIndex = file.path.lastIndexOf('/')
  dirSpan.textContent = slashIndex > 0 ? file.path.slice(0, slashIndex + 1) : ''

  const statEl = document.createElement('span')
  statEl.className = 'scm-stat'
  statEl.title = `${stat.added} line${stat.added === 1 ? '' : 's'} added, ${stat.removed} removed`
  if (stat.added) {
    const addedSpan = document.createElement('b')
    addedSpan.textContent = `+${stat.added}`
    statEl.appendChild(addedSpan)
  }
  if (stat.removed) {
    const removedSpan = document.createElement('i')
    removedSpan.textContent = `\u2212${stat.removed}`
    statEl.appendChild(removedSpan)
  }

  const actions = document.createElement('span')
  actions.className = 'scm-actions'
  const buttons: Array<[string, string, string]> = [
    ['open', OPEN_FILE_ICON, `Open ${file.name} in the editor`],
    staged
      ? ['unstage', '\u2212', `Unstage ${file.name}`]
      : ['stage', '+', `Stage ${file.name} for the next commit`],
    ['save', '\u2713', `Save ${file.name}`],
    ['discard', '\u21ba', `Discard changes in ${file.name}`],
  ]
  for (const [actionKind, glyph, title] of buttons) {
    const buttonEl = document.createElement('button')
    buttonEl.className = 'mini-btn'
    buttonEl.dataset.scm = actionKind
    buttonEl.title = title
    buttonEl.setAttribute('aria-label', title)
    if (glyph.startsWith('<svg')) buttonEl.innerHTML = glyph
    else buttonEl.textContent = glyph
    actions.appendChild(buttonEl)
  }

  rowEl.append(mark, icon, name, dirSpan, statEl, actions)
  return rowEl
}

function scmCommitRow(commit: Commit): HTMLElement {
  const open = expandedCommits.has(commit.id)
  const rowEl = document.createElement('div')
  rowEl.className = open ? 'scm-commit-entry is-open' : 'scm-commit-entry'
  rowEl.dataset.commit = commit.id

  const head = document.createElement('button')
  head.type = 'button'
  head.className = 'scm-commit-head'
  head.dataset.commitToggle = commit.id
  head.setAttribute('aria-expanded', String(open))

  const chevron = document.createElement('span')
  chevron.className = 'scm-commit-chev'
  chevron.setAttribute('aria-hidden', 'true')
  chevron.innerHTML =
    '<svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3l5 5-5 5"/></svg>'

  const idSpan = document.createElement('span')
  idSpan.className = 'scm-commit-id'
  idSpan.textContent = commit.id
  idSpan.title = `Revision ${commit.id}`

  const msgSpan = document.createElement('span')
  msgSpan.className = 'scm-commit-msg'
  msgSpan.textContent = commit.message
  msgSpan.title = commit.message

  const meta = document.createElement('span')
  meta.className = 'scm-commit-meta'
  meta.textContent = `${commit.files.length} file${commit.files.length === 1 ? '' : 's'} · ${fmtAgo(commit.at)}`

  head.append(chevron, idSpan, msgSpan, meta)
  rowEl.appendChild(head)

  if (open) {
    const files = document.createElement('div')
    files.className = 'scm-commit-files'
    for (const captured of commit.files) {
      const line = document.createElement('div')
      line.className = 'scm-commit-file'
      line.dataset.commitFile = captured.path

      const path = document.createElement('span')
      path.className = 'scm-commit-path'
      path.textContent = captured.path
      path.title = captured.path

      const restore = document.createElement('button')
      restore.type = 'button'
      restore.className = 'mini-btn'
      restore.dataset.restore = captured.path
      restore.dataset.commitId = commit.id
      restore.textContent = 'Restore'
      restore.title = `Put ${captured.path} back to what ${commit.id} recorded`
      restore.setAttribute('aria-label', restore.title)

      line.append(path, restore)
      files.appendChild(line)
    }
    rowEl.appendChild(files)
  }

  return rowEl
}

/* ══════════════════════════════════════════════════════════════
   Git — real git status for the open folder, via the host bridge.
   The panel shows the repository the workspace lives in: branch,
   staged and unstaged changes straight from `git status`, diffs
   from `git diff`, commits via `git commit`. The localStorage
   stand-in in source-control/index.ts is only used when there is no repository
   (or no bridge, e.g. a static build).
   ══════════════════════════════════════════════════════════════ */

let gitState: GitState | null = null
let gitHistory: GitHistoryEntry[] = []
let historyCollapsed = true
let gitPhase: GitPhase = 'unknown'
let gitRefreshing = false
let gitSerialized = ''
let gitRefreshTimer: number | null = null
let diffRefreshTimer: number | null = null

function gitDir(): string | null {
  if (!import.meta.env.DEV) return null
  const root = workspace.roots.find((workspaceRoot) => !!workspaceRoot.hostPath) ?? workspace.roots[0]
  if (root?.hostPath) return root.hostPath
  return hostRootOf(workspace.rootHandle) || null
}

function gitWsPrefix(): string | null {
  const repoDir = gitDir()
  if (!repoDir || !gitState) return null
  const root = gitState.root.replace(/\/+$/, '')
  if (repoDir === root) return ''
  if (repoDir.startsWith(root + '/')) return repoDir.slice(root.length + 1) + '/'
  return null
}
const repoToWs = (filePath: string): string | null => {
  const prefix = gitWsPrefix()
  if (prefix === null) return null
  const relativePath = prefix ? (filePath.startsWith(prefix) ? filePath.slice(prefix.length) : null) : filePath
  if (relativePath === null) return null
  const primaryRootName = workspace.roots[0]?.name
  if (!primaryRootName) return relativePath
  return `${primaryRootName}/${relativePath}`
}

async function refreshGit(): Promise<void> {
  const repoDir = gitDir()
  if (!repoDir) {
    gitPhase = 'local'
    gitState = null
    renderScm()
    return
  }
  if (gitRefreshing) return
  gitRefreshing = true
  try {
    const gitStatusState = await gitStatus(repoDir)
    if (gitStatusState.repo) {
      const next: GitState = {
        root: gitStatusState.root ?? '',
        branch: gitStatusState.branch ?? '',
        upstream: gitStatusState.upstream ?? '',
        ahead: gitStatusState.ahead ?? 0,
        behind: gitStatusState.behind ?? 0,
        staged: gitStatusState.staged ?? [],
        unstaged: gitStatusState.unstaged ?? [],
        untracked: gitStatusState.untracked ?? [],
      }
      const serialized = JSON.stringify(next)
      const changed = serialized !== gitSerialized || gitPhase !== 'ready'
      gitState = next
      gitSerialized = serialized
      gitPhase = 'ready'
      try {
        gitHistory = (await gitLog(repoDir, 30)).commits
      } catch {
        gitHistory = []
      }
      if (changed) renderScm()
      else syncScmBadge(gitCounts().total)
    } else {
      gitPhase = 'local'
      gitState = null
      renderScm()
    }
  } catch {
    gitPhase = 'local'
    gitState = null
    renderScm()
  } finally {
    gitRefreshing = false
    syncBranchLabel()
  }
}

function refreshGitSoon(): void {
  if (gitRefreshTimer !== null) window.clearTimeout(gitRefreshTimer)
  gitRefreshTimer = window.setTimeout(() => {
    gitRefreshTimer = null
    void refreshGit()
  }, GIT_REFRESH_DEBOUNCE_MS)
}

async function gitOp(operation: () => Promise<unknown>): Promise<boolean> {
  try {
    await operation()
    return true
  } catch (err) {
    const errorMessage = (err as Error).message ?? String(err)
    toast(`git: ${errorMessage.split('\n')[0]}`, 'err')
    return false
  } finally {
    await refreshGit()
    refreshActiveDiffSoon()
  }
}

function gitCounts(): { staged: number; unstaged: number; total: number } {
  if (!gitState) return { staged: 0, unstaged: 0, total: 0 }
  const conflicts = gitState.staged.filter((e) => e.status === 'U').length
  const staged = gitState.staged.length - conflicts
  const unstaged = gitState.unstaged.length + conflicts + gitState.untracked.length
  return { staged, unstaged, total: staged + unstaged }
}

function gitDisplayName(path: string): { base: string; dir: string } {
  const slashIndex = path.lastIndexOf('/')
  return slashIndex >= 0 ? { base: path.slice(slashIndex + 1), dir: path.slice(0, slashIndex + 1) } : { base: path, dir: '' }
}

function gitRow(entry: GitFileEntry, kind: 'staged' | 'worktree'): HTMLElement {
  const wsPath = repoToWs(entry.path)
  const display = wsPath ?? entry.path
  const isDir = display.endsWith('/')
  const { base, dir: dirPart } = gitDisplayName(isDir ? display.slice(0, -1) : display)
  const letter = kind === 'worktree' && entry.status === 'U' ? 'U' : entry.status

  const rowEl = document.createElement('div')
  rowEl.className = 'scm-file'
  rowEl.dataset.gitPath = entry.path
  if (entry.origPath) rowEl.dataset.gitOrig = entry.origPath
  rowEl.dataset.gitKind = kind
  rowEl.tabIndex = 0
  rowEl.title = entry.origPath ? `${entry.path} (renamed from ${entry.origPath})` : entry.path

  const mark = document.createElement('span')
  mark.className = `scm-mark is-${letter}`
  mark.textContent = letter
  mark.title = GIT_STATUS_TITLE[letter] ?? 'Changed'

  const icon = document.createElement('span')
  icon.className = 'row-icon'
  icon.innerHTML = isDir ? folderIcon(false) : fileIcon(base)

  const name = document.createElement('span')
  name.className = 'scm-name'
  name.textContent = base
  if (wsPath && workspace.isDirty(wsPath)) {
    const dirtyDotEl = document.createElement('span')
    dirtyDotEl.className = 'scm-dirty'
    dirtyDotEl.textContent = ' •'
    dirtyDotEl.title = 'Unsaved editor changes (not in the diff)'
    name.appendChild(dirtyDotEl)
  }

  const dirEl = document.createElement('span')
  dirEl.className = 'scm-dir'
  dirEl.textContent = dirPart

  const statEl = document.createElement('span')
  statEl.className = 'scm-stat'
  let added = entry.added
  const removed = entry.removed
  if (letter === 'U' && wsPath) {
    const wsFile = workspace.get(wsPath)
    if (wsFile && !wsFile.binary && wsFile.content.length < 512 * 1024) {
      added = wsFile.content === '' ? 0 : wsFile.content.split('\n').length - (wsFile.content.endsWith('\n') ? 1 : 0)
    }
  }
  if (added) {
    const addedSpan = document.createElement('b')
    addedSpan.textContent = `+${added}`
    statEl.appendChild(addedSpan)
  }
  if (removed) {
    const removedSpan = document.createElement('i')
    removedSpan.textContent = `\u2212${removed}`
    statEl.appendChild(removedSpan)
  }
  if (added || removed) statEl.title = `${added} added, ${removed} removed`

  const actions = document.createElement('span')
  actions.className = 'scm-actions'
  const openable = !isDir && wsPath !== null && !!workspace.get(wsPath)
  const buttons: Array<[string, string, string]> = [
    ...(openable ? [['open', OPEN_FILE_ICON, `Open ${base} in the editor`] as [string, string, string]] : []),
    ...(kind === 'staged'
      ? [['unstage', '\u2212', `Unstage ${base}`] as [string, string, string]]
      : [['stage', '+', `Stage ${base}`] as [string, string, string]]),
  ]
  if (kind === 'worktree' && letter !== 'U') {
    buttons.push(['discard', '\u21ba', `Discard changes in ${base}`])
  }
  for (const [actionKind, glyph, title] of buttons) {
    const buttonEl = document.createElement('button')
    buttonEl.className = 'mini-btn'
    buttonEl.dataset.gitAction = actionKind
    buttonEl.title = title
    buttonEl.setAttribute('aria-label', title)
    if (glyph.startsWith('<svg')) buttonEl.innerHTML = glyph
    else buttonEl.textContent = glyph
    actions.appendChild(buttonEl)
  }

  rowEl.append(mark, icon, name, dirEl, statEl, actions)
  return rowEl
}

function gitBranchRow(gitStatusState: GitState): HTMLElement {
  const rowEl = document.createElement('div')
  rowEl.className = 'scm-branch'
  rowEl.innerHTML =
    '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">' +
    '<circle cx="4.5" cy="3.5" r="1.8"/><circle cx="4.5" cy="12.5" r="1.8"/><circle cx="11.5" cy="8" r="1.8"/>' +
    '<path d="M4.5 5.3v5.4M6.3 8h3.4"/></svg>'
  const name = document.createElement('span')
  name.className = 'scm-branch-name'
  name.textContent = gitStatusState.branch || 'HEAD'
  name.title = gitStatusState.upstream ? `Upstream: ${gitStatusState.upstream}` : 'No upstream configured'
  rowEl.appendChild(name)
  if (gitStatusState.upstream) {
    const upstreamEl = document.createElement('span')
    upstreamEl.className = 'scm-upstream'
    upstreamEl.textContent = gitStatusState.upstream
    rowEl.appendChild(upstreamEl)
  }
  if (gitStatusState.ahead || gitStatusState.behind) {
    const aheadBehindEl = document.createElement('span')
    aheadBehindEl.className = 'scm-aheadbehind'
    aheadBehindEl.textContent = `${gitStatusState.ahead ? `↑${gitStatusState.ahead}` : ''}${gitStatusState.ahead && gitStatusState.behind ? ' ' : ''}${gitStatusState.behind ? `↓${gitStatusState.behind}` : ''}`
    aheadBehindEl.title = `${gitStatusState.ahead} ahead, ${gitStatusState.behind} behind ${gitStatusState.upstream || 'upstream'}`
    rowEl.appendChild(aheadBehindEl)
  }
  const refresh = document.createElement('button')
  refresh.type = 'button'
  refresh.className = 'mini-btn'
  refresh.title = 'Refresh git status'
  refresh.setAttribute('aria-label', 'Refresh git status')
  refresh.innerHTML =
    '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 2v3h-3"/></svg>'
  refresh.addEventListener('click', () => void refreshGit())
  rowEl.appendChild(refresh)
  return rowEl
}

function gitHistoryRow(commit: GitHistoryEntry): HTMLElement {
  const rowEl = document.createElement('div')
  rowEl.className = 'scm-commit-entry'
  const head = document.createElement('div')
  head.className = 'scm-commit-head scm-commit-static'
  head.title = new Date(commit.at).toLocaleString()
  const idSpan = document.createElement('span')
  idSpan.className = 'scm-commit-id'
  idSpan.textContent = commit.id
  const msgSpan = document.createElement('span')
  msgSpan.className = 'scm-commit-msg'
  msgSpan.textContent = commit.subject
  msgSpan.title = commit.subject
  const meta = document.createElement('span')
  meta.className = 'scm-commit-meta'
  meta.textContent = fmtAgo(commit.at)
  head.append(idSpan, msgSpan, meta)
  rowEl.appendChild(head)
  return rowEl
}

function syncCommitBoxGit(): void {
  const buttonEl = elements.scmCommit
  const note = elements.scmCommitNote
  if (!buttonEl || !gitState) return
  const counts = gitCounts()
  const hasMessage = (elements.scmMessage?.value ?? '').trim().length > 0
  buttonEl.disabled = counts.staged === 0 || !hasMessage
  buttonEl.title = counts.staged === 0
    ? 'Stage a change first'
    : hasMessage
      ? `Commit ${counts.staged} staged file${counts.staged === 1 ? '' : 's'} to ${gitState.branch || 'HEAD'}`
      : 'A commit needs a message'
  if (note) {
    note.textContent = counts.staged
      ? `${counts.staged} of ${counts.total} staged → ${gitState.branch}`
      : counts.total
        ? 'Nothing staged'
        : 'Working tree clean'
  }
}

function renderGitScm(): void {
  const list = elements.scmList
  const empty = elements.scmEmpty
  if (!list || !empty || !gitState) return
  const gitStatusState = gitState

  const conflicts = gitStatusState.staged.filter((e) => e.status === 'U')
  const staged = gitStatusState.staged.filter((e) => e.status !== 'U')
  const worktree = [...conflicts.map((e) => ({ ...e, status: '!' })), ...gitStatusState.unstaged, ...gitStatusState.untracked]
    .sort((fileA, fileB) => fileA.path.localeCompare(fileB.path))
  const counts = gitCounts()

  if (elements.scmLegal) {
    elements.scmLegal.innerHTML = 'Commits run <code>git commit</code> in this repository. Nothing is pushed.'
  }

  empty.classList.toggle('is-hidden', counts.total > 0)
  if (counts.total === 0) {
    if (elements.scmEmptyTitle) elements.scmEmptyTitle.textContent = `No changes on ${gitStatusState.branch || 'this branch'}`
    if (elements.scmEmptyHint) {
      elements.scmEmptyHint.textContent = gitStatusState.upstream
        ? `Working tree clean · ${gitStatusState.ahead} ahead, ${gitStatusState.behind} behind ${gitStatusState.upstream}`
        : 'Working tree clean'
    }
  }

  list.replaceChildren()
  list.appendChild(gitBranchRow(gitStatusState))

  if (staged.length) {
    const section = scmSection('Staged Changes', staged.length)
    scmSectionAction(section, 'Unstage all', 'Unstage every change', 'git-unstage-all')
    list.appendChild(section)
    for (const entry of staged) list.appendChild(gitRow(entry, 'staged'))
  }

  if (worktree.length) {
    const section = scmSection('Changes', worktree.length)
    scmSectionAction(section, 'Stage all', 'Stage every change', 'git-stage-all')
    list.appendChild(section)
    for (const entry of worktree) list.appendChild(gitRow(entry, 'worktree'))
  }

  if (gitHistory.length) {
    const { head, body } = scmHistorySection(gitHistory.length)
    list.appendChild(head)
    for (const commit of gitHistory) body.appendChild(gitHistoryRow(commit))
    list.appendChild(body)
  }

  syncScmBadge(counts.total)
  syncCommitBoxGit()
}

async function reloadFromDisk(repoRelPath: string): Promise<void> {
  const wsPath = repoToWs(repoRelPath)
  if (!wsPath || !gitState) return
  const file = workspace.get(wsPath)
  if (!file) return
  try {
    const text = await hostReadFile(`${gitState.root.replace(/\/+$/, '')}/${repoRelPath}`)
    file.content = text
    file.original = text
    const model = models.get(wsPath)
    if (model && !model.isDisposed()) model.setValue(text)
    renderTabs()
    renderTree()
  } catch {
  }
}

/* ── diff tab ─────────────────────────────────────────────── */

let diffEditor: monaco.editor.IStandaloneDiffEditor | null = null
let diffModels: { original: monaco.editor.ITextModel; modified: monaco.editor.ITextModel } | null = null

function setDiffKind(text: string): void {
  if (elements.diffKind) elements.diffKind.textContent = text
}

function disposeDiffModels(): void {
  if (!diffModels) return
  if (diffEditor) diffEditor.setModel(null)
  diffModels.original.dispose()
  diffModels.modified.dispose()
  diffModels = null
}

function hideDiffView(): void {
  elements.diffView?.classList.add('is-hidden')
  if (diffEditor) diffEditor.setModel(null)
  disposeDiffModels()
}

function showDiff(path: string, original: string, modified: string, binary: boolean, staged: boolean): void {
  if (!elements.diffEditor) return
  if (!diffEditor) {
    diffEditor = monaco.editor.createDiffEditor(elements.diffEditor, {
      readOnly: true,
      automaticLayout: true,
      renderSideBySide: true,
      scrollBeyondLastLine: false,
    })
  }
  disposeDiffModels()
  if (binary) {
    original = ''
    modified = ''
  }
  const lang = languageFor(path)
  const originalModel = monaco.editor.createModel(original, lang)
  const modifiedModel = monaco.editor.createModel(modified, lang)
  diffModels = { original: originalModel, modified: modifiedModel }
  diffEditor.setModel(diffModels)
  setDiffKind(
    binary
      ? 'Binary file — no textual diff'
      : staged
        ? 'Staged · HEAD → Index'
        : 'Changes · Index → Working tree',
  )
}

let activeDiffArgs: DiffArgs | null = null

async function openGitDiffTab(repoPath: string, staged: boolean, keepFocus = false, origPath?: string): Promise<void> {
  activeDiffArgs = { path: repoPath, staged, origPath }
  const repoDir = gitDir()
  if (!repoDir) {
    toast('Git diff is only available in a host-folder workspace', 'err')
    return
  }
  const diffTabId = `${DIFF_PREFIX}${staged ? 's' : 'u'}:${repoPath}`
  closeSettings()
  settingsJson?.close()
  closeDrawers()
  hideMarkdownPreview()
  hideHtmlPreview()
  const wsPath = repoToWs(repoPath)
  if (!tabState.openTabs.includes(diffTabId)) {
    const srcIdx = wsPath ? tabState.openTabs.indexOf(wsPath) : -1
    tabState.openTabs.splice(srcIdx >= 0 ? srcIdx + 1 : tabState.openTabs.length, 0, diffTabId)
  }
  tabState.activePath = diffTabId
  elements.welcome.classList.add('is-hidden')
  elements.diffView.classList.remove('is-hidden')
  elements.diffTitle.textContent = repoPath
  elements.diffTitle.title = repoPath
  elements.sbLang.textContent = 'Diff'
  elements.sbIndent.textContent = ''
  setDiffKind('Loading…')
  renderTabs()
  renderTree()
  chat?.setActiveFile()
  try {
    const diffResult = await gitFileDiff(repoDir, repoPath, staged, activeDiffArgs.origPath)
    let { original, modified } = diffResult
    if (!staged && wsPath) {
      const wsFile = workspace.get(wsPath)
      if (wsFile && !wsFile.binary && workspace.isDirty(wsPath)) modified = wsFile.content
    }
    showDiff(repoPath, original, modified, diffResult.binary, staged)
  } catch (err) {
    setDiffKind('Diff unavailable')
    toast(`Diff failed: ${(err as Error).message.split('\\n')[0]}`, 'err')
  }
  if (!keepFocus) diffEditor?.focus()
}

function refreshActiveDiffSoon(): void {
  if (diffRefreshTimer !== null) window.clearTimeout(diffRefreshTimer)
  diffRefreshTimer = window.setTimeout(() => {
    diffRefreshTimer = null
    if (tabState.activePath && isDiffId(tabState.activePath)) {
      const { path, staged, origPath } = activeDiffArgs ?? { ...diffTabInfo(tabState.activePath), origPath: undefined }
      void openGitDiffTab(path, staged, true, origPath)
    }
  }, DIFF_REFRESH_DEBOUNCE_MS)
}

function syncBranchLabel(): void {
  elements.sbBranchName.textContent = gitState?.branch
    ? gitState.branch
    : workspace.isRealDirectory
      ? workspace.displayName
      : 'browser'
}

/* ── render ───────────────────────────────────────────────── */

function renderLocalScm(): void {
  if (elements.scmLegal) {
    elements.scmLegal.innerHTML = 'Commits are recorded in this browser. No <code>.git</code> directory is written and nothing is pushed.'
  }
  if (elements.scmEmptyTitle) elements.scmEmptyTitle.textContent = 'No changes'
  if (elements.scmEmptyHint) elements.scmEmptyHint.textContent = 'A file you edit shows up here until you commit, save or discard it.'
  const changes = scmChanges()
  syncRepo(changes.map((scmChange) => scmChange.file))

  const list = elements.scmList
  const empty = elements.scmEmpty
  if (!list || !empty) return

  const staged = changes.filter((scmChange) => repo.isStaged(scmChange.file.path))
  const unstaged = changes.filter((scmChange) => !repo.isStaged(scmChange.file.path))

  empty.classList.toggle('is-hidden', changes.length > 0 || repo.commits.length > 0)
  list.replaceChildren()

  if (staged.length) {
    const section = scmSection('Staged Changes', staged.length)
    scmSectionAction(section, 'Unstage all', 'Unstage every change', 'unstage-all')
    list.appendChild(section)
    for (const change of staged) list.appendChild(scmRow(change, true))
  }

  if (unstaged.length) {
    const section = scmSection('Changes', unstaged.length)
    scmSectionAction(section, 'Stage all', 'Stage every change for the next commit', 'stage-all')
    list.appendChild(section)
    for (const change of unstaged) list.appendChild(scmRow(change, false))
  }

  if (repo.commits.length) {
    const { head, body } = scmHistorySection(repo.commits.length)
    list.appendChild(head)
    for (const commit of repo.commits) body.appendChild(scmCommitRow(commit))
    list.appendChild(body)
  }

  syncScmBadge(changes.length)
  syncCommitBox(staged.length, changes.length)
}

function renderScm(): void {
  if (gitPhase === 'ready' && gitState) {
    renderGitScm()
    return
  }
  if (gitPhase === 'unknown') {
    void refreshGit()
    const list = elements.scmList
    if (list) {
      if (!list.childElementCount) {
        const rowEl = document.createElement('div')
        rowEl.className = 'scm-empty'
        rowEl.textContent = 'Reading git status…'
        list.replaceChildren(rowEl)
      }
    }
    return
  }
  renderLocalScm()
}

function syncScmBadge(count: number): void {
  const buttonEl = document.getElementById('btn-view-scm')
  if (!buttonEl) return
  buttonEl.classList.toggle('has-badge', count > 0)
  buttonEl.dataset.badge = String(count)
  buttonEl.title = count
    ? `Source Control \u2014 ${count} change${count === 1 ? '' : 's'}`
    : 'Source Control'
}

function syncCommitBox(staged: number, changed: number): void {
  const buttonEl = elements.scmCommit
  const note = elements.scmCommitNote
  if (!buttonEl) return
  const hasMessage = (elements.scmMessage?.value ?? '').trim().length > 0
  buttonEl.disabled = staged === 0 || !hasMessage
  buttonEl.title = staged === 0
    ? 'Stage a change first'
    : hasMessage
      ? `Commit ${staged} staged file${staged === 1 ? '' : 's'}`
      : 'A commit needs a message'
  if (note) {
    note.textContent = staged
      ? `${staged} of ${changed} change${changed === 1 ? '' : 's'} staged`
      : changed
        ? 'Nothing staged yet'
        : 'Nothing to commit'
  }
}

/* ── actions ──────────────────────────────────────────────── */

async function saveScmFile(path: string): Promise<void> {
  try {
    const where = await savePath(path)
    renderTabs()
    renderTree()
    renderScm()
    toast(where === 'disk' ? `Saved ${path} to disk` : `Saved ${path} (in-memory workspace)`, 'ok')
  } catch (err) {
    toast(`Save failed: ${(err as Error).message}`, 'err')
  }
}

function discardScmFile(path: string): void {
  const file = workspace.get(path)
  if (!file) return
  scmWriteBuffer(path, file.original, 'scm-discard')
  renderTabs()
  renderTree()
  renderScm()
  toast(`Discarded changes in ${path}`, 'ok')
}

async function commitScm(): Promise<void> {
  if (gitPhase === 'ready' && gitState) {
    const message = elements.scmMessage?.value ?? ''
    if (gitState.staged.length === 0) {
      toast('Stage a change before committing', 'err')
      return
    }
    if (!message.trim()) {
      toast('A commit needs a message', 'err')
      elements.scmMessage?.focus()
      return
    }
    try {
      const result = await gitCommit(gitDir()!, message.trim())
      if (elements.scmMessage) elements.scmMessage.value = ''
      const firstLine = (result.output || '').split('\n')[0]
      const commitMatch = firstLine.match(/^\[[^\]]+\]\s*(.+)$/)
      toast(`Committed — ${commitMatch?.[1] ?? firstLine ?? 'done'}`, 'ok')
      await refreshGit()
      refreshActiveDiffSoon()
      renderTabs()
      renderTree()
    } catch (err) {
      toast(`git commit: ${(err as Error).message.split('\n')[0]}`, 'err')
    }
    return
  }

  const message = elements.scmMessage?.value ?? ''
  const staged = scmChangedFiles().filter((scmChange) => repo.isStaged(scmChange.path))

  if (!staged.length) {
    toast('Stage a change before committing', 'err')
    return
  }
  if (!message.trim()) {
    toast('A commit needs a message', 'err')
    elements.scmMessage?.focus()
    return
  }

  const applied: CommitFile[] = []
  const failed: string[] = []
  for (const file of staged) {
    try {
      await savePath(file.path)
      const saved = workspace.get(file.path)
      if (saved) applied.push({ path: file.path, content: saved.content })
    } catch {
      failed.push(file.path)
    }
  }

  const commit = repo.commit(message, applied)
  if (!commit) {
    toast('Nothing to commit', 'err')
    return
  }

  if (elements.scmMessage) elements.scmMessage.value = ''
  renderTabs()
  renderTree()
  renderScm()
  toast(`Committed ${commit.id} \u2014 ${applied.length} file${applied.length === 1 ? '' : 's'}`, 'ok')
  if (failed.length) toast(`Could not commit ${failed.join(', ')}`, 'err')
}

function restoreFromCommit(commitId: string, path: string): void {
  const commit = repo.find(commitId)
  const content = commit ? repo.contentIn(commit, path) : undefined
  if (content === undefined) return
  scmWriteBuffer(path, content, 'scm-restore')
  if (!tabState.openTabs.includes(path)) openFile(path)
  renderTabs()
  renderTree()
  renderScm()
  toast(`Restored ${path} from ${commitId}`, 'ok')
}

elements.scmList?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return
  const rowEl = (e.target as HTMLElement).closest<HTMLElement>('[data-git-path]')
  if (!rowEl) return
  e.preventDefault()
  void openGitDiffTab(rowEl.dataset.gitPath!, rowEl.dataset.gitKind === 'staged', false, rowEl.dataset.gitOrig)
})

elements.scmList?.addEventListener('click', (e) => {
  const target = e.target as HTMLElement

  // Git mode actions -------------------------------------------------
  const gitAction = target.closest<HTMLElement>('[data-git-action]')?.dataset.gitAction
  if (gitAction) {
    const rowEl = target.closest<HTMLElement>('[data-git-path]')
    const path = rowEl?.dataset.gitPath
    if (!path) return
    const repoDir = gitDir()
    if (!repoDir) return
    if (gitAction === 'open') {
      const wsPath = repoToWs(path)
      if (wsPath && workspace.get(wsPath)) openFile(wsPath)
      else toast('Not in the open folder', 'err')
      return
    }
    if (gitAction === 'stage') void gitOp(() => gitStage(repoDir, path))
    else if (gitAction === 'unstage') void gitOp(() => gitUnstage(repoDir, path))
    else if (gitAction === 'discard') {
      const label = path.split('/').pop() ?? path
      void confirmAction(
        `Discard changes in ${label}?`,
        'The working tree changes are restored from the index. This cannot be undone.',
        'Discard',
      ).then((userConfirmed) => {
        if (!userConfirmed) return
        void gitOp(() => gitDiscard(repoDir, path)).then((done) => {
          if (done) void reloadFromDisk(path)
        })
      })
    }
    return
  }
  const gitRow = target.closest<HTMLElement>('[data-git-path]')
  if (gitRow) {
    void openGitDiffTab(gitRow.dataset.gitPath!, gitRow.dataset.gitKind === 'staged', false, gitRow.dataset.gitOrig)
    return
  }

  const bulk = target.closest<HTMLElement>('[data-scm-bulk]')?.dataset.scmBulk
  if (bulk === 'git-stage-all') {
    const repoDir = gitDir()
    if (repoDir) void gitOp(() => gitStage(repoDir))
    return
  }
  if (bulk === 'git-unstage-all') {
    const repoDir = gitDir()
    if (repoDir) void gitOp(() => gitUnstage(repoDir))
    return
  }
  if (bulk) {
    const changed = scmChangedFiles().map((scmChange) => scmChange.path)
    if (bulk === 'stage-all') repo.stage(changed)
    else repo.unstage(changed)
    renderScm()
    return
  }

  const toggle = target.closest<HTMLElement>('[data-commit-toggle]')?.dataset.commitToggle
  if (toggle) {
    if (expandedCommits.has(toggle)) expandedCommits.delete(toggle)
    else expandedCommits.add(toggle)
    renderScm()
    return
  }

  const restore = target.closest<HTMLElement>('[data-restore]')
  if (restore?.dataset.restore && restore.dataset.commitId) {
    e.stopPropagation()
    restoreFromCommit(restore.dataset.commitId, restore.dataset.restore)
    return
  }

  const rowEl = target.closest<HTMLElement>('.scm-file')
  if (!rowEl) return
  const path = rowEl.dataset.path!
  const actionKind = target.closest<HTMLElement>('[data-scm]')?.dataset.scm
  if (actionKind === 'open') {
    openFile(path)
  } else if (actionKind === 'stage') {
    repo.stage([path])
    renderScm()
  } else if (actionKind === 'unstage') {
    repo.unstage([path])
    renderScm()
  } else if (actionKind === 'save') {
    void saveScmFile(path)
  } else if (actionKind === 'discard') {
    discardScmFile(path)
  } else {
    openFile(path)
  }
})

elements.scmMessage?.addEventListener('input', () => {
  if (gitPhase === 'ready') syncCommitBoxGit()
  else syncCommitBox(repoStagedCount(), scmChangedFiles().length)
})
elements.scmMessage?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault()
    void commitScm()
  }
})
elements.scmCommit?.addEventListener('click', () => void commitScm())

elements.diffClose?.addEventListener('click', () => {
  if (tabState.activePath && isDiffId(tabState.activePath)) closeTab(tabState.activePath)
})
elements.diffOpenFile?.addEventListener('click', () => {
  if (!tabState.activePath || !isDiffId(tabState.activePath)) return
  const wsPath = repoToWs(diffTabInfo(tabState.activePath).path)
  if (wsPath && workspace.get(wsPath)) openFile(wsPath)
  else toast('That file is outside the open folder', 'err')
})

function repoStagedCount(): number {
  return scmChangedFiles().filter((scmChange) => repo.isStaged(scmChange.path)).length
}

document.getElementById('btn-scm-save-all')?.addEventListener('click', () => {
  const files = scmChangedFiles()
  if (!files.length) {
    toast('Nothing to save', 'ok')
    return
  }
  void (async () => {
    const failed: string[] = []
    for (const file of files) {
      try {
        await savePath(file.path)
      } catch {
        failed.push(file.path)
      }
    }
    renderTabs()
    renderTree()
    renderScm()
    const savedCount = files.length - failed.length
    if (failed.length) toast(`Saved ${savedCount}, could not save ${failed.join(', ')}`, 'err')
    else toast(`Saved ${savedCount} file${savedCount === 1 ? '' : 's'}`, 'ok')
  })()
})

/* ══════════════════════════════════════════════════════════════
   Session: which files were open, and in which folder
   ══════════════════════════════════════════════════════════════ */

function saveSession(): void {
  if (!workspace.isRealDirectory) return
  const session: Session = {
    root: workspace.identity,
    tabs: tabState.openTabs.filter((tabId) => !isSpecialId(tabId)),
    active: tabState.activePath && !isSpecialId(tabState.activePath) ? tabState.activePath : null,
  }
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
  } catch {
  }
}

function loadSession(root: string): Session | null {
  try {
    const rawSession = localStorage.getItem(SESSION_KEY)
    if (!rawSession) return null
    const parsed = JSON.parse(rawSession) as Partial<Session>
    if (parsed.root !== root || !Array.isArray(parsed.tabs)) return null
    return {
      root,
      tabs: parsed.tabs.filter((tabId): tabId is string => typeof tabId === 'string'),
      active: typeof parsed.active === 'string' ? parsed.active : null,
    }
  } catch {
    return null
  }
}

let sessionTimer: number | null = null

function scheduleSaveSession(): void {
  if (sessionTimer !== null) clearTimeout(sessionTimer)
  sessionTimer = window.setTimeout(() => {
    sessionTimer = null
    saveSession()
  }, SESSION_SAVE_DEBOUNCE_MS)
}

/* ══════════════════════════════════════════════════════════════
   Tab context menu
   ══════════════════════════════════════════════════════════════ */

const popupMenu = document.createElement('div')
popupMenu.className = 'popup-menu is-hidden'
popupMenu.setAttribute('role', 'menu')
document.body.appendChild(popupMenu)

function absolutePathFor(path: string): string {
  const located = workspace.rootFor(path)
  if (import.meta.env.DEV && located?.root.hostPath) {
    return joinPath(located.root.hostPath, located.rel)
  }
  return path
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

function copyToClipboard(text: string, message: string): void {
  void copyText(text).then((copied) => toast(copied ? message : 'Clipboard unavailable', copied ? 'ok' : 'err'))
}

function renameFromMenu(path: string): void {
  const oldName = path.split('/').pop() ?? path
  void showPrompt('Rename', path, oldName, 'Rename').then((input) => {
    if (input == null) return
    void workspace.rename(path, input).then(
    (newPath) => {
      if (newPath !== path) remapPathEverywhere(path, newPath)
      renderTabs()
      renderTree()
      renderScm()
      chat?.setActiveFile()
      if (newPath !== path) toast(`Renamed to ${newPath.split('/').pop()}`, 'ok')
    },
    (err: Error) => toast(err.message, 'err'),
    )
  })
}

function renderMenu(entries: MenuEntry[], label: string): void {
  popupMenu.innerHTML = ''
  popupMenu.setAttribute('aria-label', label)
  for (const entry of entries) {
    if (entry.sep) {
      const separatorEl = document.createElement('div')
      separatorEl.className = 'menu-sep'
      separatorEl.setAttribute('role', 'separator')
      popupMenu.appendChild(separatorEl)
      continue
    }
    const item = document.createElement('button')
    item.type = 'button'
    item.className = 'menu-item'
    item.setAttribute('role', 'menuitem')
    item.disabled = !!entry.disabled
    if (entry.title) item.title = entry.title
    item.innerHTML = escapeHtml(entry.label) + (entry.shortcut ? `<kbd>${entry.shortcut}</kbd>` : '')
    item.addEventListener('click', () => {
      hideMenu()
      entry.run()
    })
    popupMenu.appendChild(item)
  }
}

function openMenu(entries: MenuEntry[], label: string, clickX: number, clickY: number): void {
  renderMenu(entries, label)
  popupMenu.classList.remove('is-hidden')
  const rect = popupMenu.getBoundingClientRect()
  const left = Math.max(6, Math.min(clickX, window.innerWidth - rect.width - 6))
  const menuTop = Math.max(6, Math.min(clickY, window.innerHeight - rect.height - 6))
  popupMenu.style.left = `${left}px`
  popupMenu.style.top = `${menuTop}px`
  popupMenu.querySelector<HTMLButtonElement>('.menu-item:not(:disabled)')?.focus()
}

function hideMenu(): void {
  popupMenu.classList.add('is-hidden')
  document.querySelectorAll('.row.is-ctx').forEach((rowEl) => rowEl.classList.remove('is-ctx'))
}

function menuOpen(): boolean {
  return !popupMenu.classList.contains('is-hidden')
}

function deleteFromMenu(path: string): void {
  const onDisk = !!workspace.rootFor(path)?.root.handle
  void confirmDelete(path, onDisk).then((confirmed) => {
    if (!confirmed) return
    void workspace.delete(path).then(
      (where) => {
        closeTab(path)
        closeTab(PREVIEW_PREFIX + path)
        renderTabs()
        renderTree()
        renderScm()
        toast(where === 'disk' ? `Deleted ${path}` : `Removed ${path} from the workspace`, 'ok')
      },
      (err: Error) => toast(err.message, 'err'),
    )
  })
}

document.addEventListener(
  'pointerdown',
  (e) => {
    if (menuOpen() && !popupMenu.contains(e.target as Node)) hideMenu()
  },
  true,
)

window.addEventListener('resize', hideMenu)
window.addEventListener('blur', hideMenu)

document.addEventListener('keydown', (e) => {
  if (!menuOpen()) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    hideMenu()
    return
  }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  e.preventDefault()
  e.stopPropagation()
  const items = [...popupMenu.querySelectorAll<HTMLButtonElement>('.menu-item:not(:disabled)')]
  if (!items.length) return
  const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement)
  const step = e.key === 'ArrowDown' ? 1 : -1
  items[(activeIndex + step + items.length) % items.length].focus()
})

/* ══════════════════════════════════════════════════════════════
   Explorer row context menu
   ══════════════════════════════════════════════════════════════ */

function saveFromMenu(path: string): void {
  void savePath(path).then(
    (where) => {
      renderTabs()
      renderTree()
      renderScm()
      toast(where === 'disk' ? `Saved ${path} to disk` : `Saved ${path} (in-memory workspace)`, 'ok')
    },
    (err: Error) => toast(`Save failed: ${err.message}`, 'err'),
  )
}

function treeMenuEntries(node: { path: string; kind: 'dir' | 'file' }): MenuEntry[] {
  const absolute = absolutePathFor(node.path)
  if (node.kind === 'dir') {
    const collapsed = workspace.isCollapsed(node.path)
    return [
      {
        label: collapsed ? 'Expand Folder' : 'Collapse Folder',
        run: () => workspace.toggleDir(node.path),
      },
      { label: 'Collapse All', run: () => workspace.collapseAll() },
      { sep: true },
      { label: 'Rename…', title: 'Rename this folder', run: () => renameFromMenu(node.path) },
      { label: 'Copy Path', title: absolute, run: () => copyToClipboard(absolute, `Copied ${absolute}`) },
      { label: 'Copy Relative Path', title: node.path, run: () => copyToClipboard(node.path, `Copied ${node.path}`) },
    ]
  }
  const isOpen = tabState.openTabs.includes(node.path)
  return [
    { label: 'Open', run: () => openFile(node.path) },
    { label: 'Close', shortcut: CLOSE_TAB_CHORD, disabled: !isOpen, run: () => closeTab(node.path) },
    { label: 'Save', shortcut: SAVE_CHORD, disabled: !workspace.isDirty(node.path), run: () => saveFromMenu(node.path) },
    { label: 'Rename…', title: 'Rename this file', run: () => renameFromMenu(node.path) },
    { sep: true },
    { label: 'Copy Path', title: absolute, run: () => copyToClipboard(absolute, `Copied ${absolute}`) },
    { label: 'Copy Relative Path', title: node.path, run: () => copyToClipboard(node.path, `Copied ${node.path}`) },
    { sep: true },
    {
      label: 'Reveal in Explorer',
      run: () => {
        workspace.reveal(node.path)
        renderTree()
      },
    },
    { sep: true },
    {
      label: 'Delete File…',
      title: workspace.rootFor(node.path)?.root.handle ? `Delete ${absolute}` : 'Open a folder to delete files',
      disabled: !workspace.rootFor(node.path)?.root.handle,
      run: () => deleteFromMenu(node.path),
    },
  ]
}

function openTreeMenu(path: string, kind: 'dir' | 'file', clickX: number, clickY: number): void {
  openMenu(treeMenuEntries({ path, kind }), kind === 'dir' ? 'Folder actions' : 'File actions', clickX, clickY)
}

/* ── Explorer multi-selection ─────────────────────────────────
   Ctrl/Cmd+click toggles a file in the set; Shift+click replaces it with the
   range from the anchor; plain click opens the file and selects just it.
   visibleFilePaths is the ordered list of currently-visible file rows,
   rebuilt every renderTree pass, and drives the range. */
let visibleFilePaths: string[] = []

function updateSelectionBadge(): void {
  const el = elements.selectionCount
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

/* ══════════════════════════════════════════════════════════════
   Explorer tree
   ══════════════════════════════════════════════════════════════ */

function renderTree(): void {
  elements.tree.innerHTML = ''
  visibleFilePaths = []
  for (const selectedPath of [...selectedPaths]) if (!workspace.get(selectedPath)) selectedPaths.delete(selectedPath)
  const rootTrees = workspace.treeRoots()

  const markRow = (rowEl: HTMLElement): void => {
    elements.tree.querySelectorAll('.row.is-ctx').forEach((workspaceRoot) => workspaceRoot.classList.remove('is-ctx'))
    rowEl.classList.add('is-ctx')
  }

  const menuKey = (e: KeyboardEvent, rowEl: HTMLElement, path: string, kind: 'dir' | 'file'): boolean => {
    if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return false
    e.preventDefault()
    markRow(rowEl)
    const rect = rowEl.getBoundingClientRect()
    openTreeMenu(path, kind, rect.left + 18, rect.bottom - 2)
    return true
  }

  const build = (list: TreeNode[], depth: number, container: HTMLElement): void => {
    for (const node of list) {
      const rowEl = document.createElement('div')
      rowEl.className = 'row'
      rowEl.style.paddingLeft = `${6 + depth * 12}px`
      rowEl.style.setProperty('--d', String(depth))
      if (depth > 0) rowEl.classList.add('guides')
      rowEl.setAttribute('role', 'treeitem')
      rowEl.tabIndex = 0
      rowEl.title = node.path

      if (node.kind === 'dir') {
        const collapsed = workspace.isCollapsed(node.path)
        rowEl.classList.toggle('is-open', !collapsed)
        rowEl.innerHTML =
          `<span class="twisty"><svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6 4l4 4-4 4"/></svg></span>` +
          `<span class="ico">${folderIcon(!collapsed)}</span>` +
          `<span class="name">${escapeHtml(node.name)}</span>`
        rowEl.addEventListener('click', () => workspace.toggleDir(node.path))
        rowEl.addEventListener('keydown', (e) => {
          if (menuKey(e, rowEl, node.path, 'dir')) return
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            workspace.toggleDir(node.path)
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
        const file = workspace.get(node.path)
        if (node.path === tabState.activePath) rowEl.classList.add('is-active')
        if (selectedPaths.has(node.path)) rowEl.classList.add('is-selected')
        visibleFilePaths.push(node.path)
        rowEl.innerHTML =
          `<span class="twisty"></span>` +
          `<span class="ico">${fileIcon(node.name)}</span>` +
          `<span class="name">${escapeHtml(node.name)}</span>` +
          (workspace.isDirty(node.path) ? '<span class="dirty"></span>' : '')
        if (file?.binary) rowEl.style.opacity = '0.55'
        rowEl.addEventListener('click', (e) => onFileRowClick(e, node.path))
        rowEl.addEventListener('keydown', (e) => {
          if (menuKey(e, rowEl, node.path, 'file')) return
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
    const collapsed = workspace.isRootCollapsed(rootName)
    const rootRow = document.createElement('div')
    rootRow.className = collapsed ? 'row' : 'row is-open'
    rootRow.style.paddingLeft = '6px'
    rootRow.setAttribute('role', 'treeitem')
    rootRow.tabIndex = 0
    rootRow.title = rootName
    rootRow.innerHTML =
      `<span class="twisty"><svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6 4l4 4-4 4"/></svg></span>` +
      `<span class="ico">${folderIcon(!collapsed)}</span>` +
      `<span class="name">${escapeHtml(rootName)}</span>`
    rootRow.addEventListener('click', () => workspace.toggleRoot(rootName))
    rootRow.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        workspace.toggleRoot(rootName)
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

  elements.wsName.textContent = workspace.displayName
  updateWindowTitle()
  if (elements.explorerTitle) {
    const single = workspace.roots.length === 1
    elements.explorerTitle.textContent = single ? `/${workspace.rootName}` : 'Explorer'
    elements.explorerTitle.classList.toggle('is-path', single)
    elements.explorerTitle.title = single ? `/${workspace.rootName}` : ''
  }
  syncBranchLabel()
  updateSelectionBadge()
}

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

/* ══════════════════════════════════════════════════════════════
   Quick open (Ctrl+P)
   ══════════════════════════════════════════════════════════════ */

let quickItems: QuickItem[] = []
let quickSel = 0
let quickFiltered: QuickItem[] = []
let quickShowHidden = false

function isHiddenPath(path: string): boolean {
  return path.split('/').some((seg) => seg.startsWith('.'))
}

function collectQuickItems(): QuickItem[] {
  return workspace.paths()
    .filter((path) => quickShowHidden || !isHiddenPath(path))
    .map((path) => {
      const parts = path.split('/')
      const label = parts.pop()!
      return { path, label, dir: parts.join('/') }
    })
}

function openQuickOpen(): void {
  quickItems = collectQuickItems()
  elements.quickOpen.classList.remove('is-hidden')
  elements.quickInput.value = ''
  filterQuick('')
  elements.quickInput.focus()
}

function closeQuickOpen(): void {
  elements.quickOpen.classList.add('is-hidden')
}

function fuzzyScore(query: string, target: string): number {
  if (!query) return 0
  const lowerQuery = query.toLowerCase()
  const lowerTarget = target.toLowerCase()
  let queryIndex = 0
  let score = 0
  let streak = 0
  for (let targetIndex = 0; targetIndex < lowerTarget.length && queryIndex < lowerQuery.length; targetIndex++) {
    if (lowerTarget[targetIndex] === lowerQuery[queryIndex]) {
      queryIndex++
      streak++
      score += streak * 2 + (targetIndex === 0 || lowerTarget[targetIndex - 1] === '/' ? 6 : 0)
    } else {
      streak = 0
    }
  }
  return queryIndex === lowerQuery.length ? score - lowerTarget.length * 0.05 : -1
}

function filterQuick(query: string): void {
  const scored = quickItems
    .map((item) => ({ item, score: fuzzyScore(query, item.path) }))
    .filter((scoredItem) => scoredItem.score >= 0)
    .sort((scoredA, scoredB) => scoredB.score - scoredA.score)
    .slice(0, 60)
  quickFiltered = scored.map((scoredItem) => scoredItem.item)
  quickSel = 0
  renderQuickList()
}

function renderQuickList(): void {
  elements.quickList.innerHTML = ''
  if (!quickFiltered.length) {
    elements.quickList.innerHTML = '<div class="palette-item muted">No matching files</div>'
    return
  }
  quickFiltered.forEach((item, index) => {
    const rowEl = document.createElement('div')
    rowEl.className = `palette-item${index === quickSel ? ' is-sel' : ''}`
    rowEl.setAttribute('role', 'option')
    rowEl.innerHTML = `${fileIcon(item.label)}<span>${escapeHtml(item.label)}</span><span class="p-dir">${escapeHtml(item.dir)}</span>`
    rowEl.addEventListener('click', () => {
      closeQuickOpen()
      openFile(item.path)
    })
    elements.quickList.appendChild(rowEl)
  })
}

elements.quickHiddenToggle.addEventListener('click', () => {
  quickShowHidden = !quickShowHidden
  elements.quickHiddenToggle.setAttribute('aria-pressed', String(quickShowHidden))
  quickItems = collectQuickItems()
  filterQuick(elements.quickInput.value)
  elements.quickInput.focus()
})

elements.quickInput.addEventListener('input', () => filterQuick(elements.quickInput.value))
elements.quickInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    quickSel = Math.min(quickSel + 1, quickFiltered.length - 1)
    renderQuickList()
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    quickSel = Math.max(quickSel - 1, 0)
    renderQuickList()
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const item = quickFiltered[quickSel]
    if (item) {
      closeQuickOpen()
      openFile(item.path)
    }
  }
})

let overlayDownOnOverlay = false
elements.quickOpen.addEventListener('mousedown', (e) => {
  overlayDownOnOverlay = e.target === elements.quickOpen
})
elements.quickOpen.addEventListener('mouseup', (e) => {
  if (e.target === elements.quickOpen && overlayDownOnOverlay) closeQuickOpen()
  overlayDownOnOverlay = false
})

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
const { applyAgentEdit, agentHost } = createAgentTools({
  workspace,
  models,
  editor,
  scheduleAutoSave: () => settingsState.scheduleAutoSave(),
  savePath: (path) => savePath(path),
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

/* ══════════════════════════════════════════════════════════════
   File loading
   ══════════════════════════════════════════════════════════════ */

function applyDirectory(opened: number, skipped: number, session: Session | null): void {
  gitState = null
  gitPhase = 'unknown'
  gitSerialized = ''
  gitHistory = []
  tabState.openTabs = []
  cursorHistory.reset()
  tabState.activePath = null
  editor.setModel(null)
  elements.welcome.classList.remove('is-hidden')
  if (import.meta.env.DEV) renderRecentFolders()
  chat?.setActiveFile()
  renderTabs()
  renderTree()
  toast(`Opened ${workspace.displayName} — ${opened} files${skipped ? `, ${skipped} skipped` : ''}`, 'ok')

  const remembered = (session?.tabs ?? []).filter((path) => {
    const file = workspace.get(path)
    return !!file && !file.binary
  })
  if (remembered.length) {
    for (const path of remembered) openFile(path, true, false)
    const active = session?.active && remembered.includes(session.active) ? session.active : remembered[0]
    openFile(active, true, false)
    return
  }
  const first = workspace.paths()[0]
  if (first) openFile(first, true, false)
  void refreshGit()
}

async function openFolder(): Promise<void> {
  if (!canOpenDirectory()) {
    pickFilesFallback(true)
    return
  }
  try {
    const { handle, opened, skipped } = await workspace.openDirectory()
    await saveLastWorkspace([handle])
    applyDirectory(opened, skipped, loadSession(workspace.identity))
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return
    toast((err as Error).message, 'err')
  }
}

async function addFolder(): Promise<void> {
  try {
    if (import.meta.env.DEV && (await hostAvailable())) {
      await openHostPickerFor(true)
      return
    }
    if (!canOpenDirectory()) {
      pickFilesFallback(true)
      return
    }
    const { handle, opened, skipped } = await workspace.addDirectory()
    const realHandles = workspace.roots.filter((workspaceRoot) => !!workspaceRoot.handle).map((workspaceRoot) => workspaceRoot.handle as FileSystemDirectoryHandle)
    await saveLastWorkspace(realHandles)
    renderTree()
    saveSession()
    toast(`Added ${handle.name} — ${opened} file${opened === 1 ? '' : 's'}`, 'ok')
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return
    toast((err as Error).message, 'err')
  }
}

async function openWorkspaceFile(): Promise<void> {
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

async function applyWorkspaceFile(fileText: string, fileName: string): Promise<void> {
  const { folders, settings, error } = parseWorkspaceFile(fileText)
  if (error) {
    toast(`Could not read ${fileName}: ${error}`, 'err')
    return
  }
  if (!folders.length) {
    toast(`${fileName} lists no folders`, 'err')
    return
  }
  workspace.clearWorkspace()
  let opened = 0
  let skipped = 0
  let added = 0
  for (const storedPath of folders) {
    const isAbsolute = storedPath.startsWith('/')
    try {
      if (import.meta.env.DEV && isAbsolute && (await hostAvailable())) {
        const { opened: openedCount, skipped: skippedCount } = await loadHostTree(storedPath, true)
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
      const { opened: openedCount, skipped: skippedCount } = await workspace.addDirectory(handle)
      opened += openedCount
      skipped += skippedCount
      added++
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        if (!added) {
          workspace.clearWorkspace()
          renderTree()
        }
        toast(`Opened ${added} of ${folders.length} folder${folders.length === 1 ? '' : 's'} in ${fileName}`, 'info')
        return
      }
      skipped++
    }
  }
  if (!added) {
    workspace.clearWorkspace()
    renderTree()
    toast(`No folders could be opened from ${fileName}`, 'err')
    return
  }
  if (settings) {
    const parsed = parseSettings(JSON.stringify(settings))
    if (parsed.error) {
      toast(`Settings in ${fileName} could not be read — ignored`, 'info')
    } else {
      settingsState.applyBulk(() => {
        for (const [settingId, value] of Object.entries(parsed.values)) {
          const settingDef = settingById(settingId)
          if (settingDef) settingsState.setSetting(settingDef, value)
        }
      })
      if (parsed.unknown.length) {
        toast(`${fileName}: ignored unknown settings — ${parsed.unknown.join(', ')}`, 'info')
      }
    }
  }
  const realHandles = workspace.roots.filter((workspaceRoot) => !!workspaceRoot.handle).map((workspaceRoot) => workspaceRoot.handle as FileSystemDirectoryHandle)
  await saveLastWorkspace(realHandles)
  renderTree()
  renderTabs()
  saveSession()
  toast(`Opened ${fileName} — ${added} folder${added === 1 ? '' : 's'}, ${opened} file${opened === 1 ? '' : 's'}`, 'ok')
  const first = workspace.paths()[0]
  if (first) openFile(first, true, false)
  void refreshGit()
}

async function saveWorkspaceFile(): Promise<void> {
  if (!workspace.roots.length) {
    toast('Open a folder first', 'info')
    return
  }
  const folders = workspace.roots.map((workspaceRoot) => ({
    path: workspaceRoot.hostPath ?? workspaceRoot.name,
  }))
  const settings: Record<string, unknown> = {}
  for (const settingDef of JSON_SETTINGS) {
    if (settingDef.type === 'info') continue
    if (!settingsState.isSettingModified(settingDef)) continue
    const value = settingsState.getSetting(settingDef)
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

async function reopenDirectory(handle: FileSystemDirectoryHandle): Promise<void> {
  try {
    if ((await directoryPermission(handle)) !== 'granted') {
      if ((await requestDirectoryPermission(handle)) !== 'granted') {
        toast(`${handle.name} — permission was not granted`, 'err')
        return
      }
    }
    const { opened, skipped } = await workspace.openDirectory(handle)
    await saveLastWorkspace([handle])
    applyDirectory(opened, skipped, loadSession(workspace.identity))
  } catch (err) {
    await clearLastWorkspace()
    toast(`Could not reopen ${handle.name}: ${(err as Error).message}`, 'err')
  }
}

async function reopenHandles(handles: FileSystemDirectoryHandle[]): Promise<boolean> {
  const granted: FileSystemDirectoryHandle[] = []
  const prompt: FileSystemDirectoryHandle[] = []
  for (const handle of handles) {
    const permission = await directoryPermission(handle)
    if (permission === 'granted') granted.push(handle)
    else if (permission === 'prompt') prompt.push(handle)
  }
  if (granted.length) {
    workspace.clearWorkspace()
    let opened = 0
    let skipped = 0
    for (const handle of granted) {
      try {
        const result = workspace.roots.length
          ? await workspace.addDirectory(handle)
          : await workspace.openDirectory(handle)
        opened += result.opened
        skipped += result.skipped
      } catch {
      }
    }
    await saveLastWorkspace(granted)
    applyDirectory(opened, skipped, loadSession(workspace.identity))
  }
  if (prompt.length) {
    toast(`${workspace.displayName} — permission needs a click`, 'info', 15000, {
      label: 'Reopen',
      onClick: () => void reopenHandles(prompt),
    })
    return true
  }
  if (!granted.length) {
    await clearLastWorkspace()
    return false
  }
  return true
}

async function restoreLastFolder(): Promise<void> {
  if (!canOpenDirectory()) return
  const handles = await loadLastWorkspace()
  if (!handles?.length) return
  await reopenHandles(handles)
}

async function reopenLastFolder(): Promise<void> {
  if (import.meta.env.DEV) {
    if (await restoreHostFolder()) return
  }
  const handles = await loadLastWorkspace()
  if (!handles?.length) {
    toast('No folder has been opened in this browser yet', 'info')
    return
  }
  await reopenHandles(handles)
}

function pickFilesFallback(directory: boolean): void {
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  if (directory) {
    input.setAttribute('webkitdirectory', '')
    input.setAttribute('directory', '')
  }
  input.addEventListener('change', async () => {
    if (!input.files?.length) return
    const addedCount = await workspace.addFiles(input.files)
    renderTree()
    toast(`Added ${addedCount} file${addedCount === 1 ? '' : 's'} to the workspace`, 'ok')
    const first = workspace.paths()[0]
    if (first) openFile(first, true, false)
  })
  input.click()
}

function currentHostFolder(): string {
  if (!import.meta.env.DEV) return ''
  const root = workspace.roots.find((workspaceRoot) => !!workspaceRoot.hostPath)
  return root?.hostPath ?? hostRootOf(workspace.rootHandle) ?? ''
}

function updateWindowTitle(): void {
  let display = workspace.displayName !== 'untitled' ? workspace.displayName : ''
  if (import.meta.env.DEV) {
    display = currentHostFolder() || display
  }
  document.title = display ? `CodeChat — ${display}` : 'CodeChat — Browser IDE'
}

function renderHostRecents(): void {
  if (!import.meta.env.DEV) return
  const wrap = document.getElementById('host-recent')
  const rowEl = document.getElementById('host-recent-row')
  if (!wrap || !rowEl) return
  const current = currentHostFolder().replace(/\/+$/, '')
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

function renderRecentFolders(): void {
  if (!import.meta.env.DEV) return
  const wrap = document.getElementById('welcome-recent')
  const rowEl = document.getElementById('welcome-recent-row')
  if (!wrap || !rowEl) return
  const list = recentHostFolders()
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
    buttonEl.title = path
    const name = path.split('/').filter(Boolean).pop() || path
    buttonEl.innerHTML = `${folderIcon(false)}<span class="recent-name">${escapeHtml(name)}</span>`
    buttonEl.addEventListener('click', () => void openHostFolder(path))
    rowEl.appendChild(buttonEl)
  }
}

/* ══════════════════════════════════════════════════════════════
   Open Folder on Host (dev-server bridge)
   ══════════════════════════════════════════════════════════════ */

let hostPath = ''
let hostParent: string | null = null
let hostEntries: HostEntry[] = []
let hostSelected = ''

function openHostModal(): boolean {
  return !hostEls().open.classList.contains('is-hidden')
}

async function openHostPicker(startAt?: string): Promise<void> {
  const info = await hostInfo()
  if (!info) {
    toast('Host folders need the dev server — a static build can only use the picker', 'err')
    return
  }
  hostEls().open.classList.remove('is-hidden')
  renderHostRecents()
  hostEls().hint.textContent = `shared root: ${info.root}`
  await browseHost(startAt || lastHostPath() || joinPath(info.root, 'Code'), info.root)
}

function closeHostPicker(): void {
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
    toast((err as Error).message, 'err')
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

let hostPickerAddMode = false

async function openHostPickerFor(addMode: boolean): Promise<void> {
  hostPickerAddMode = addMode
  await openHostPicker()
}

async function loadHostTree(path: string, addRoot = false): Promise<{ opened: number; skipped: number }> {
  const tree = await hostTree(path)
  const files = tree.files.map((file) => ({
    path: file.path,
    content: file.content,
    binary: file.binary,
    handle: hostFileHandle(joinPath(tree.root, file.path)),
  }))
  const result = addRoot
    ? workspace.addRealFiles(tree.name, tree.root, hostDirectoryHandle(tree.root), files, tree.skipped)
    : workspace.openRealFiles(tree.name, hostDirectoryHandle(tree.root), files, tree.skipped, tree.root)
  for (const skippedDir of tree.skippedDirs ?? []) {
    try {
      const skippedTree = await hostPaths(joinPath(tree.root, skippedDir))
      if (!skippedTree.files.length) continue
      workspace.addLazyFiles(
        `${result.rootName}/${skippedDir}/`,
        skippedTree.files.map((wsFile) => ({
          path: wsFile.path,
          binary: wsFile.binary,
          handle: hostFileHandle(joinPath(joinPath(tree.root, skippedDir), wsFile.path)),
        })),
      )
    } catch {
    }
  }
  rememberHostPath(tree.root)
  rememberRecentHostFolder(tree.root)
  return result
}

async function openHostFolder(path?: string, addMode = false): Promise<void> {
  const target = path ?? (hostSelected || hostPath)
  if (!target) return
  try {
    const { opened, skipped } = await loadHostTree(target, addMode)
    closeHostPicker()
    if (addMode) {
      renderTree()
      saveSession()
      toast(`Added ${target.split('/').pop() || target} — ${opened} file${opened === 1 ? '' : 's'}`, 'ok')
      return
    }
    applyDirectory(opened, skipped, loadSession(workspace.identity))
  } catch (err) {
    toast(`Could not open ${target}: ${(err as Error).message}`, 'err')
  }
}

/* ══════════════════════════════════════════════════════════════
   Deep link — `?open=<absolute path>`
   ══════════════════════════════════════════════════════════════ */

async function openLinkedFile(): Promise<boolean> {
  const wanted = new URLSearchParams(location.search).get('open')
  if (!wanted) return false
  if (!(await hostAvailable())) return false
  try {
    const target = await hostOpenFile(wanted)
    const { opened, skipped } = await loadHostTree(target.root)
    applyDirectory(opened, skipped, loadSession(workspace.identity))
    openFile(target.path, true)
    elements.tree.querySelector('.row.is-active')?.scrollIntoView({ block: 'nearest' })
  } catch (err) {
    toast(`Could not open ${wanted}: ${(err as Error).message}`, 'err')
    return false
  }
  history.replaceState(null, '', location.pathname + location.hash)
  return true
}

async function applyRelaunchState(state: RelaunchState): Promise<boolean> {
  if (!state?.hostPath) return false
  const { opened, skipped } = await loadHostTree(state.hostPath)
  applyDirectory(opened, skipped, {
    root: workspace.identity,
    tabs: (state.tabs ?? []).filter((tabId): tabId is string => typeof tabId === 'string'),
    active: typeof state.active === 'string' ? state.active : null,
  })
  return true
}

async function restoreHostFolder(): Promise<boolean> {
  const path = lastHostPath()
  if (!path) return false
  if (!(await hostAvailable())) return false
  try {
    const { opened, skipped } = await loadHostTree(path)
    applyDirectory(opened, skipped, loadSession(workspace.identity))
    return true
  } catch {
    forgetHostPath()
    return false
  }
}

/* ══════════════════════════════════════════════════════════════
   Refresh from disk
   ══════════════════════════════════════════════════════════════ */

async function readWorkspaceSource(): Promise<RefreshStats | null> {
  if (workspace.isRealDirectory) {
    if (import.meta.env.DEV && (await hostAvailable())) {
      const stats: RefreshStats = { opened: 0, added: 0, changed: 0, removed: 0, kept: 0, skipped: 0 }
      let didHost = false
      for (const root of workspace.roots) {
        if (!root.hostPath) continue
        didHost = true
        const tree = await hostTree(root.hostPath)
        const refreshStats = workspace.applyRefresh(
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
    const stats = await workspace.refreshDirectory()
    if (!stats) toast('This workspace has no folder behind it to re-read', 'err')
    return stats
  }

  toast('Nothing to refresh — this workspace has no source behind it', 'info')
  return null
}

function showRefreshed(stats: RefreshStats): void {
  const surviving: string[] = []
  for (const path of tabState.openTabs) {
    const known = isSpecialId(path) ? workspace.get(previewSource(path)) : workspace.get(path)
    if (known) {
      surviving.push(path)
      continue
    }
    const model = models.get(path)
    if (model && !model.isDisposed()) model.dispose()
    models.delete(path)
  }
  tabState.openTabs = surviving

  const activeGone =
    tabState.activePath && !(isSpecialId(tabState.activePath) ? workspace.get(previewSource(tabState.activePath)) : workspace.get(tabState.activePath))
  if (activeGone) {
    tabState.activePath = null
    hidePreviews()
    editor.setModel(null)
    elements.welcome.classList.remove('is-hidden')
    if (import.meta.env.DEV) renderRecentFolders()
  }

  for (const path of tabState.openTabs) {
    if (isSpecialId(path)) continue
    const file = workspace.get(path)
    if (!file || file.binary || workspace.isDirty(path)) continue
    const model = models.get(path)
    if (model && !model.isDisposed() && model.getValue() !== file.content) model.setValue(file.content)
  }

  const target = tabState.activePath ?? tabState.openTabs[0] ?? null
  const targetOk = target && (isSpecialId(target) ? workspace.get(previewSource(target)) : workspace.get(target))
  if (target && targetOk) {
    const position = editor.getPosition()
    const scroll = editor.getScrollTop()
    activateTab(target, true, false)
    if (!isSpecialId(target)) {
      if (position) editor.setPosition(position)
      editor.setScrollTop(scroll)
    }
  }
  renderTree()
  renderTabs()
  renderScm()
  chat?.setActiveFile()

  const bits: string[] = []
  if (stats.changed) bits.push(`${stats.changed} updated`)
  if (stats.added) bits.push(`${stats.added} added`)
  if (stats.removed) bits.push(`${stats.removed} removed`)
  if (stats.kept) bits.push(`${stats.kept} kept with unsaved edits`)
  toast(
    bits.length ? `Refreshed ${workspace.displayName} — ${bits.join(', ')}` : 'Already up to date',
    bits.length ? 'ok' : 'info',
  )
}

async function refreshWorkspace(): Promise<void> {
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

if (import.meta.env.DEV) {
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

document.getElementById('btn-open-folder')?.addEventListener('click', () => {
  void (async () => {
    if (import.meta.env.DEV) {
      if (await hostAvailable()) {
        await openHostPicker()
        return
      }
    }
    await openFolder()
  })()
})
function newWindow(): void {
  const shell = shellBridge()
  if (shell?.newWindow) {
    shell.newWindow()
    return
  }
  window.open(window.location.href, '_blank')
}

function newFile(): void {
  void showPrompt('New file', 'Path for the new file', 'untitled.ts', 'Create').then((name) => {
    if (!name) return
    const path = name.trim()
    try {
      workspace.create(path, '')
      renderTree()
      openFile(path)
    } catch (err) {
      toast((err as Error).message, 'err')
    }
  })
}

function newFolder(): void {
  void showPrompt('New folder', 'Path for the new folder', 'src/new-folder', 'Create').then((name) => {
    if (!name) return
    const path = name.trim()
    void workspace.createFolder(path).then(
      (where) => {
        renderTree()
        toast(`Created ${path}${where === 'disk' ? ' on disk' : ''}`, 'ok')
      },
      (err: Error) => toast(err.message, 'err'),
    )
  })
}

document.getElementById('btn-new-file')?.addEventListener('click', newFile)
document.getElementById('btn-new-folder')?.addEventListener('click', () => void newFolder())
document.getElementById('btn-collapse')?.addEventListener('click', () => {
  workspace.collapseAll()
})
document.getElementById('btn-refresh')?.addEventListener('click', () => void refreshWorkspace())

window.addEventListener('focus', () => refreshGitSoon())
window.setInterval(() => {
  if (document.visibilityState === 'visible') refreshGitSoon()
}, GIT_REFRESH_INTERVAL_MS)

window.addEventListener('dragover', (e) => e.preventDefault())
window.addEventListener('drop', async (e) => {
  e.preventDefault()
  if (!e.dataTransfer?.files?.length) return
  const addedCount = await workspace.addFiles(e.dataTransfer.files)
  renderTree()
  toast(`Added ${addedCount} file${addedCount === 1 ? '' : 's'}`, 'ok')
})

/* ══════════════════════════════════════════════════════════════
   Commands + keyboard
   ══════════════════════════════════════════════════════════════ */

async function savePath(path: string): Promise<'disk' | 'memory'> {
  const file = workspace.get(path)
  if (!file) throw new Error(`No such file: ${path}`)
  const model = models.get(path)
  if (!model) {
    const saved = workspace.save(path, settingsState.applySaveTransforms(file.content))
    void saved.then(() => { refreshGitSoon(); refreshActiveDiffSoon() })
    return saved
  }
  const before = model.getValue()
  const after = settingsState.applySaveTransforms(before)
  if (after !== before) {
    editor.pushUndoStop()
    editor.executeEdits('save-transforms', [{ range: model.getFullModelRange(), text: after }])
    editor.pushUndoStop()
  }
  const saved = workspace.save(path, model.getValue())
  void saved.then(() => { refreshGitSoon(); refreshActiveDiffSoon() })
  return saved
}

async function saveAll(): Promise<void> {
  const files = scmChangedFiles()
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
  renderScm()
  const saved = files.length - failed.length
  toast(
    failed.length ? `Saved ${saved}, ${failed.length} failed: ${failed.join(', ')}` : `Saved ${saved} file${saved === 1 ? '' : 's'}`,
    failed.length ? 'err' : 'ok',
  )
}

async function saveActive(): Promise<void> {
  if (!tabState.activePath) return
  const rawPath = tabState.activePath
  const path = previewSource(rawPath)
  if (!isPreviewId(rawPath) && !editor.getModel()) return
  try {
    const where = await savePath(path)
    renderTabs()
    renderTree()
    renderScm()
    toast(where === 'disk' ? `Saved ${path} to disk` : `Saved ${path} (in-memory workspace)`, 'ok')
  } catch (err) {
    toast(`Save failed: ${(err as Error).message}`, 'err')
  }
}

const commands: Record<string, () => void> = {
  'open-folder': () => void openFolder(),
  ...(import.meta.env.DEV ? { 'open-host-folder': () => void openHostPicker() } : {}),
  'reopen-folder': () => void reopenLastFolder(),
  'add-folder': () => void addFolder(),
  'open-workspace': () => void openWorkspaceFile(),
  'save-workspace': () => void saveWorkspaceFile(),
  refresh: () => void refreshWorkspace(),
  'new-file': newFile,
  'new-folder': () => void newFolder(),
  'new-window': () => newWindow(),
  save: () => void saveActive(),
  'save-all': () => void saveAll(),
  'quick-open': () => openQuickOpen(),
  'toggle-theme': () => toggleTheme(),
  settings: () => openSettings(),
}

for (const buttonEl of document.querySelectorAll<HTMLElement>('[data-command]')) {
  buttonEl.addEventListener('click', () => commands[buttonEl.dataset.command!]?.())
}

/* ── File menu ─────────────────────────────────────────────────
   The other menu-bar entries run a single command; File is the one that drops
   a menu, so it owns its open state — and refreshes the entries whose
   availability depends on what is open or unsaved. */
const fileMenuBtn = document.getElementById('btn-file-menu')
const fileMenu = document.getElementById('file-menu')

function fileMenuOpen(): boolean {
  return !!fileMenu && !fileMenu.classList.contains('is-hidden')
}

function setFileMenuOpen(open: boolean): void {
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
  const changed = scmChangedFiles().length > 0
  for (const command of ['save', 'save-all']) {
    const item = document.querySelector<HTMLButtonElement>(`.menu-item[data-command="${command}"]`)
    if (item) item.disabled = !changed
  }
  const saveWorkspace = document.querySelector<HTMLButtonElement>('.menu-item[data-command="save-workspace"]')
  if (saveWorkspace) saveWorkspace.disabled = !workspace.roots.length
}

fileMenuBtn?.addEventListener('click', (e) => {
  e.stopPropagation()
  setFileMenuOpen(!fileMenuOpen())
})
fileMenu?.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).closest('.menu-item')) setFileMenuOpen(false)
})
document.addEventListener('click', () => setFileMenuOpen(false))

function attachSelectionToChat(): void {
  if (chat?.attachChatSelection()) {
    if (isNarrow()) setChatOpen(true)
    else if (uiState.chatCollapsed) setChatCollapsed(false)
    return
  }
  if (!chat?.addSelectionToChat()) return
  if (isNarrow()) setChatOpen(true)
  else if (uiState.chatCollapsed) setChatCollapsed(false)
}

window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.code !== 'Backquote') return
  e.preventDefault()
  e.stopPropagation()
  if (!import.meta.env.DEV) {
    toast('Terminal is only available on the dev server', 'info')
    return
  }
  const terminalCwd = workspace.roots.find((workspaceRoot) => !!workspaceRoot.hostPath)?.hostPath ?? hostRootOf(workspace.rootHandle)
  void import('./host/terminal').then((terminalModule) => {
    terminalModule.wireTerminal()
    return terminalModule.toggleTerminal(terminalCwd)
  })
}, true)

window.addEventListener('keydown', (e) => {
  const modKey = e.ctrlKey || e.metaKey

  if (modKey && !e.altKey && e.key.toLowerCase() === 'l') {
    if (e.defaultPrevented) return
    e.preventDefault()
    attachSelectionToChat()
    return
  }

  if (modKey && e.altKey && e.key.toLowerCase() === 'c') {
    e.preventDefault()
    toggleChatPanel()
    return
  }
  if (modKey && e.altKey && e.key.toLowerCase() === 't') {
    e.preventDefault()
    toggleTheme()
    return
  }
  if (modKey && e.altKey && e.key.toLowerCase() === 'n') {
    e.preventDefault()
    newFile()
    return
  }
  if (modKey && e.altKey && e.key.toLowerCase() === 'f') {
    e.preventDefault()
    void newFolder()
    return
  }
  if (modKey && e.altKey && e.key.toLowerCase() === 'r') {
    e.preventDefault()
    void refreshWorkspace()
    return
  }
  if (modKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') {
    e.preventDefault()
    if (import.meta.env.DEV) void openHostPicker()
    else void openFolder()
    return
  }
  if (modKey && e.altKey && e.key.toLowerCase() === 'o') {
    e.preventDefault()
    void openFolder()
    return
  }
  if (import.meta.env.DEV) {
    if (modKey && e.altKey && e.key.toLowerCase() === 'h') {
      e.preventDefault()
      void openHostPicker()
      return
    }
  }
  if (modKey && !e.shiftKey && e.key.toLowerCase() === 'p') {
    e.preventDefault()
    openQuickOpen()
    return
  }
  if (modKey && !e.shiftKey && e.key === ',') {
    e.preventDefault()
    openSettings()
    return
  }
  if (modKey && e.key.toLowerCase() === 's') {
    e.preventDefault()
    void saveActive()
    return
  }
  if (modKey && e.key.toLowerCase() === 'b') {
    e.preventDefault()
    if (isNarrow()) setSidebarOpen(!elements.body.classList.contains('sidebar-open'))
    else setSidebarCollapsed(!uiState.sidebarCollapsed)
    return
  }
  if (e.key === 'Escape') {
    if (fileMenuOpen()) {
      setFileMenuOpen(false)
      return
    }
    if (import.meta.env.DEV) {
      if (openHostModal()) {
        closeHostPicker()
        return
      }
    }
    if (!elements.quickOpen.classList.contains('is-hidden')) {
      closeQuickOpen()
      return
    }
    if (settingsPage.isOpen) {
      closeSettings()
      return
    }
    if (settingsJson?.isOpen) {
      settingsJson.close()
      return
    }
    closeDrawers()
    return
  }
  if (modKey && e.shiftKey && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    chat?.newChat()
  }
})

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

function escapeHtml(rawText: string): string {
  return rawText.replace(/[&<>"']/g, (matchedChar) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[matchedChar]!)
}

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
  if (import.meta.env.DEV) {
    const shell = shellBridge()
    if (shell?.restoreState) {
      const state = await shell.restoreState().catch(() => null)
      if (state && await applyRelaunchState(state).catch(() => false)) return
    }
    if (await openLinkedFile()) return
    if (await restoreHostFolder()) return
  }
  await restoreLastFolder()
})()

window.addEventListener('resize', () => editor.layout())

  if (import.meta.env.DEV) {
    ; (window as any).codechatShellState = () => ({
      hostPath: currentHostFolder() || null,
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

// ── Desktop shell: outdated-build popup ─────────────────────────────
function shellBridge(): ShellBridge | null {
  return (window as any).codechatShell ?? null
}

function dirtyBuffers(): string[] {
  const outPaths: string[] = []
  for (const file of workspace.files.values()) {
    if (!file.binary && workspace.isDirty(file.path)) outPaths.push(file.path)
  }
  return outPaths
}

async function confirmDiscardIfDirty(): Promise<boolean> {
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
