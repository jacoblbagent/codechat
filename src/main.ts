import type { ChatPanel } from './chats'
import { copyText } from './clipboard'
import { renderMarkdown } from './markdown'
import { DEFAULT_MODEL, OLLAMA_BASE, type ReasoningEffort } from './ollama'
import {
  defineTheme,
  editorOptions,
  fileIcon,
  folderIcon,
  languageFor,
  languageLabel,
  monaco,
  setMonacoTheme,
  type ThemeName,
  uriFor,
} from './monaco/monaco'
import { diffStat, type DiffStat } from './source-control'
import { clearLastWorkspace, loadLastWorkspace, saveLastWorkspace } from './workspace/fs-handles'
import { createModelPicker, type ModelPickerDeps } from './ollama'
import { fmtAgo, createRepo, type Commit, type CommitFile } from './source-control'
import { installSemanticColours } from './monaco/semantic'
import { buildMonacoOptions, defaultCore, settingById, type SettingDef } from './settings'
import { JSON_SETTINGS, createSettingsJsonView, parseSettings } from './settings'
import { createSettingsPage } from './settings'
import { createWorkspace, canOpenDirectory, directoryPermission, requestDirectoryPermission, searchRegex, expandReplacement, adjustCase, type RefreshStats, type SearchHit, type SearchOptions, type WsFile, type TreeNode } from './workspace/workspace'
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
  type GitFileEntry,
  hostTree,
  joinPath,
  lastHostPath,
  rememberHostPath,
  type HostEntry,
} from './host/host-fs'
import { installHostUi } from './host/host-ui'
import { recentHostFolders, rememberRecentHostFolder } from './host/recent-folders'
import { createAgentTools, runAgentTool } from './agents'

/* ══════════════════════════════════════════════════════════════
   Settings + UI state (localStorage only — keys never leave this browser)
   ══════════════════════════════════════════════════════════════ */

interface Settings {
  model: string
  reasoning: ReasoningEffort
  /** VS Code core settings, keyed by their dotted id (e.g. 'editor.fontSize'). */
  core: Record<string, unknown>
}

interface UiState {
  chatCollapsed: boolean
  sidebarCollapsed: boolean
  chatWidth: number
  sidebarWidth: number
  theme: ThemeName
}

const SETTINGS_KEY = 'codechat.settings.v1'
const UI_KEY = 'codechat.ui.v1'

const REASONING_LEVELS: ReasoningEffort[] = ['off', 'low', 'medium', 'high']

const fallback: Settings = { model: DEFAULT_MODEL, reasoning: 'off', core: {} }

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return fallback
    const merged = { ...fallback, ...(JSON.parse(raw) as Partial<Settings>) }
    if (!REASONING_LEVELS.includes(merged.reasoning)) merged.reasoning = 'off'
    // Anything unknown is dropped, so a stale or hand-edited entry can never
    // reach the editor options; anything missing falls back to the catalogue.
    merged.core = { ...defaultCore(), ...(merged.core ?? {}) }
    return merged
  } catch {
    return fallback
  }
}

function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s))
  } catch {
    /* private mode — keep it in memory */
  }
}

/* ── Files: save-time rewrites and auto save ──────────────────
   Declared up here because the editor's content-change handler (registered
   when the editor is created) calls scheduleAutoSave on every keystroke. */

let autoSaveTimer: number | null = null
let autoSaveWarned = false

/** Rewrites applied to the buffer on save, in VS Code's order. */
function applySaveTransforms(text: string): string {
  let out = text
  if (coreBool('files.trimTrailingWhitespace')) out = out.replace(/[ \t]+$/gm, '')
  if (coreBool('files.trimFinalNewlines')) out = out.replace(/\n+$/, '')
  if (coreBool('files.insertFinalNewline') && !out.endsWith('\n')) out += '\n'
  return out
}

function scheduleAutoSave(): void {
  if (autoSaveTimer !== null) {
    clearTimeout(autoSaveTimer)
    autoSaveTimer = null
  }
  if (coreValue('files.autoSave') !== 'afterDelay') return
  autoSaveTimer = window.setTimeout(() => {
    autoSaveTimer = null
    void runAutoSave()
  }, coreNumber('files.autoSaveDelay', 1000))
}

/**
 * Auto save only means anything against a real directory on disk — the built-in
 * demo workspace has no files to write, so this is a no-op there.
 */
async function runAutoSave(): Promise<void> {
  const path = activePath ? previewSource(activePath) : null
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
    // Never spam: one toast until a save succeeds again. Ctrl+S still reports.
    if (!autoSaveWarned) {
      autoSaveWarned = true
      toast(`Auto save failed: ${(err as Error).message}`, 'err')
    }
  }
}

/**
 * The theme the pre-paint script in index.html already resolved. Reading it
 * back avoids a second, possibly different, decision on first load.
 *
 * One Dark Pro (dark) is the default; light is only used once chosen.
 */
function initialTheme(): ThemeName {
  const preset = document.documentElement.dataset.theme
  return preset === 'light' ? 'light' : 'dark'
}

function loadUi(): UiState {
  const fallback: UiState = {
    chatCollapsed: false,
    sidebarCollapsed: false,
    chatWidth: 400,
    sidebarWidth: 240,
    theme: initialTheme(),
  }
  try {
    const raw = localStorage.getItem(UI_KEY)
    if (!raw) return fallback
    return { ...fallback, ...(JSON.parse(raw) as Partial<UiState>) }
  } catch {
    return fallback
  }
}

function saveUi(u: UiState): void {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify(u))
  } catch {
    /* ignore */
  }
  // Every write — a settings row, the theme toggle, a width drag — lands here,
  // so this is the one place settings.json has to be told about. A bulk apply
  // from settings.json itself is not an outside change.
  if (!applyingSettingsJson) settingsJson?.externalChange()
}

/* ══════════════════════════════════════════════════════════════
   Element handles
   ══════════════════════════════════════════════════════════════ */

const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T

/**
 * The picker's elements, looked up on demand. They only exist when host/host-ui.ts
 * injected the markup, and a function (rather than a constant) is what lets a
 * build drop these ids along with the rest of the bridge.
 */
function hostEls() {
  return {
    open: $('host-open'),
    path: $<HTMLInputElement>('host-path'),
    list: $('host-list'),
    hint: $('host-hint'),
    up: $<HTMLButtonElement>('host-up'),
  }
}

/* The host-folder picker belongs to the dev server, not to the app: its markup
   is injected here so index.html carries none of it, and the whole feature folds
   out of a static build (see host/host-ui.ts / host/host-fs.ts). */
if (import.meta.env.DEV) installHostUi()

const els = {
  body: document.querySelector('.workbench') as HTMLElement,
  tree: $('tree'),
  tabs: $('tabs'),
  editorHost: $('editor'),
  welcome: $('welcome'),
  mdPreview: $('md-preview'),
  htmlPreview: $<HTMLIFrameElement>('html-preview'),
  diffView: $('diff-view'),
  diffTitle: $('diff-title'),
  diffKind: $('diff-kind'),
  diffEditor: $('diff-editor'),
  diffOpenFile: $<HTMLButtonElement>('diff-open-file'),
  diffClose: $<HTMLButtonElement>('diff-close'),
  wsName: $('ws-name'),
  explorerTitle: $('explorer-title'),
  searchInput: $<HTMLInputElement>('search-input'),
  searchResults: $('search-results'),
  searchBox: $('search-box'),
  searchSummary: $('search-summary'),
  replaceInput: $<HTMLInputElement>('replace-input'),
  quickOpen: $('quick-open'),
  quickInput: $<HTMLInputElement>('quick-input'),
  quickList: $('quick-list'),
  quickHiddenToggle: $('quick-hidden-toggle'),
  toasts: $('toasts'),
  chatResizer: $('chat-resizer'),
  sidebarResizer: $('sidebar-resizer'),
  scrim: $('scrim'),
  btnToggleRight: $('btn-toggle-right'),
  btnTheme: $('btn-theme'),
  sbPos: $('sb-pos'),
  sbIndent: $('sb-indent'),
  sbLang: $('sb-lang'),
  sbProblems: $('sb-problems'),
  sbAi: $('sb-ai'),
  sbBranchName: $('sb-branch-name'),
  scmList: $('scm-list'),
  scmEmpty: $('scm-empty'),
  scmMessage: $<HTMLTextAreaElement>('scm-message'),
  scmCommit: $<HTMLButtonElement>('btn-scm-commit'),
  scmCommitNote: $('scm-commit-note'),
  scmLegal: $('scm-commit-legal'),
  scmEmptyTitle: $('scm-empty-title'),
  scmEmptyHint: $('scm-empty-hint'),
  thinkSelect: $<HTMLSelectElement>('think-select'),
  ctxSelect: $<HTMLSelectElement>('ctx-select'),
  btnSettings: $('btn-open-settings'),
}

/* ══════════════════════════════════════════════════════════════
   State
   ══════════════════════════════════════════════════════════════ */

const workspace = createWorkspace()
let settings = loadSettings()
const ui = loadUi()

let openTabs: string[] = []
let activePath: string | null = null
/* Preview tabs share the tab strip with files under a prefixed id, so ordering,
   closing and session logic all work on one list. The prefixes never collide
   with a real path (a file literally named "mdview:…" cannot exist on disk
   through the picker, and worst case it renders as plain text). */
const PREVIEW_PREFIX = 'mdview:'
const HTML_PREVIEW_PREFIX = 'htmlview:'
const DIFF_PREFIX = 'diff:'
const isPreviewId = (id: string): boolean => id.startsWith(PREVIEW_PREFIX) || id.startsWith(HTML_PREVIEW_PREFIX)
const isHtmlPreviewId = (id: string): boolean => id.startsWith(HTML_PREVIEW_PREFIX)
/** A diff tab: `diff:<s|u>:<repo-relative path>` — staged (s) or worktree (u). */
const isDiffId = (id: string): boolean => id.startsWith(DIFF_PREFIX)
/** Any tab that is not a workspace file. */
const isSpecialId = (id: string): boolean => isPreviewId(id) || isDiffId(id)
const previewSource = (id: string): string => {
  if (id.startsWith(PREVIEW_PREFIX)) return id.slice(PREVIEW_PREFIX.length)
  if (id.startsWith(HTML_PREVIEW_PREFIX)) return id.slice(HTML_PREVIEW_PREFIX.length)
  if (id.startsWith(DIFF_PREFIX)) {
    const rest = id.slice(DIFF_PREFIX.length + 2)
    return rest
  }
  return id
}
const diffTabInfo = (id: string): { staged: boolean; path: string } => ({
  staged: id.charAt(DIFF_PREFIX.length) === 's',
  path: id.slice(DIFF_PREFIX.length + 2),
})
const isMarkdownPath = (p: string): boolean => /\.(md|markdown|mdown|mkd|mdx)$/i.test(p)
const isHtmlPath = (p: string): boolean => /\.(html?|xhtml)$/i.test(p)
const models = new Map<string, monaco.editor.ITextModel>()

/* ══════════════════════════════════════════════════════════════
   Toasts
   ══════════════════════════════════════════════════════════════ */

/** Fade a toast out and drop it — safe to call twice (auto-dismiss vs the ×). */
function dismissToast(el: HTMLElement): void {
  if (el.dataset.closing) return
  el.dataset.closing = '1'
  el.style.opacity = '0'
  el.style.transition = 'opacity .2s'
  setTimeout(() => el.remove(), 220)
}

interface ToastAction {
  label: string
  onClick: () => void
}

function toast(
  message: string,
  kind: 'ok' | 'err' | 'info' = 'info',
  ms = 3200,
  action?: ToastAction,
): void {
  const el = document.createElement('div')
  el.className = `toast${kind === 'err' ? ' is-err' : kind === 'ok' ? ' is-ok' : ''}`

  const text = document.createElement('span')
  text.className = 'toast-msg'
  text.textContent = message

  const close = document.createElement('button')
  close.className = 'toast-x'
  close.type = 'button'
  close.title = 'Dismiss'
  close.setAttribute('aria-label', 'Dismiss notification')
  close.textContent = '×'
  close.addEventListener('click', () => dismissToast(el))

  el.append(text)

  // A toast that asks for a decision (reopen a folder?) carries the button. It
  // is dismissed first, so the click cannot be repeated against a stale target.
  if (action) {
    const button = document.createElement('button')
    button.className = 'toast-action'
    button.type = 'button'
    button.textContent = action.label
    button.addEventListener('click', () => {
      dismissToast(el)
      action.onClick()
    })
    el.append(button)
  }

  el.append(close)
  els.toasts.appendChild(el)
  setTimeout(() => dismissToast(el), ms)
}

/* ══════════════════════════════════════════════════════════════
   Monaco editor
   ══════════════════════════════════════════════════════════════ */

defineTheme()

// The catalogue supplies every editor option the settings page can change, and
// it ships this app's own defaults, so it is spread over editorOptions().
const initialOptions = {
  ...editorOptions(),
  ...monacoCoreOptions(),
  model: null,
  value: '',
} as unknown as monaco.editor.IStandaloneEditorConstructionOptions

const editor = monaco.editor.create(els.editorHost, initialOptions)

// Ctrl+L with code highlighted: attach that chunk to the chat as context.
// Bound on the editor so it fires with focus inside Monaco, and so it wins over
// the editor's own Ctrl+L (expandLineSelection) and Ctrl+Shift+L
// (selectHighlights). Ctrl+Shift+L is the fallback for when the browser claims
// Ctrl+L for its address bar — it is the one chord no mainstream browser wants.
for (const chord of [
  monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyL,
  monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyL,
]) {
  editor.addCommand(chord, () => attachSelectionToChat())
}

// A browser IDE has no node_modules or tsconfig, so semantic checks would
// report phantom errors ("cannot find name 'console'"). Syntax validation stays
// on — it still flags real mistakes — and suggestion diagnostics are off so the
// status bar only reports genuine problems.
monaco.languages.typescript.typescriptDefaults.setEagerModelSync(true)
// Calls, properties and parameters get their own colours from the TS worker.
installSemanticColours()
// The demo workspace is a React project, so .tsx files have to be understood as
// JSX rather than read as type assertions. Semantic checks stay off, but the
// parser still needs to know what it is looking at.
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
  els.sbPos.textContent = `Ln ${e.position.lineNumber}, Col ${e.position.column}`
  scheduleCursorHistory()
})

/* ── Cursor history ───────────────────────────────────────────
   Back/forward through every distinct cursor position the user settles on
   (browser-history model: list + index). Rapid moves coalesce — the position
   is recorded ~350ms after the cursor stops moving. Entries only cover
   workspace files; preview tabs are never recorded. */
interface CursorEntry { path: string; lineNumber: number; column: number }
let positionList: CursorEntry[] = []
let positionIndex = -1
let restoringHistory = false
let cursorSettleTimer: number | null = null
let lastRecordedKey: string | null = null

const btnBack = document.getElementById('btn-back') as HTMLButtonElement | null
const btnForward = document.getElementById('btn-forward') as HTMLButtonElement | null

function cursorEntryKey(entry: CursorEntry): string {
  return `${entry.path}:${entry.lineNumber}:${entry.column}`
}
function isFilePath(path: string | null): path is string {
  return !!path && !isSpecialId(path) && !!workspace.get(path)
}
function updateHistoryButtons(): void {
  if (btnBack) btnBack.disabled = positionIndex <= 0
  if (btnForward) btnForward.disabled = positionIndex >= positionList.length - 1
}
function scheduleCursorHistory(): void {
  if (cursorSettleTimer !== null) clearTimeout(cursorSettleTimer)
  if (restoringHistory) return
  cursorSettleTimer = window.setTimeout(() => {
    cursorSettleTimer = null
    if (restoringHistory) return
    const path = activePath
    const model = editor.getModel()
    const pos = editor.getPosition()
    if (!isFilePath(path) || !model || !pos) return
    const entry = { path, lineNumber: pos.lineNumber, column: pos.column }
    const key = cursorEntryKey(entry)
    if (key === lastRecordedKey) return
    positionList = positionList.slice(0, positionIndex + 1)
    positionList.push(entry)
    if (positionList.length > 60) positionList.shift()
    positionIndex = positionList.length - 1
    lastRecordedKey = key
    updateHistoryButtons()
  }, 350)
}
function restoreHistoryEntry(entry: CursorEntry): void {
  restoringHistory = true
  try {
    if (entry.path !== activePath) openFile(entry.path, true)
    else editor.focus()
    const model = editor.getModel()
    if (model) {
      let line = Math.min(entry.lineNumber, model.getLineCount())
      const lineLen = model.getLineLength(line)
      const column = Math.max(1, Math.min(entry.column, lineLen + 1))
      editor.setPosition({ lineNumber: line, column })
      lastRecordedKey = `${entry.path}:${line}:${column}`
    }
    editor.focus()
  } finally {
    restoringHistory = false
  }
  updateHistoryButtons()
}
function goBack(): void {
  if (positionIndex <= 0) return
  positionIndex--
  clearTimeout(cursorSettleTimer ?? undefined)
  cursorSettleTimer = null
  restoreHistoryEntry(positionList[positionIndex])
}
function goForward(): void {
  if (positionIndex < 0 || positionIndex >= positionList.length - 1) return
  positionIndex++
  clearTimeout(cursorSettleTimer ?? undefined)
  cursorSettleTimer = null
  restoreHistoryEntry(positionList[positionIndex])
}
btnBack?.addEventListener('click', () => goBack())
btnForward?.addEventListener('click', () => goForward())
/* Browser-chord fallback so the same history works with focus outside Monaco. */
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.code !== 'Minus') return
  e.preventDefault()
  e.stopPropagation()
  if (e.shiftKey) goForward()
  else goBack()
}, true)
updateHistoryButtons()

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
  scheduleAutoSave()
})

monaco.editor.onDidChangeMarkers((uris) => {
  let total = 0
  let errors = 0
  for (const uri of monaco.editor.getModels()) {
    if (uri.isDisposed()) continue
    const markers = monaco.editor.getModelMarkers({ resource: uri.uri })
    total += markers.length
    errors += markers.filter((m) => m.severity === monaco.MarkerSeverity.Error).length
  }
  void uris
  els.sbProblems.textContent = total
    ? `${errors} error${errors === 1 ? '' : 's'}, ${total} problem${total === 1 ? '' : 's'}`
    : '0 problems'
  els.sbProblems.title = total ? 'Syntax problems in open files (semantic analysis is off)' : 'No problems detected'
})

function currentModelPath(): string | null {
  return activePath && isSpecialId(activePath) ? previewSource(activePath) : activePath
}

function modelFor(path: string, content: string): monaco.editor.ITextModel {
  let model = models.get(path)
  if (model && !model.isDisposed()) return model
  model = monaco.editor.createModel(content, languageFor(path), uriFor(path))
  models.set(path, model)
  return model
}

/** Arrow-leaving-a-page glyph for the row's open-in-editor button. */
const OPEN_FILE_ICON = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 2.8H4a1.2 1.2 0 0 0-1.2 1.2v8a1.2 1.2 0 0 0 1.2 1.2h8a1.2 1.2 0 0 0 1.2-1.2V9.5"/><path d="M9.6 2.6h3.8v3.8"/><path d="M13 3 8.2 7.8"/></svg>'

/* ══════════════════════════════════════════════════════════════
   Source Control — changes, staging, commits, history
   ══════════════════════════════════════════════════════════════

   A static browser IDE has no repository to talk to, so this does not pretend to
   be git — `src/source-control/source-control.ts` says exactly what a commit is here and what it is not.
   What the panel can honour is the workflow around it: which files have moved
   away from their last saved or committed content, which of those are staged for
   the next commit, the commit itself, and the history of what was committed. */

const repo = createRepo()
/** Commit ids whose file list is open. Kept outside the DOM: the list is
 *  rebuilt on every keystroke in the editor. */
const expandedCommits = new Set<string>()

function scmChangedFiles(): WsFile[] {
  const out: WsFile[] = []
  for (const file of workspace.files.values()) {
    if (!file.binary && workspace.isDirty(file.path)) out.push(file)
  }
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

interface ScmChange {
  file: WsFile
  /** How much the file moved, for VS Code's +12 −3 gutter. */
  stat: DiffStat
}

function scmChanges(): ScmChange[] {
  return scmChangedFiles().map((file) => ({ file, stat: diffStat(file.original, file.content) }))
}

/** Keep the repo pointed at the open workspace, and forget staging that went stale. */
function syncRepo(changed: WsFile[]): void {
  if (repo.root !== workspace.identity) repo.reset(workspace.identity)
  repo.pruneStaged(changed.map((f) => f.path))
}

/**
 * Write new content into a file's buffer. Goes through `executeEdits` when the
 * model is open so the change joins the undo stack, the same way discard does.
 */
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

function scmSectionAction(parent: HTMLElement, label: string, title: string, act: string): void {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'mini-btn scm-section-action'
  btn.dataset.scmBulk = act
  btn.title = title
  btn.setAttribute('aria-label', title)
  btn.textContent = label
  parent.appendChild(btn)
}

/** Collapsible History header + body. Collapsed by default; state is kept
 *  across re-renders (the panel re-renders on every git refresh). */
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
  const row = document.createElement('div')
  row.className = 'scm-file'
  row.dataset.path = file.path
  row.title = file.path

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

  const dir = document.createElement('span')
  dir.className = 'scm-dir'
  const cut = file.path.lastIndexOf('/')
  dir.textContent = cut > 0 ? file.path.slice(0, cut + 1) : ''

  const statEl = document.createElement('span')
  statEl.className = 'scm-stat'
  statEl.title = `${stat.added} line${stat.added === 1 ? '' : 's'} added, ${stat.removed} removed`
  if (stat.added) {
    const add = document.createElement('b')
    add.textContent = `+${stat.added}`
    statEl.appendChild(add)
  }
  if (stat.removed) {
    const del = document.createElement('i')
    del.textContent = `\u2212${stat.removed}`
    statEl.appendChild(del)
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
  for (const [act, glyph, title] of buttons) {
    const btn = document.createElement('button')
    btn.className = 'mini-btn'
    btn.dataset.scm = act
    btn.title = title
    btn.setAttribute('aria-label', title)
    if (glyph.startsWith('<svg')) btn.innerHTML = glyph
    else btn.textContent = glyph
    actions.appendChild(btn)
  }

  row.append(mark, icon, name, dir, statEl, actions)
  return row
}

function scmCommitRow(commit: Commit): HTMLElement {
  const open = expandedCommits.has(commit.id)
  const row = document.createElement('div')
  row.className = open ? 'scm-commit-entry is-open' : 'scm-commit-entry'
  row.dataset.commit = commit.id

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

  const id = document.createElement('span')
  id.className = 'scm-commit-id'
  id.textContent = commit.id
  id.title = `Revision ${commit.id}`

  const msg = document.createElement('span')
  msg.className = 'scm-commit-msg'
  msg.textContent = commit.message
  msg.title = commit.message

  const meta = document.createElement('span')
  meta.className = 'scm-commit-meta'
  meta.textContent = `${commit.files.length} file${commit.files.length === 1 ? '' : 's'} · ${fmtAgo(commit.at)}`

  head.append(chevron, id, msg, meta)
  row.appendChild(head)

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
    row.appendChild(files)
  }

  return row
}

/* ══════════════════════════════════════════════════════════════
   Git — real git status for the open folder, via the host bridge.
   The panel shows the repository the workspace lives in: branch,
   staged and unstaged changes straight from `git status`, diffs
   from `git diff`, commits via `git commit`. The localStorage
   stand-in in source-control/source-control.ts is only used when there is no repository
   (or no bridge, e.g. a static build).
   ══════════════════════════════════════════════════════════════ */

interface GitState {
  root: string
  branch: string
  upstream: string
  ahead: number
  behind: number
  staged: GitFileEntry[]
  unstaged: GitFileEntry[]
  untracked: GitFileEntry[]
}

interface GitHistoryEntry {
  id: string
  subject: string
  at: number
}

type GitPhase = 'unknown' | 'ready' | 'local'
let gitState: GitState | null = null
let gitHistory: GitHistoryEntry[] = []
/** History section starts collapsed; toggled by the user, kept across re-renders. */
let historyCollapsed = true
let gitPhase: GitPhase = 'unknown'
let gitRefreshing = false
let gitSerialized = ''
let gitRefreshTimer: number | null = null
let diffRefreshTimer: number | null = null

/** The host-bridge directory of the open workspace, or null when bridgeless. */
function gitDir(): string | null {
  if (!import.meta.env.DEV) return null
  const root = workspace.roots.find((r) => !!r.hostPath) ?? workspace.roots[0]
  if (root?.hostPath) return root.hostPath
  return hostRootOf(workspace.rootHandle) || null
}

/** Prefix turning repo-relative git paths into workspace-relative ones. */
function gitWsPrefix(): string | null {
  const dir = gitDir()
  if (!dir || !gitState) return null
  const root = gitState.root.replace(/\/+$/, '')
  if (dir === root) return ''
  if (dir.startsWith(root + '/')) return dir.slice(root.length + 1) + '/'
  return null // workspace is not inside the repository
}
const repoToWs = (p: string): string | null => {
  const prefix = gitWsPrefix()
  if (prefix === null) return null
  const rel = prefix ? (p.startsWith(prefix) ? p.slice(prefix.length) : null) : p
  if (rel === null) return null
  // Workspace paths are root-prefixed — the layout is <rootName>/<relPath>.
  const primaryRootName = workspace.roots[0]?.name
  if (!primaryRootName) return rel
  return `${primaryRootName}/${rel}`
}

async function refreshGit(): Promise<void> {
  const dir = gitDir()
  if (!dir) {
    gitPhase = 'local'
    gitState = null
    renderScm()
    return
  }
  if (gitRefreshing) return
  gitRefreshing = true
  try {
    const st = await gitStatus(dir)
    if (st.repo) {
      const next: GitState = {
        root: st.root ?? '',
        branch: st.branch ?? '',
        upstream: st.upstream ?? '',
        ahead: st.ahead ?? 0,
        behind: st.behind ?? 0,
        staged: st.staged ?? [],
        unstaged: st.unstaged ?? [],
        untracked: st.untracked ?? [],
      }
      const serialized = JSON.stringify(next)
      const changed = serialized !== gitSerialized || gitPhase !== 'ready'
      gitState = next
      gitSerialized = serialized
      gitPhase = 'ready'
      try {
        gitHistory = (await gitLog(dir, 30)).commits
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
    // Bridge down or not a repo — fall back to the local change tracker.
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
  }, 300)
}

/** One git mutation: run it, report errors, then re-read the status. */
async function gitOp(op: () => Promise<unknown>): Promise<boolean> {
  try {
    await op()
    return true
  } catch (err) {
    const msg = (err as Error).message ?? String(err)
    toast(`git: ${msg.split('\n')[0]}`, 'err')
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

const GIT_STATUS_TITLE: Record<string, string> = {
  A: 'Added',
  M: 'Modified',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  T: 'Type changed',
  U: 'Untracked',
  '!': 'Merge conflict',
}

function gitDisplayName(path: string): { base: string; dir: string } {
  const cut = path.lastIndexOf('/')
  return cut >= 0 ? { base: path.slice(cut + 1), dir: path.slice(0, cut + 1) } : { base: path, dir: '' }
}

function gitRow(entry: GitFileEntry, kind: 'staged' | 'worktree'): HTMLElement {
  const wsPath = repoToWs(entry.path)
  const display = wsPath ?? entry.path
  const isDir = display.endsWith('/')
  const { base, dir } = gitDisplayName(isDir ? display.slice(0, -1) : display)
  const letter = kind === 'worktree' && entry.status === 'U' ? 'U' : entry.status

  const row = document.createElement('div')
  row.className = 'scm-file'
  row.dataset.gitPath = entry.path
  if (entry.origPath) row.dataset.gitOrig = entry.origPath
  row.dataset.gitKind = kind
  row.tabIndex = 0
  row.title = entry.origPath ? `${entry.path} (renamed from ${entry.origPath})` : entry.path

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
    const dot = document.createElement('span')
    dot.className = 'scm-dirty'
    dot.textContent = ' •'
    dot.title = 'Unsaved editor changes (not in the diff)'
    name.appendChild(dot)
  }

  const dirEl = document.createElement('span')
  dirEl.className = 'scm-dir'
  dirEl.textContent = dir

  const statEl = document.createElement('span')
  statEl.className = 'scm-stat'
  let added = entry.added
  const removed = entry.removed
  if (letter === 'U' && wsPath) {
    const f = workspace.get(wsPath)
    if (f && !f.binary && f.content.length < 512 * 1024) {
      added = f.content === '' ? 0 : f.content.split('\n').length - (f.content.endsWith('\n') ? 1 : 0)
    }
  }
  if (added) {
    const add = document.createElement('b')
    add.textContent = `+${added}`
    statEl.appendChild(add)
  }
  if (removed) {
    const del = document.createElement('i')
    del.textContent = `\u2212${removed}`
    statEl.appendChild(del)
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
  for (const [act, glyph, title] of buttons) {
    const btn = document.createElement('button')
    btn.className = 'mini-btn'
    btn.dataset.gitAction = act
    btn.title = title
    btn.setAttribute('aria-label', title)
    if (glyph.startsWith('<svg')) btn.innerHTML = glyph
    else btn.textContent = glyph
    actions.appendChild(btn)
  }

  row.append(mark, icon, name, dirEl, statEl, actions)
  return row
}

function gitBranchRow(st: GitState): HTMLElement {
  const row = document.createElement('div')
  row.className = 'scm-branch'
  row.innerHTML =
    '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">' +
    '<circle cx="4.5" cy="3.5" r="1.8"/><circle cx="4.5" cy="12.5" r="1.8"/><circle cx="11.5" cy="8" r="1.8"/>' +
    '<path d="M4.5 5.3v5.4M6.3 8h3.4"/></svg>'
  const name = document.createElement('span')
  name.className = 'scm-branch-name'
  name.textContent = st.branch || 'HEAD'
  name.title = st.upstream ? `Upstream: ${st.upstream}` : 'No upstream configured'
  row.appendChild(name)
  if (st.upstream) {
    const up = document.createElement('span')
    up.className = 'scm-upstream'
    up.textContent = st.upstream
    row.appendChild(up)
  }
  if (st.ahead || st.behind) {
    const ab = document.createElement('span')
    ab.className = 'scm-aheadbehind'
    ab.textContent = `${st.ahead ? `↑${st.ahead}` : ''}${st.ahead && st.behind ? ' ' : ''}${st.behind ? `↓${st.behind}` : ''}`
    ab.title = `${st.ahead} ahead, ${st.behind} behind ${st.upstream || 'upstream'}`
    row.appendChild(ab)
  }
  const refresh = document.createElement('button')
  refresh.type = 'button'
  refresh.className = 'mini-btn'
  refresh.title = 'Refresh git status'
  refresh.setAttribute('aria-label', 'Refresh git status')
  refresh.innerHTML =
    '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 2v3h-3"/></svg>'
  refresh.addEventListener('click', () => void refreshGit())
  row.appendChild(refresh)
  return row
}

function gitHistoryRow(commit: GitHistoryEntry): HTMLElement {
  const row = document.createElement('div')
  row.className = 'scm-commit-entry'
  const head = document.createElement('div')
  head.className = 'scm-commit-head scm-commit-static'
  head.title = new Date(commit.at).toLocaleString()
  const id = document.createElement('span')
  id.className = 'scm-commit-id'
  id.textContent = commit.id
  const msg = document.createElement('span')
  msg.className = 'scm-commit-msg'
  msg.textContent = commit.subject
  msg.title = commit.subject
  const meta = document.createElement('span')
  meta.className = 'scm-commit-meta'
  meta.textContent = fmtAgo(commit.at)
  head.append(id, msg, meta)
  row.appendChild(head)
  return row
}

function syncCommitBoxGit(): void {
  const btn = els.scmCommit
  const note = els.scmCommitNote
  if (!btn || !gitState) return
  const counts = gitCounts()
  const hasMessage = (els.scmMessage?.value ?? '').trim().length > 0
  btn.disabled = counts.staged === 0 || !hasMessage
  btn.title = counts.staged === 0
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
  const list = els.scmList
  const empty = els.scmEmpty
  if (!list || !empty || !gitState) return
  const st = gitState

  // Merge conflict entries appear in both lists from porcelain — show once.
  const conflicts = st.staged.filter((e) => e.status === 'U')
  const staged = st.staged.filter((e) => e.status !== 'U')
  const worktree = [...conflicts.map((e) => ({ ...e, status: '!' })), ...st.unstaged, ...st.untracked]
    .sort((a, b) => a.path.localeCompare(b.path))
  const counts = gitCounts()

  if (els.scmLegal) {
    els.scmLegal.innerHTML = 'Commits run <code>git commit</code> in this repository. Nothing is pushed.'
  }

  empty.classList.toggle('is-hidden', counts.total > 0)
  if (counts.total === 0) {
    if (els.scmEmptyTitle) els.scmEmptyTitle.textContent = `No changes on ${st.branch || 'this branch'}`
    if (els.scmEmptyHint) {
      els.scmEmptyHint.textContent = st.upstream
        ? `Working tree clean · ${st.ahead} ahead, ${st.behind} behind ${st.upstream}`
        : 'Working tree clean'
    }
  }

  list.replaceChildren()
  list.appendChild(gitBranchRow(st))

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

/** Overwrite a buffer with what is on disk after a git restore. */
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
    /* file is gone or unreadable — the next refresh will show it */
  }
}

/* ── diff tab ─────────────────────────────────────────────── */

let diffEditor: monaco.editor.IStandaloneDiffEditor | null = null
let diffModels: { original: monaco.editor.ITextModel; modified: monaco.editor.ITextModel } | null = null

function setDiffKind(text: string): void {
  if (els.diffKind) els.diffKind.textContent = text
}

function disposeDiffModels(): void {
  if (!diffModels) return
  // Detach first — disposing a model the diff widget still references throws.
  if (diffEditor) diffEditor.setModel(null)
  diffModels.original.dispose()
  diffModels.modified.dispose()
  diffModels = null
}

function hideDiffView(): void {
  els.diffView?.classList.add('is-hidden')
  if (diffEditor) diffEditor.setModel(null)
  disposeDiffModels()
}

function showDiff(path: string, original: string, modified: string, binary: boolean, staged: boolean): void {
  if (!els.diffEditor) return
  if (!diffEditor) {
    diffEditor = monaco.editor.createDiffEditor(els.diffEditor, {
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
  const o = monaco.editor.createModel(original, lang)
  const m = monaco.editor.createModel(modified, lang)
  diffModels = { original: o, modified: m }
  diffEditor.setModel(diffModels)
  setDiffKind(
    binary
      ? 'Binary file — no textual diff'
      : staged
        ? 'Staged · HEAD → Index'
        : 'Changes · Index → Working tree',
  )
}

interface DiffArgs {
  path: string
  staged: boolean
  origPath?: string
}
let activeDiffArgs: DiffArgs | null = null

async function openGitDiffTab(repoPath: string, staged: boolean, keepFocus = false, origPath?: string): Promise<void> {
  activeDiffArgs = { path: repoPath, staged, origPath }
  const dir = gitDir()
  if (!dir) {
    toast('Git diff is only available in a host-folder workspace', 'err')
    return
  }
  const id = `${DIFF_PREFIX}${staged ? 's' : 'u'}:${repoPath}`
  closeSettings()
  settingsJson?.close()
  closeDrawers()
  hideMarkdownPreview()
  hideHtmlPreview()
  const wsPath = repoToWs(repoPath)
  if (!openTabs.includes(id)) {
    const srcIdx = wsPath ? openTabs.indexOf(wsPath) : -1
    openTabs.splice(srcIdx >= 0 ? srcIdx + 1 : openTabs.length, 0, id)
  }
  activePath = id
  els.welcome.classList.add('is-hidden')
  els.diffView.classList.remove('is-hidden')
  els.diffTitle.textContent = repoPath
  els.diffTitle.title = repoPath
  els.sbLang.textContent = 'Diff'
  els.sbIndent.textContent = ''
  setDiffKind('Loading…')
  renderTabs()
  renderTree()
  chat?.setActiveFile()
  try {
    const res = await gitFileDiff(dir, repoPath, staged, activeDiffArgs.origPath)
    let { original, modified } = res
    if (!staged && wsPath) {
      // The buffer may be ahead of disk — show what the user sees, not a stale file.
      const f = workspace.get(wsPath)
      if (f && !f.binary && workspace.isDirty(wsPath)) modified = f.content
    }
    showDiff(repoPath, original, modified, res.binary, staged)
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
    if (activePath && isDiffId(activePath)) {
      const { path, staged, origPath } = activeDiffArgs ?? { ...diffTabInfo(activePath), origPath: undefined }
      void openGitDiffTab(path, staged, true, origPath)
    }
  }, 250)
}

/** Branch label in the status bar follows the repository, not the folder name. */
function syncBranchLabel(): void {
  els.sbBranchName.textContent = gitState?.branch
    ? gitState.branch
    : workspace.isRealDirectory
      ? workspace.displayName
      : 'browser'
}

/* ── render ───────────────────────────────────────────────── */

function renderLocalScm(): void {
  if (els.scmLegal) {
    els.scmLegal.innerHTML = 'Commits are recorded in this browser. No <code>.git</code> directory is written and nothing is pushed.'
  }
  if (els.scmEmptyTitle) els.scmEmptyTitle.textContent = 'No changes'
  if (els.scmEmptyHint) els.scmEmptyHint.textContent = 'A file you edit shows up here until you commit, save or discard it.'
  // One pass: the diff stat is computed once per change and reused for the row.
  const changes = scmChanges()
  syncRepo(changes.map((c) => c.file))

  const list = els.scmList
  const empty = els.scmEmpty
  if (!list || !empty) return

  const staged = changes.filter((c) => repo.isStaged(c.file.path))
  const unstaged = changes.filter((c) => !repo.isStaged(c.file.path))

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
    // First paint: ask the bridge; until it answers, show a quiet placeholder.
    void refreshGit()
    const list = els.scmList
    if (list) {
      if (!list.childElementCount) {
        const row = document.createElement('div')
        row.className = 'scm-empty'
        row.textContent = 'Reading git status…'
        list.replaceChildren(row)
      }
    }
    return
  }
  renderLocalScm()
}

function syncScmBadge(count: number): void {
  // VS Code shows the count on the activity-bar icon.
  const btn = document.getElementById('btn-view-scm')
  if (!btn) return
  btn.classList.toggle('has-badge', count > 0)
  btn.dataset.badge = String(count)
  btn.title = count
    ? `Source Control \u2014 ${count} change${count === 1 ? '' : 's'}`
    : 'Source Control'
}

/** The commit button follows the staging area and the message box. */
function syncCommitBox(staged: number, changed: number): void {
  const btn = els.scmCommit
  const note = els.scmCommitNote
  if (!btn) return
  const hasMessage = (els.scmMessage?.value ?? '').trim().length > 0
  btn.disabled = staged === 0 || !hasMessage
  btn.title = staged === 0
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

/** Discard goes through executeEdits, so a mistaken click is one Ctrl+Z away. */
function discardScmFile(path: string): void {
  const file = workspace.get(path)
  if (!file) return
  scmWriteBuffer(path, file.original, 'scm-discard')
  renderTabs()
  renderTree()
  renderScm()
  toast(`Discarded changes in ${path}`, 'ok')
}

/**
 * Commit the staged files. Each is written out first (so what is recorded is
 * what is on disk, and the file leaves the change list), then the repository
 * records the snapshot. A file that cannot be written is left out and reported
 * rather than silently committed as something it is not.
 */
async function commitScm(): Promise<void> {
  if (gitPhase === 'ready' && gitState) {
    const message = els.scmMessage?.value ?? ''
    if (gitState.staged.length === 0) {
      toast('Stage a change before committing', 'err')
      return
    }
    if (!message.trim()) {
      toast('A commit needs a message', 'err')
      els.scmMessage?.focus()
      return
    }
    try {
      const result = await gitCommit(gitDir()!, message.trim())
      if (els.scmMessage) els.scmMessage.value = ''
      const firstLine = (result.output || '').split('\n')[0]
      const m = firstLine.match(/^\[[^\]]+\]\s*(.+)$/)
      toast(`Committed — ${m?.[1] ?? firstLine ?? 'done'}`, 'ok')
      await refreshGit()
      refreshActiveDiffSoon()
      renderTabs()
      renderTree()
    } catch (err) {
      toast(`git commit: ${(err as Error).message.split('\n')[0]}`, 'err')
    }
    return
  }

  const message = els.scmMessage?.value ?? ''
  const staged = scmChangedFiles().filter((f) => repo.isStaged(f.path))

  if (!staged.length) {
    toast('Stage a change before committing', 'err')
    return
  }
  if (!message.trim()) {
    toast('A commit needs a message', 'err')
    els.scmMessage?.focus()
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

  if (els.scmMessage) els.scmMessage.value = ''
  renderTabs()
  renderTree()
  renderScm()
  toast(`Committed ${commit.id} \u2014 ${applied.length} file${applied.length === 1 ? '' : 's'}`, 'ok')
  if (failed.length) toast(`Could not commit ${failed.join(', ')}`, 'err')
}

/** Put a file back to what a commit recorded, as an undoable edit. */
function restoreFromCommit(commitId: string, path: string): void {
  const commit = repo.find(commitId)
  const content = commit ? repo.contentIn(commit, path) : undefined
  if (content === undefined) return
  scmWriteBuffer(path, content, 'scm-restore')
  if (!openTabs.includes(path)) openFile(path)
  renderTabs()
  renderTree()
  renderScm()
  toast(`Restored ${path} from ${commitId}`, 'ok')
}

els.scmList?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return
  const row = (e.target as HTMLElement).closest<HTMLElement>('[data-git-path]')
  if (!row) return
  e.preventDefault()
  void openGitDiffTab(row.dataset.gitPath!, row.dataset.gitKind === 'staged', false, row.dataset.gitOrig)
})

els.scmList?.addEventListener('click', (e) => {
  const target = e.target as HTMLElement

  // Git mode actions -------------------------------------------------
  const gitAction = target.closest<HTMLElement>('[data-git-action]')?.dataset.gitAction
  if (gitAction) {
    const row = target.closest<HTMLElement>('[data-git-path]')
    const path = row?.dataset.gitPath
    if (!path) return
    const dir = gitDir()
    if (!dir) return
    if (gitAction === 'open') {
      const wsPath = repoToWs(path)
      if (wsPath && workspace.get(wsPath)) openFile(wsPath)
      else toast('Not in the open folder', 'err')
      return
    }
    if (gitAction === 'stage') void gitOp(() => gitStage(dir, path))
    else if (gitAction === 'unstage') void gitOp(() => gitUnstage(dir, path))
    else if (gitAction === 'discard') {
      const label = path.split('/').pop() ?? path
      void confirmAction(
        `Discard changes in ${label}?`,
        'The working tree changes are restored from the index. This cannot be undone.',
        'Discard',
      ).then((ok) => {
        if (!ok) return
        void gitOp(() => gitDiscard(dir, path)).then((done) => {
          if (done) void reloadFromDisk(path)
        })
      })
    }
    return
  }
  const gitRow = target.closest<HTMLElement>('[data-git-path]')
  if (gitRow) {
    // Clicking a staged row diffs the index; clicking a worktree row diffs the worktree.
    void openGitDiffTab(gitRow.dataset.gitPath!, gitRow.dataset.gitKind === 'staged', false, gitRow.dataset.gitOrig)
    return
  }

  const bulk = target.closest<HTMLElement>('[data-scm-bulk]')?.dataset.scmBulk
  if (bulk === 'git-stage-all') {
    const dir = gitDir()
    if (dir) void gitOp(() => gitStage(dir))
    return
  }
  if (bulk === 'git-unstage-all') {
    const dir = gitDir()
    if (dir) void gitOp(() => gitUnstage(dir))
    return
  }
  if (bulk) {
    const changed = scmChangedFiles().map((f) => f.path)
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

  const row = target.closest<HTMLElement>('.scm-file')
  if (!row) return
  const path = row.dataset.path!
  const act = target.closest<HTMLElement>('[data-scm]')?.dataset.scm
  if (act === 'open') {
    openFile(path)
  } else if (act === 'stage') {
    repo.stage([path])
    renderScm()
  } else if (act === 'unstage') {
    repo.unstage([path])
    renderScm()
  } else if (act === 'save') {
    void saveScmFile(path)
  } else if (act === 'discard') {
    discardScmFile(path)
  } else {
    openFile(path)
  }
})

els.scmMessage?.addEventListener('input', () => {
  if (gitPhase === 'ready') syncCommitBoxGit()
  else syncCommitBox(repoStagedCount(), scmChangedFiles().length)
})
els.scmMessage?.addEventListener('keydown', (e) => {
  // Ctrl/Cmd+Enter commits, the way VS Code does from the message box.
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault()
    void commitScm()
  }
})
els.scmCommit?.addEventListener('click', () => void commitScm())

els.diffClose?.addEventListener('click', () => {
  if (activePath && isDiffId(activePath)) closeTab(activePath)
})
els.diffOpenFile?.addEventListener('click', () => {
  if (!activePath || !isDiffId(activePath)) return
  const wsPath = repoToWs(diffTabInfo(activePath).path)
  if (wsPath && workspace.get(wsPath)) openFile(wsPath)
  else toast('That file is outside the open folder', 'err')
})

function repoStagedCount(): number {
  return scmChangedFiles().filter((f) => repo.isStaged(f.path)).length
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
    const ok = files.length - failed.length
    if (failed.length) toast(`Saved ${ok}, could not save ${failed.join(', ')}`, 'err')
    else toast(`Saved ${ok} file${ok === 1 ? '' : 's'}`, 'ok')
  })()
})

/* ══════════════════════════════════════════════════════════════
   Session: which files were open, and in which folder
   ══════════════════════════════════════════════════════════════ */

/**
 * Remembering the folder handle is not enough on its own: it would restore a
 * tree with nothing open in it. The open tabs and the active file are recorded
 * alongside, keyed by folder name, so a reload (or a rebuild) puts the same
 * files back in front of you. The blank default has nothing to record, so only
 * a real folder is recorded.
 */
const SESSION_KEY = 'codechat.session.v1'

interface Session {
  root: string
  tabs: string[]
  active: string | null
}

function saveSession(): void {
  if (!workspace.isRealDirectory) return
  const session: Session = {
    root: workspace.identity,
    tabs: openTabs.filter((t) => !isSpecialId(t)),
    active: activePath && !isSpecialId(activePath) ? activePath : null,
  }
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
  } catch {
    /* private mode — the folder still reopens, just without the tabs */
  }
}

/** The remembered session, but only for the folder it was recorded in. */
function loadSession(root: string): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Session>
    if (parsed.root !== root || !Array.isArray(parsed.tabs)) return null
    return {
      root,
      tabs: parsed.tabs.filter((p): p is string => typeof p === 'string'),
      active: typeof parsed.active === 'string' ? parsed.active : null,
    }
  } catch {
    return null
  }
}

let sessionTimer: number | null = null

/** renderTabs runs on every keystroke; one write per idle moment is plenty. */
function scheduleSaveSession(): void {
  if (sessionTimer !== null) clearTimeout(sessionTimer)
  sessionTimer = window.setTimeout(() => {
    sessionTimer = null
    saveSession()
  }, 400)
}

/* ══════════════════════════════════════════════════════════════
   Tabs
   ══════════════════════════════════════════════════════════════ */

/** Paths whose lazy (node_modules) content is being fetched right now. */
const lazyLoading = new Set<string>()

function openFile(path: string, keepFocus = false, revealInTree = true): void {
  // Opening a file always leaves the settings overlays — and on a narrow
  // screen it dismisses the drawer they were tapped from, or the editor it
  // just opened would be sitting behind it.
  closeSettings()
  settingsJson?.close()
  closeDrawers()
  hidePreviews()
  const file = workspace.get(path)
  if (!file) {
    toast(`No such file: ${path}`, 'err')
    return
  }
  if (file.lazy) {
    // Listed in the tree, never read — pull the content on first open.
    if (lazyLoading.has(path)) return
    lazyLoading.add(path)
    workspace.ensureLoaded(path)
      .catch((err) => toast(`Could not read ${path}: ${(err as Error).message}`, 'err'))
      .finally(() => lazyLoading.delete(path))
      .then(() => openFile(path, keepFocus, revealInTree))
    return
  }
  if (file.binary) {
    toast(`${file.name} is a binary file — not shown in the editor`, 'err')
    return
  }

  if (!openTabs.includes(path)) openTabs.push(path)
  activePath = path

  // Folders start collapsed, so show the one the opened file lives in — unless
  // the caller asked for the tree to stay as it is (boot loads).
  if (revealInTree) workspace.reveal(path)

  const model = modelFor(path, file.content)
  if (model.getValue() !== file.content) model.setValue(file.content)
  editor.setModel(model)
  els.welcome.classList.add('is-hidden')

  editor.updateOptions({ tabSize: languageFor(path) === 'python' ? 4 : 2 })
  els.sbIndent.textContent = `Spaces: ${languageFor(path) === 'python' ? 4 : 2}`
  els.sbLang.textContent = languageLabel(languageFor(path))

  renderTabs()
  renderTree()
  chat?.setActiveFile()
  if (!keepFocus) editor.focus()
  // On a narrow screen get the drawer out of the way of the file just opened.
  if (isNarrow()) setSidebarOpen(false)
}

function closeTab(path: string): void {
  const idx = openTabs.indexOf(path)
  if (idx < 0) return
  const preview = isSpecialId(path)
  if (!preview && workspace.isDirty(path)) {
    const file = workspace.get(path)
    if (file) file.content = file.original // discard the buffer
  }
  openTabs.splice(idx, 1)
  if (!preview) {
    const model = models.get(path)
    if (model && !model.isDisposed()) model.dispose()
    models.delete(path)
    // A live preview of the closed file goes with it when the file tab closes? No —
    // closing the source keeps the preview honest instead: it re-reads the file.
  } else if (activePath === path) {
    hidePreviews()
  }

  if (activePath === path) {
    const next = openTabs[idx] ?? openTabs[idx - 1] ?? null
    activePath = null
    if (next) activateTab(next, true)
    else {
      editor.setModel(null)
      hidePreviews()
      els.welcome.classList.remove('is-hidden')
      if (import.meta.env.DEV) renderRecentFolders()
      chat?.setActiveFile()
    }
  }
  renderTabs()
  renderTree()
}

/* ── Markdown preview tab ─────────────────────────────────────
   A read-only rendered view of a .md file in the tab strip. The content is
   re-rendered from the workspace on every renderTabs pass, so edits to the
   source are reflected live. Code-block chrome is trimmed to just Copy. */
let previewBlocks: string[] = []
let previewRenderedFor: string | null = null
let previewRenderedContent: string | null = null

function refreshMarkdownPreview(force = false): void {
  const id = activePath
  if (!id || !isPreviewId(id)) return
  const src = previewSource(id)
  const content = workspace.get(src)?.content ?? ''
  if (!force && previewRenderedFor === src && previewRenderedContent === content) return
  const { html, blocks } = renderMarkdown(content)
  previewBlocks = blocks
  els.mdPreview.innerHTML = `<div class="msg-body md-preview-inner">${html}</div>`
  // The chat renderer's Insert/Replace/New-file actions make no sense here.
  els.mdPreview.querySelectorAll('.cb-btn').forEach((btn) => {
    if (btn.getAttribute('data-act') !== 'copy') btn.remove()
  })
  previewRenderedFor = src
  previewRenderedContent = content
}

function hideMarkdownPreview(): void {
  els.mdPreview.classList.add('is-hidden')
  previewRenderedFor = null
  previewRenderedContent = null
}

let htmlRenderedFor: string | null = null
let htmlRenderedContent: string | null = null
let htmlPreviewUrl: string | null = null

/**
 * Render the HTML file in a sandboxed iframe via a blob: URL — a blob base is
 * far more portable than srcdoc across browsers (which is what a blank pane
 * is made of when srcdoc silently fails), and the sandbox keeps the file's own
 * scripts from reaching the IDE (no allow-same-origin, no DOM access).
 * Relative assets (./page.css) still do not resolve against a blob: base —
 * inline everything into the single file for a faithful preview.
 */
function refreshHtmlPreview(force = false): void {
  const id = activePath
  if (!id || !isHtmlPreviewId(id)) return
  const src = previewSource(id)
  const content = workspace.get(src)?.content ?? ''
  if (!force && htmlRenderedFor === src && htmlRenderedContent === content) return
  const html = content.trim()
    ? content
    : `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:24px;background:#fafafa;color:#333;font:14px system-ui"><p><strong>${escapeHtml(src)}</strong> is empty or unavailable.</p></body></html>`
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
  if (htmlPreviewUrl) URL.revokeObjectURL(htmlPreviewUrl)
  htmlPreviewUrl = url
  els.htmlPreview.src = url
  htmlRenderedFor = src
  htmlRenderedContent = content
}

function hideHtmlPreview(): void {
  els.htmlPreview.classList.add('is-hidden')
  if (htmlPreviewUrl) {
    URL.revokeObjectURL(htmlPreviewUrl)
    htmlPreviewUrl = null
  }
  els.htmlPreview.removeAttribute('src')
  htmlRenderedFor = null
  htmlRenderedContent = null
}

/** Hide whichever preview the active tab is showing. */
function hidePreviews(): void {
  hideMarkdownPreview()
  hideHtmlPreview()
  hideDiffView()
}

/** Refresh the active preview — the tab strip calls this on every keystroke. */
function refreshPreviewActive(force = false): void {
  if (activePath && isHtmlPreviewId(activePath)) refreshHtmlPreview(force)
  else refreshMarkdownPreview(force)
}

function openMarkdownPreview(src: string): void {
  closeSettings()
  settingsJson?.close()
  closeDrawers()
  hidePreviews()
  const id = PREVIEW_PREFIX + src
  if (!openTabs.includes(id)) {
    const srcIdx = openTabs.indexOf(src)
    openTabs.splice(srcIdx < 0 ? openTabs.length : srcIdx + 1, 0, id)
  }
  activePath = id
  els.welcome.classList.add('is-hidden')
  els.mdPreview.classList.remove('is-hidden')
  workspace.reveal(src)
  els.sbLang.textContent = 'Markdown Preview'
  els.sbIndent.textContent = ''
  refreshMarkdownPreview(true)
  renderTabs()
  renderTree()
  chat?.setActiveFile()
  if (isNarrow()) setSidebarOpen(false)
}

function openHtmlPreview(src: string): void {
  closeSettings()
  settingsJson?.close()
  closeDrawers()
  hidePreviews()
  const id = HTML_PREVIEW_PREFIX + src
  if (!openTabs.includes(id)) {
    const srcIdx = openTabs.indexOf(src)
    openTabs.splice(srcIdx < 0 ? openTabs.length : srcIdx + 1, 0, id)
  }
  activePath = id
  els.welcome.classList.add('is-hidden')
  els.htmlPreview.classList.remove('is-hidden')
  workspace.reveal(src)
  els.sbLang.textContent = 'Browser Preview'
  els.sbIndent.textContent = ''
  refreshHtmlPreview(true)
  renderTabs()
  renderTree()
  chat?.setActiveFile()
  if (isNarrow()) setSidebarOpen(false)
}

/** Open whatever a tab id points at — used where the two tab kinds are interchangeable. */
function activateTab(id: string, keepFocus = false, revealInTree = true): void {
  if (isDiffId(id)) {
    const { staged, path } = diffTabInfo(id)
    void openGitDiffTab(path, staged, keepFocus)
    return
  } else if (isPreviewId(id)) {
    if (isHtmlPreviewId(id)) openHtmlPreview(previewSource(id))
    else openMarkdownPreview(previewSource(id))
  } else openFile(id, keepFocus, revealInTree)
}

els.mdPreview.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.cb-btn[data-act="copy"]')
  if (!btn) return
  const block = btn.closest('.codeblock')
  const idx = Number(block?.getAttribute('data-block') ?? -1)
  const code = previewBlocks[idx]
  if (code == null) return
  void copyText(code).then((ok) => toast(ok ? 'Code copied' : 'Clipboard unavailable', ok ? 'ok' : 'err'))
})

/* The tab strip is a horizontal scroller with no visible scrollbar, and a
   wheel can't scroll it natively in this engine — translate the wheel to
   horizontal scroll instead of doing nothing. */
els.tabs.addEventListener('wheel', (e) => {
  const delta = e.deltaX !== 0 ? e.deltaX : e.deltaY
  if (delta === 0) return
  e.preventDefault()
  els.tabs.scrollLeft += delta
}, { passive: false })

function renderTabs(): void {
  els.tabs.innerHTML = ''
  for (const id of openTabs) {
    const preview = isSpecialId(id)
    const src = preview ? previewSource(id) : id
    const dirty = preview ? false : workspace.isDirty(src)
    const base = src.split('/').pop()!
    const previewLabel = isDiffId(id) ? 'Diff' : isHtmlPreviewId(id) ? 'Browser' : 'Preview'
    const tab = document.createElement('div')
    tab.className = `tab${id === activePath ? ' is-active' : ''}`
    tab.setAttribute('role', 'tab')
    tab.title = isDiffId(id) ? `Diff of ${src}` : preview ? `Rendered view of ${src}` : src
    tab.innerHTML =
      `<span class="tab-ico">${fileIcon(src)}</span>` +
      `<span class="name">${escapeHtml(preview ? `${base} (${previewLabel})` : base)}${dirty ? ' •' : ''}</span>` +
      `<span class="close" role="button" aria-label="Close ${escapeHtml(src)}">` +
      `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4 4l8 8M12 4l-8 8"/></svg></span>`

    tab.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.close')) {
        e.stopPropagation()
        closeTab(id)
        return
      }
      activateTab(id)
    })
    // Right-click opens the tab's actions instead of the browser's page menu.
    tab.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      openTabMenu(id, e.clientX, e.clientY)
    })
    // Middle click closes, like every other tab bar.
    tab.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault()
        closeTab(id)
      }
    })
    els.tabs.appendChild(tab)
  }
  if (activePath && isPreviewId(activePath)) refreshPreviewActive()
  scheduleSaveSession()
}

/* ══════════════════════════════════════════════════════════════
   Tab context menu
   ══════════════════════════════════════════════════════════════ */

type MenuEntry =
  | { sep: true }
  | {
    sep?: false
    label: string
    shortcut?: string
    title?: string
    disabled?: boolean
    run: () => void
  }

// One floating menu serves both the editor tabs and the explorer rows: it opens
// at the pointer, so a second container would only duplicate the dismissal,
// clamping and keyboard code below.
const popupMenu = document.createElement('div')
popupMenu.className = 'popup-menu is-hidden'
popupMenu.setAttribute('role', 'menu')
document.body.appendChild(popupMenu)

/**
 * A file's location on disk. Only the dev-server bridge knows a real root, and
 * a folder picked in the browser never says where it lives, so anything else
 * falls back to the workspace name in front of the relative path.
 */
function absolutePathFor(path: string): string {
  const located = workspace.rootFor(path)
  if (import.meta.env.DEV && located?.root.hostPath) {
    // Absolute host path for the file's root — prefer the real host path.
    return joinPath(located.root.hostPath, located.rel)
  }
  return path
}

/** Normalize a model-emitted file reference to a workspace-relative path,
 *  or null when it cannot name one (absolute path outside the host root). */
function wsRef(raw: string): string | null {
  let p = raw.trim().replace(/^["'`]+|["'`]+$/g, '').replace(/^\.\//, '')
  p = p.replace(/:\d+(:\d+)?$/, '')
  if (p.startsWith('/')) {
    if (!import.meta.env.DEV) return null
    // Absolute path — resolve against each host-backed root.
    for (const root of workspace.roots) {
      if (!root.hostPath) continue
      if (p === root.hostPath) return null
      if (p.startsWith(`${root.hostPath}/`)) {
        return `${root.name}/${p.slice(root.hostPath.length + 1)}`
      }
    }
    return null
  }
  // Plain relative ref — if it already names a root, keep it; otherwise seed it
  // with the primary root (the single-root, unprefixed case).
  const firstSegment = p.split('/')[0]
  if (workspace.roots.some((r) => r.name === firstSegment)) return p
  return workspace.roots[0] ? `${workspace.roots[0].name}/${p}` : p
}

function copyToClipboard(text: string, message: string): void {
  // copyText owns the Clipboard API fallback; the toast only reports how it went.
  void copyText(text).then((ok) => toast(ok ? message : 'Clipboard unavailable', ok ? 'ok' : 'err'))
}

/**
 * Remap every id that pointed at `from` (a file, or a folder prefix) onto
 * `to`: open tabs, the active tab, Monaco models, markdown/HTML preview ids
 * and diff ids. Ids are rebuilt the same way they were created.
 */
function remapPathEverywhere(from: string, to: string): void {
  const remapOne = (p: string): string =>
    p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p
  const remapId = (id: string): string => {
    if (isPreviewId(id)) {
      const src = previewSource(id)
      const next = remapOne(src)
      return next === src ? id : id.slice(0, id.length - src.length) + next
    }
    if (isDiffId(id)) {
      const { staged, path } = diffTabInfo(id)
      const next = remapOne(path)
      return next === path ? id : `${DIFF_PREFIX}${staged ? 's' : 'u'}:${next}`
    }
    return remapOne(id)
  }
  openTabs = openTabs.map(remapId)
  if (activePath) activePath = remapId(activePath)
  for (const [key, model] of [...models]) {
    const next = remapOne(key)
    if (next === key) continue
    models.delete(key)
    models.set(next, model)
  }
  // Force previews to re-render from the renamed source.
  previewRenderedFor = null
  previewRenderedContent = null
}

/** Rename a file or folder via prompt, then re-key everything that referenced it. */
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

/** Close every tab but one — the menu's tab, or all of them when null. */
function closeTabsExcept(keep: string | null): void {
  for (const path of [...openTabs]) if (path !== keep) closeTab(path)
  if (keep && openTabs.includes(keep)) activateTab(keep)
}

function tabMenuEntries(path: string): MenuEntry[] {
  if (isSpecialId(path)) {
    const src = previewSource(path)
    const absolute = absolutePathFor(src)
    return [
      { label: 'Close', shortcut: 'Ctrl+W', run: () => closeTab(path) },
      { label: 'Close Others', disabled: openTabs.length < 2, run: () => closeTabsExcept(path) },
      { label: 'Close All', run: () => closeTabsExcept(null) },
      { sep: true },
      { label: 'Open Source', run: () => openFile(src) },
      { sep: true },
      {
        label: 'Copy Path',
        title: absolute,
        run: () => copyToClipboard(absolute, `Copied ${absolute}`),
      },
    ]
  }
  const absolute = absolutePathFor(path)
  const previewOpen = openTabs.includes(PREVIEW_PREFIX + path)
  return [
    { label: 'Close', shortcut: 'Ctrl+W', run: () => closeTab(path) },
    { label: 'Close Others', disabled: openTabs.length < 2, run: () => closeTabsExcept(path) },
    { label: 'Close All', run: () => closeTabsExcept(null) },
    { sep: true },
    {
      label: 'Save',
      shortcut: 'Ctrl+S',
      disabled: !workspace.isDirty(path),
      run: () => saveFromMenu(path),
    },
    ...(isMarkdownPath(path)
      ? [
        { sep: true } as const,
        {
          label: previewOpen ? 'Show Markdown Preview' : 'Render Markdown',
          title: `Open a rendered view of ${path} in a new tab`,
          run: () => openMarkdownPreview(path),
        },
      ]
      : []),
    ...(isHtmlPath(path)
      ? [
        { sep: true } as const,
        {
          label: 'Show in Browser',
          title: `Render ${path} in a browser preview tab`,
          run: () => openHtmlPreview(path),
        },
      ]
      : []),
    { sep: true },
    {
      label: 'Rename…',
      title: 'Rename this file',
      run: () => renameFromMenu(path),
    },
    {
      label: 'Copy Path',
      title: absolute,
      run: () => copyToClipboard(absolute, `Copied ${absolute}`),
    },
    {
      label: 'Copy Relative Path',
      title: path,
      run: () => copyToClipboard(path, `Copied ${path}`),
    },
    { sep: true },
    {
      label: 'Reveal in Explorer',
      run: () => {
        workspace.reveal(path)
        renderTree()
      },
    },
    { sep: true },
    {
      label: 'Delete File…',
      title: workspace.rootFor(path)?.root.handle ? `Delete ${absolute}` : 'Open a folder to delete files',
      disabled: !workspace.rootFor(path)?.root.handle,
      run: () => deleteFromMenu(path),
    },
  ]
}

function renderMenu(entries: MenuEntry[], label: string): void {
  popupMenu.innerHTML = ''
  popupMenu.setAttribute('aria-label', label)
  for (const entry of entries) {
    if (entry.sep) {
      const sep = document.createElement('div')
      sep.className = 'menu-sep'
      sep.setAttribute('role', 'separator')
      popupMenu.appendChild(sep)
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

function openMenu(entries: MenuEntry[], label: string, x: number, y: number): void {
  renderMenu(entries, label)
  popupMenu.classList.remove('is-hidden')
  // Measure after showing, then keep the whole menu on screen: a tab at the far
  // right, or a click near the bottom edge, must not push it out of view.
  const rect = popupMenu.getBoundingClientRect()
  const left = Math.max(6, Math.min(x, window.innerWidth - rect.width - 6))
  const top = Math.max(6, Math.min(y, window.innerHeight - rect.height - 6))
  popupMenu.style.left = `${left}px`
  popupMenu.style.top = `${top}px`
  popupMenu.querySelector<HTMLButtonElement>('.menu-item:not(:disabled)')?.focus()
}

function hideMenu(): void {
  popupMenu.classList.add('is-hidden')
  // The row highlight only exists while its menu is open.
  document.querySelectorAll('.row.is-ctx').forEach((row) => row.classList.remove('is-ctx'))
}

function menuOpen(): boolean {
  return !popupMenu.classList.contains('is-hidden')
}

function openTabMenu(path: string, x: number, y: number): void {
  openMenu(tabMenuEntries(path), 'Tab actions', x, y)
}

/* ══════════════════════════════════════════════════════════════
   Delete confirmation
   ══════════════════════════════════════════════════════════════ */

/**
 * Prompt for a single line of text. Electron does not implement
 * window.prompt (it returns undefined without showing anything), so the
 * prompt has to be an in-app dialog — same chrome as the confirm dialog.
 * Resolves the trimmed input, or null on cancel.
 */
function showPrompt(title: string, pathText: string, initial: string, confirmLabel: string): Promise<string | null> {
  return new Promise((resolve) => {
    const returnFocus = document.activeElement as HTMLElement | null
    const overlay = document.createElement('div')
    overlay.className = 'overlay'
    overlay.innerHTML =
      '<div class="palette confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="prompt-title">' +
      '<div class="confirm-head" id="prompt-title"></div>' +
      '<div class="confirm-body">' +
      '<code class="confirm-path"></code>' +
      '<input class="confirm-input" type="text" spellcheck="false" autocomplete="off" />' +
      '</div>' +
      '<div class="confirm-foot">' +
      '<button class="mini-btn" type="button" data-answer="no">Cancel</button>' +
      `<button class="mini-btn" type="button" data-answer="yes">${confirmLabel}</button>` +
      '</div>' +
      '</div>'
    overlay.querySelector('.confirm-head')!.textContent = title
    overlay.querySelector('.confirm-path')!.textContent = pathText
    const input = overlay.querySelector<HTMLInputElement>('.confirm-input')!
    input.value = initial
    input.setAttribute('aria-label', title)

    let settled = false
    const finish = (answer: string | null): void => {
      if (settled) return
      settled = true
      overlay.remove()
      returnFocus?.focus()
      resolve(answer)
    }
    const submit = (): void => {
      const value = input.value.trim()
      if (!value) return // keep the dialog open until there is a name
      finish(value)
    }

    overlay.addEventListener('click', (e) => {
      const button = (e.target as HTMLElement).closest<HTMLElement>('[data-answer]')
      if (button) {
        if (button.dataset.answer === 'yes') submit()
        else finish(null)
      } else if (e.target === overlay) finish(null)
    })
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        submit()
      }
    })
    // Escape has to stop here: the app-wide window handler would also see it.
    overlay.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      finish(null)
    })

    document.body.appendChild(overlay)
    input.focus()
    // Select the base name, not the extension — the common case is "same extension, new stem".
    const dot = initial.lastIndexOf('.')
    input.setSelectionRange(0, dot > 0 ? dot : initial.length)
  })
}

/** Generic confirm dialog — same chrome as the delete confirm. */
function confirmAction(title: string, note: string, confirmLabel: string): Promise<boolean> {
  return showConfirm(title, title, note, confirmLabel)
}

function confirmDelete(path: string, onDisk: boolean): Promise<boolean> {
  return showConfirm(
    'Delete this file?',
    path,
    onDisk
      ? 'The file is removed from disk. This cannot be undone.'
      : 'The file leaves this session only — nothing is written to disk.',
    'Delete',
  )
}

function showConfirm(title: string, pathText: string, note: string, confirmLabel: string): Promise<boolean> {
  return new Promise((resolve) => {
    const returnFocus = document.activeElement as HTMLElement | null
    const overlay = document.createElement('div')
    overlay.className = 'overlay'
    overlay.innerHTML =
      '<div class="palette confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title">' +
      '<div class="confirm-head" id="confirm-title"></div>' +
      '<div class="confirm-body">' +
      '<code class="confirm-path"></code>' +
      '<p class="confirm-note"></p>' +
      '</div>' +
      '<div class="confirm-foot">' +
      '<button class="mini-btn" type="button" data-answer="no">Cancel</button>' +
      `<button class="mini-btn is-danger" type="button" data-answer="yes">${confirmLabel}</button>` +
      '</div>' +
      '</div>'
    overlay.querySelector('.confirm-head')!.textContent = title
    overlay.querySelector('.confirm-path')!.textContent = pathText
    overlay.querySelector('.confirm-note')!.textContent = note

    let settled = false
    const finish = (answer: boolean): void => {
      if (settled) return
      settled = true
      overlay.remove()
      returnFocus?.focus()
      resolve(answer)
    }

    overlay.addEventListener('click', (e) => {
      const button = (e.target as HTMLElement).closest<HTMLElement>('[data-answer]')
      if (button) finish(button.dataset.answer === 'yes')
      // A click on the backdrop answers no; a click inside the dialog does not.
      else if (e.target === overlay) finish(false)
    })
    // Escape has to stop here: the app-wide window handler would also see it.
    overlay.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      finish(false)
    })

    document.body.appendChild(overlay)
    overlay.querySelector<HTMLButtonElement>('[data-answer="no"]')?.focus()
  })
}

/** Delete a file from the workspace, on the far side of that confirmation. */
function deleteFromMenu(path: string): void {
  const onDisk = !!workspace.rootFor(path)?.root.handle
  void confirmDelete(path, onDisk).then((confirmed) => {
    if (!confirmed) return
    void workspace.delete(path).then(
      (where) => {
        // The workspace emits on delete, but the tab list is ours to fix: a
        // closed tab also disposes its Monaco model.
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

// This listener sits on document, so it runs before the app-wide handler on
// window: Escape closes the menu alone, and the arrows walk it.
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
  const at = items.indexOf(document.activeElement as HTMLButtonElement)
  const step = e.key === 'ArrowDown' ? 1 : -1
  items[(at + step + items.length) % items.length].focus()
})

/* ══════════════════════════════════════════════════════════════
   Explorer row context menu
   ══════════════════════════════════════════════════════════════ */

/** Save through the same path Ctrl+S uses, then refresh whatever shows state. */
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
  const isOpen = openTabs.includes(node.path)
  return [
    { label: 'Open', run: () => openFile(node.path) },
    { label: 'Close', shortcut: 'Ctrl+W', disabled: !isOpen, run: () => closeTab(node.path) },
    { label: 'Save', shortcut: 'Ctrl+S', disabled: !workspace.isDirty(node.path), run: () => saveFromMenu(node.path) },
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

function openTreeMenu(path: string, kind: 'dir' | 'file', x: number, y: number): void {
  openMenu(treeMenuEntries({ path, kind }), kind === 'dir' ? 'Folder actions' : 'File actions', x, y)
}

/* ══════════════════════════════════════════════════════════════
   Explorer tree
   ══════════════════════════════════════════════════════════════ */

function renderTree(): void {
  els.tree.innerHTML = ''
  const rootTrees = workspace.treeRoots()

  // Right-clicking a row selects it the way VS Code does, so it is obvious
  // which row the menu belongs to. hideMenu() clears the highlight.
  const markRow = (row: HTMLElement): void => {
    els.tree.querySelectorAll('.row.is-ctx').forEach((r) => r.classList.remove('is-ctx'))
    row.classList.add('is-ctx')
  }

  // The keyboard route to the same menu: Shift+F10 or the ContextMenu key,
  // positioned under the focused row instead of at a pointer.
  const menuKey = (e: KeyboardEvent, row: HTMLElement, path: string, kind: 'dir' | 'file'): boolean => {
    if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return false
    e.preventDefault()
    markRow(row)
    const rect = row.getBoundingClientRect()
    openTreeMenu(path, kind, rect.left + 18, rect.bottom - 2)
    return true
  }

  const build = (list: TreeNode[], depth: number, container: HTMLElement): void => {
    for (const node of list) {
      const row = document.createElement('div')
      row.className = 'row'
      row.style.paddingLeft = `${6 + depth * 12}px`
      row.style.setProperty('--d', String(depth))
      if (depth > 0) row.classList.add('guides')
      row.setAttribute('role', 'treeitem')
      row.tabIndex = 0
      row.title = node.path

      if (node.kind === 'dir') {
        const collapsed = workspace.isCollapsed(node.path)
        row.classList.toggle('is-open', !collapsed)
        row.innerHTML =
          `<span class="twisty"><svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6 4l4 4-4 4"/></svg></span>` +
          `<span class="ico">${folderIcon(!collapsed)}</span>` +
          `<span class="name">${escapeHtml(node.name)}</span>`
        row.addEventListener('click', () => workspace.toggleDir(node.path))
        row.addEventListener('keydown', (e) => {
          if (menuKey(e, row, node.path, 'dir')) return
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            workspace.toggleDir(node.path)
          }
        })
        row.addEventListener('contextmenu', (e) => {
          e.preventDefault()
          markRow(row)
          openTreeMenu(node.path, 'dir', e.clientX, e.clientY)
        })
        container.appendChild(row)
        if (!collapsed) build(node.children, depth + 1, container)
      } else {
        const file = workspace.get(node.path)
        if (node.path === activePath) row.classList.add('is-active')
        row.innerHTML =
          `<span class="twisty"></span>` +
          `<span class="ico">${fileIcon(node.name)}</span>` +
          `<span class="name">${escapeHtml(node.name)}</span>` +
          (workspace.isDirty(node.path) ? '<span class="dirty"></span>' : '')
        if (file?.binary) row.style.opacity = '0.55'
        row.addEventListener('click', () => openFile(node.path))
        row.addEventListener('keydown', (e) => {
          if (menuKey(e, row, node.path, 'file')) return
          if (e.key === 'Enter') {
            e.preventDefault()
            openFile(node.path)
          }
        })
        row.addEventListener('contextmenu', (e) => {
          e.preventDefault()
          markRow(row)
          openTreeMenu(node.path, 'file', e.clientX, e.clientY)
        })
        container.appendChild(row)
      }
    }
  }

  // Each root is a row of its own, above its contents — one per folder in the
  // workspace. Its twisty folds the folder's subtree away.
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
    els.tree.appendChild(rootRow)

    if (!collapsed) {
      if (rootNode.children.length) {
        build(rootNode.children, 1, els.tree)
      } else {
        const hint = document.createElement('div')
        hint.className = 'row'
        hint.style.color = 'var(--fg-dim)'
        hint.textContent = 'No files'
        els.tree.appendChild(hint)
      }
    }
  }

  if (!rootTrees.length) {
    const hint = document.createElement('div')
    hint.className = 'row'
    hint.style.color = 'var(--fg-dim)'
    hint.textContent = 'No files — open a folder.'
    els.tree.appendChild(hint)
  }

  els.wsName.textContent = workspace.displayName
  updateWindowTitle()
  // A single open root folder names the view, VS Code-style; the blank
  // window keeps the generic "Explorer" label.
  if (els.explorerTitle) {
    const single = workspace.roots.length === 1
    els.explorerTitle.textContent = single ? `/${workspace.rootName}` : 'Explorer'
    els.explorerTitle.classList.toggle('is-path', single)
    els.explorerTitle.title = single ? `/${workspace.rootName}` : ''
  }
  syncBranchLabel()
}

/* ══════════════════════════════════════════════════════════════
   Search view
   ══════════════════════════════════════════════════════════════ */

let searchTimer: number | undefined
const rerunSearchDebounced = () => {
  window.clearTimeout(searchTimer)
  searchTimer = window.setTimeout(runSearch, 160)
}

/* ── Search history ───────────────────────────────────────────
   ArrowUp/ArrowDown in the search input walk the previous searches
   (localStorage, most-recent-first, capped at 50). Enter commits the
   current query into the history. */
const SEARCH_HISTORY_KEY = 'codechat.searchHistory.v1'
const SEARCH_HISTORY_MAX = 50

function loadSearchHistory(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) ?? '[]') as unknown
    if (!Array.isArray(raw)) return []
    return raw.filter((q): q is string => typeof q === 'string' && q.trim().length > 0).slice(0, SEARCH_HISTORY_MAX)
  } catch {
    return []
  }
}

function pushSearchHistory(query: string): void {
  const q = query.trim()
  if (!q) return
  const next = [q, ...loadSearchHistory().filter((x) => x !== q)].slice(0, SEARCH_HISTORY_MAX)
  localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next))
}

let historyIndex = -1
let historyDraft = ''

const restoreCursor = (input: HTMLInputElement): void => {
  const len = input.value.length
  input.setSelectionRange(len, len)
}

els.searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    pushSearchHistory(els.searchInput.value)
    historyIndex = -1
    historyDraft = ''
    return
  }
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
  const history = loadSearchHistory()
  if (!history.length) return
  e.preventDefault()
  if (e.key === 'ArrowUp') {
    if (historyIndex === -1) {
      historyDraft = els.searchInput.value
      historyIndex = 0
    } else if (historyIndex < history.length - 1) {
      historyIndex++
    }
  } else {
    if (historyIndex === -1) return
    if (historyIndex <= 0) {
      historyIndex = -1
      els.searchInput.value = historyDraft
      historyDraft = ''
      restoreCursor(els.searchInput)
      rerunSearchDebounced()
      return
    }
    historyIndex--
  }
  els.searchInput.value = history[historyIndex]
  restoreCursor(els.searchInput)
  rerunSearchDebounced()
})

els.searchInput.addEventListener('input', () => {
  historyIndex = -1
  historyDraft = ''
})
els.searchInput.addEventListener('input', rerunSearchDebounced)
els.replaceInput.addEventListener('input', rerunSearchDebounced)

/* In-field toggles mutate searchOpts and rerun; the replace-preview and the
   result counts both ride the same regex builder, so one re-run covers them. */
for (const [id, key] of [
  ['search-case', 'caseSensitive'],
  ['search-word', 'wholeWord'],
  ['search-regex', 'regex'],
  ['replace-preserve', 'preserveCase'],
] as const) {
  document.getElementById(id)?.addEventListener('click', (e) => {
    const btn = e.currentTarget as HTMLButtonElement
    searchOpts[key] = !searchOpts[key]
    btn.classList.toggle('is-active', searchOpts[key])
    btn.setAttribute('aria-pressed', String(searchOpts[key]))
    runSearch()
  })
}
document.getElementById('search-replace-toggle')?.addEventListener('click', (e) => {
  const collapsed = els.searchBox.classList.toggle('replace-collapsed')
    ; (e.currentTarget as HTMLButtonElement).setAttribute('aria-expanded', String(!collapsed))
})
document.getElementById('replace-all-btn')?.addEventListener('click', () => doReplace())

/* Zed-style project search: in-field case / word / regex toggles, a replace
   row with a live preview (the match struck out in red, the replacement
   inserted in teal), a "N results in M files - Open in editor" summary and a
   per-file match pill on the group header. Rows show the raw line with no
   gutter — the window is sized to the panel instead. 7.3px is the 12px mono
   advance. */
/* Row indent + gaps + the always-reserved replace affordance (when the
   replace preview is live) — the window is the panel width minus this. */
const SNIPPET_PX_PER_CHAR = 7.3
/* Default row: 12px indent + 4px right padding + 4px gap, plus safe margin. */
const SNIPPET_CHROME_PX = 20
/* Replace preview adds a 20px hover-only button and its 4px gap. */
const SNIPPET_CHROME_PX_REPLACE = 44

/* Toggle state lives for the session; both inputs rerun the search (the
   replace preview rides the same pass). */
const searchOpts: SearchOptions = { caseSensitive: false, wholeWord: false, regex: false, preserveCase: false }

function snippetChars(replaceActive: boolean): number {
  const width = els.searchResults.clientWidth || 240
  const chrome = replaceActive ? SNIPPET_CHROME_PX_REPLACE : SNIPPET_CHROME_PX
  return Math.max(12, Math.floor((width - chrome) / SNIPPET_PX_PER_CHAR))
}

/** Context kept before the match: about a third of the window, so the match
 *  sits inside the visible text rather than at its right edge. */
function snippetLead(chars: number): number {
  return Math.min(24, Math.max(4, Math.round(chars / 3)))
}

interface Segment { text: string; kind: 'plain' | 'match' | 'ins' }

/** Split `line` into plain/match segments. When `replacement` is non-null an
 *  `ins` segment (the expanded, optionally case-preserving replacement) is
 *  inserted after each match — the preview shows the line as it will read. */
function decorateLine(line: string, re: RegExp, replacement: string | null): Segment[] {
  const segs: Segment[] = []
  let last = 0
  re.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(line)) !== null) {
    if (m.index > last) segs.push({ text: line.slice(last, m.index), kind: 'plain' })
    segs.push({ text: m[0], kind: 'match' })
    if (replacement !== null) {
      let expanded = replacement
      if (searchOpts.regex) expanded = expandReplacement(replacement, m[0], m.index, line, m.slice(1), m.groups)
      if (searchOpts.preserveCase) expanded = adjustCase(m[0], expanded)
      if (expanded) segs.push({ text: expanded, kind: 'ins' })
    }
    last = m.index + m[0].length
    if (m[0].length === 0) re.lastIndex++
  }
  if (last < line.length) segs.push({ text: line.slice(last), kind: 'plain' })
  return segs
}

/** Render segments clipped to [start, end). A match is drawn only when it
 *  fits the window whole; an insertion is clipped like plain text but dropped
 *  when its own match was dropped. */
function renderSegments(segs: Segment[], start: number, end: number, replaceActive: boolean): string {
  let out = ''
  let pos = 0
  let dropIns = false
  for (const seg of segs) {
    const segEnd = pos + seg.text.length
    if (seg.kind === 'ins') {
      if (!dropIns) {
        const a = Math.max(pos, start)
        const b = Math.min(segEnd, end)
        if (a < b) out += `<mark class="search-ins">${escapeHtml(seg.text.slice(a - pos, b - pos))}</mark>`
      }
      dropIns = false
      pos = segEnd
      continue
    }
    if (seg.kind === 'match') {
      if (pos >= start && segEnd <= end) {
        out += replaceActive
          ? `<mark class="search-del">${escapeHtml(seg.text)}</mark>`
          : `<mark>${escapeHtml(seg.text)}</mark>`
        dropIns = false
      } else {
        dropIns = true // the match fell outside the window — drop its replacement too
      }
      pos = segEnd
      continue
    }
    const a = Math.max(pos, start)
    const b = Math.min(segEnd, end)
    if (a < b) out += escapeHtml(seg.text.slice(a - pos, b - pos))
    pos = segEnd
  }
  return out
}

/** One result line: the line's own text, slid so the match is visible, with a
 *  leading `…` when the start of the line was dropped and a trailing `...`
 *  when the tail was cut. */
function snippetHtml(hit: SearchHit, re: RegExp, replacement: string | null, chars: number): string {
  const full = hit.text.replace(/\r$/, '')
  const lead = full.length - full.trimStart().length
  /* Reserve three columns for the trailing `...` marker so the marker itself
     never spills into CSS clipping. */
  const windowChars = Math.max(8, chars - 3)
  const want = Math.min(hit.col - snippetLead(windowChars), Math.max(lead, full.length - windowChars))
  let start = Math.max(lead, want)
  /* Snap the cut back to a word boundary so a snippet never opens mid-word.
     With no space to land on, a cut this close to the line start is not worth
     keeping: show the line from its first character instead. */
  if (start > lead) {
    const back = full.lastIndexOf(' ', start)
    if (back >= lead && start - back <= 24) start = back + 1
    else if (start - lead <= 24) start = lead
  }
  let end = start + windowChars
  /* The row's own match must be on screen. When the window ends inside it,
     slide the window right so the match ends at the right edge (its start
     still shows if the needle is wider than the window). */
  const firstEnd = hit.col + hit.matchLen
  if (firstEnd > end) {
    start = Math.max(lead, Math.min(hit.col, firstEnd - windowChars))
    end = start + windowChars
  }
  const segs = decorateLine(full, re, replacement)
  const showLead = start > lead
  let visibleEnd = end
  if (showLead && visibleEnd > start) visibleEnd -= 1 // the leading `…` costs a column
  const truncated = visibleEnd < full.length
  return (showLead ? '…' : '') + renderSegments(segs, start, visibleEnd, replacement !== null) + (truncated ? '...' : '')
}

const TWISTY =
  '<span class="twisty"><svg width="10" height="10" viewBox="0 0 16 16" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6"><path d="M6 4l4 4-4 4"/></svg></span>'

/* Inline icon for the per-file / per-match replace affordances — an arrow
   into a bracket, the same single-step replace glyph both surfaces use. */
const REPLACE_ICON =
  '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" ' +
  'stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M2 5h8M7 2.5 10 5l-3 2.5"/><path d="M2 11h12"/></svg>'

function runSearch(): void {
  const needle = els.searchInput.value.trim()
  els.searchResults.innerHTML = ''
  const summary = els.searchSummary
  summary.innerHTML = ''
  if (!needle) return

  const re = searchRegex(needle, searchOpts)
  if (!re) {
    summary.innerHTML = '<span class="search-summary-text is-error">Invalid regular expression</span>'
    return
  }

  const hits = workspace.search(needle, 500, searchOpts)
  if (!hits.length) {
    summary.innerHTML = '<span class="search-summary-text">No matches</span>'
    return
  }

  const replacement = els.replaceInput.value === '' ? null : els.replaceInput.value
  const chars = snippetChars(replacement !== null)
  const grouped = new Map<string, SearchHit[]>()
  let total = 0
  for (const hit of hits) {
    total += hit.matches
    const list = grouped.get(hit.path) ?? []
    list.push(hit)
    grouped.set(hit.path, list)
  }
  const firstHit = grouped.values().next().value![0]

  summary.innerHTML =
    `<span class="search-summary-text">${total} result${total === 1 ? '' : 's'} in ${grouped.size} file${grouped.size === 1 ? '' : 's'}` +
    `<span class="search-summary-sep"> - </span>` +
    `<button class="search-open-editor" type="button">Open in editor</button></span>`
  summary.querySelector('.search-open-editor')?.addEventListener('click', () => revealHit(firstHit))

  for (const [path, list] of grouped) {
    const name = path.slice(path.lastIndexOf('/') + 1)
    const fileMatches = list.reduce((n, h) => n + h.matches, 0)

    const group = document.createElement('div')
    group.className = 'search-group'

    const head = document.createElement('div')
    head.className = 'search-file'
    head.title = path
    head.setAttribute('role', 'treeitem')
    head.setAttribute('aria-expanded', 'true')
    head.innerHTML =
      TWISTY +
      `<span class="ico">${fileIcon(name)}</span>` +
      `<span class="fname">${escapeHtml(name)}</span>` +
      `<button class="search-file-replace" title="Replace in ${escapeHtml(name)}" aria-label="Replace in file">${REPLACE_ICON}</button>` +
      `<span class="count">${fileMatches}</span>`

    const body = document.createElement('div')
    body.className = 'search-lines'
    for (const hit of list) {
      const row = document.createElement('div')
      row.className = 'search-match'
      row.title = `${name}:${hit.line}`
      row.innerHTML =
        `<span class="snip">${snippetHtml(hit, re, replacement, chars)}</span>` +
        (replacement !== null
          ? `<button class="search-row-replace" title="Replace" aria-label="Replace match">${REPLACE_ICON}</button>`
          : '')
      row.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest('.search-row-replace')
        if (btn) replaceOne(hit)
        else revealHit(hit)
      })
      body.appendChild(row)
    }

    head.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.search-file-replace')) { doReplace(path); return }
      const folded = group.classList.toggle('is-collapsed')
      head.setAttribute('aria-expanded', String(!folded))
    })

    group.append(head, body)
    els.searchResults.appendChild(group)
  }
}

/* Replace, one match / one file / everywhere. Every path funnels through
   applyAgentEdit — open models get an undoable edit, background files change
   in memory, nothing hits disk until Ctrl+S. */
function replaceOne(hit: SearchHit): void {
  const file = workspace.get(hit.path)
  if (!file) return
  const re = searchRegex(els.searchInput.value, searchOpts)
  if (!re) return
  const lines = file.content.split('\n')
  const line = lines[hit.line - 1]
  re.lastIndex = 0
  const m = re.exec(line)
  if (!m) return
  let expanded = els.replaceInput.value
  if (searchOpts.regex) expanded = expandReplacement(expanded, m[0], m.index, line, m.slice(1), m.groups)
  if (searchOpts.preserveCase) expanded = adjustCase(m[0], expanded)
  lines[hit.line - 1] = line.slice(0, m.index) + expanded + line.slice(m.index + m[0].length)
  applyAgentEdit(hit.path, lines.join('\n'))
  runSearch()
}

function doReplace(scopePath?: string): void {
  const needle = els.searchInput.value.trim()
  if (!needle) return
  const replacement = els.replaceInput.value
  const touched: string[] = []
  const { count } = workspace.replaceAll(needle, replacement, searchOpts, scopePath, (path, next) => {
    applyAgentEdit(path, next)
    touched.push(path)
  })
  if (count === 0) {
    toast('No matches to replace', 'info', 2000)
    return
  }
  toast(
    `Replaced ${count} ${count === 1 ? 'match' : 'matches'} in ${touched.length} ${touched.length === 1 ? 'file' : 'files'} (unsaved — Ctrl+S)`,
    'info',
    3500,
  )
  runSearch()
}

function revealHit(hit: SearchHit): void {
  openFile(hit.path)
  setTimeout(() => {
    editor.revealLineInCenter(hit.line)
    const col = hit.col + 1
    editor.setSelection({
      startLineNumber: hit.line,
      startColumn: col,
      endLineNumber: hit.line,
      endColumn: col + Math.max(hit.matchLen, 1),
    })
    editor.focus()
  }, 30)
}

/* ══════════════════════════════════════════════════════════════
   Quick open (Ctrl+P)
   ══════════════════════════════════════════════════════════════ */

interface QuickItem {
  path: string
  label: string
  dir: string
}

let quickItems: QuickItem[] = []
let quickSel = 0
let quickFiltered: QuickItem[] = []
/** Dotfiles and dot-folders stay out of quick open until the toggle is on. */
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
  els.quickOpen.classList.remove('is-hidden')
  els.quickInput.value = ''
  filterQuick('')
  els.quickInput.focus()
}

function closeQuickOpen(): void {
  els.quickOpen.classList.add('is-hidden')
}

/** Subsequence match, VS Code style. */
function fuzzyScore(query: string, target: string): number {
  if (!query) return 0
  const q = query.toLowerCase()
  const t = target.toLowerCase()
  let qi = 0
  let score = 0
  let streak = 0
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      qi++
      streak++
      score += streak * 2 + (ti === 0 || t[ti - 1] === '/' ? 6 : 0)
    } else {
      streak = 0
    }
  }
  return qi === q.length ? score - t.length * 0.05 : -1
}

function filterQuick(query: string): void {
  const scored = quickItems
    .map((item) => ({ item, score: fuzzyScore(query, item.path) }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 60)
  quickFiltered = scored.map((s) => s.item)
  quickSel = 0
  renderQuickList()
}

function renderQuickList(): void {
  els.quickList.innerHTML = ''
  if (!quickFiltered.length) {
    els.quickList.innerHTML = '<div class="palette-item muted">No matching files</div>'
    return
  }
  quickFiltered.forEach((item, i) => {
    const row = document.createElement('div')
    row.className = `palette-item${i === quickSel ? ' is-sel' : ''}`
    row.setAttribute('role', 'option')
    row.innerHTML = `${fileIcon(item.label)}<span>${escapeHtml(item.label)}</span><span class="p-dir">${escapeHtml(item.dir)}</span>`
    row.addEventListener('click', () => {
      closeQuickOpen()
      openFile(item.path)
    })
    els.quickList.appendChild(row)
  })
}

els.quickHiddenToggle.addEventListener('click', () => {
  quickShowHidden = !quickShowHidden
  els.quickHiddenToggle.setAttribute('aria-pressed', String(quickShowHidden))
  quickItems = collectQuickItems()
  filterQuick(els.quickInput.value)
  els.quickInput.focus()
})

els.quickInput.addEventListener('input', () => filterQuick(els.quickInput.value))
els.quickInput.addEventListener('keydown', (e) => {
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

// Close on overlay click only when the whole gesture starts and ends on the
// overlay itself — clicking inside the modal and releasing over the overlay
// must not dismiss it.
let overlayDownOnOverlay = false
els.quickOpen.addEventListener('mousedown', (e) => {
  overlayDownOnOverlay = e.target === els.quickOpen
})
els.quickOpen.addEventListener('mouseup', (e) => {
  if (e.target === els.quickOpen && overlayDownOnOverlay) closeQuickOpen()
  overlayDownOnOverlay = false
})

/* ══════════════════════════════════════════════════════════════
   Chat panel wiring
   ══════════════════════════════════════════════════════════════ */

let chat: ChatPanel | null = null

function chatContext() {
  const path = currentModelPath()
  const previewing = !!activePath && isSpecialId(activePath)
  const file = path ? workspace.get(path) : undefined
  const model = previewing ? null : editor.getModel()
  const sel = model ? editor.getSelection() : null
  return {
    path,
    language: path ? languageFor(path) : 'plaintext',
    content: file?.content ?? model?.getValue() ?? '',
    selection: model && sel && !sel.isEmpty() ? model.getValueInRange(sel) : '',
    selectionLines:
      model && sel && !sel.isEmpty()
        ? { start: sel.startLineNumber, end: sel.endLineNumber }
        : null,
  }
}

/* ── Agent tools ─────────────────────────────────────────────
   Everything tool-related lives in ./tools; this binds it to the workspace,
   the open models and the editor so writes ride the same undo/save path as
   the user's own edits. */
const { applyAgentEdit, agentHost } = createAgentTools({ workspace, models, editor, scheduleAutoSave })

/** The gear opens the settings page in the editor area, like VS Code. */
function openSettings(): void {
  settingsJson?.close()
  closeDrawers()
  settingsPage.open()
  settingsPage.refresh()
  syncSettingsButton()
}

/** settings.json takes over the same editor area, so only one of them shows. */
function openSettingsJson(): void {
  closeSettings()
  closeDrawers()
  settingsJson?.open()
}

function closeSettings(): void {
  settingsPage.close()
  syncSettingsButton()
}

/** The gear is a toggle too, so it has to show whether the page is up. */
function syncSettingsButton(): void {
  els.btnSettings.classList.toggle('is-active', settingsPage.isOpen)
  els.btnSettings.setAttribute('aria-pressed', String(settingsPage.isOpen))
  els.btnSettings.title = settingsPage.isOpen
    ? 'Close settings (Esc)'
    : 'Settings (Ctrl+,)'
}

/* ── Model selection ─────────────────────────────────────────
   Two triggers, one picker: the chat header badge and the `codechat.model`
   row in Settings. Both commit through `setSetting`, so the header, the
   settings row and the outgoing request can never disagree about the model. */

let chatPicker: ReturnType<typeof createModelPicker> | null = null
let settingsModelPicker: ReturnType<typeof createModelPicker> | null = null
/* Built with the settings surfaces below, but every settings write has to be
   able to reach it — `saveUi` is the single choke point those writes pass. */
let settingsJson: ReturnType<typeof createSettingsJsonView> | null = null
let applyingSettingsJson = false

/**
 * One model, two triggers: after any change the header badge, the settings
 * row label and both open pickers re-read the store. `applySetting` calls
 * this, so it covers every route in — a picker, the reset arrow, storage.
 */
function syncModelSurfaces(): void {
  settingsPage.refresh()
  chatPicker?.sync()
  settingsModelPicker?.sync()
}

/** The picker talks to the settings store, never to `settings` directly. */
function modelPickerDeps(): ModelPickerDeps {
  return {
    get: () => settings.model,
    set: (id: string) => {
      const def = settingById('codechat.model')
      if (def) setSetting(def, id)
    },
    toasts: (message: string) => toast(message, 'ok'),
  }
}

// Chat loads on demand so its module graph stays out of the boot
// path; every use below guards on `chat` being ready.
void import('./chats').then(({ createChatPanel }) => {
  chat = createChatPanel({
    getContext: chatContext,
    getConfig: () => ({
      model: settings.model,
      reasoning: settings.reasoning,
      agent: true, // the composer no longer carries an agent toggle; agent mode is always on
      numCtx: coreNumber('codechat.numCtx', 0),
      maxContextChars: coreNumber('codechat.maxContextChars', 24000),
    }),
    runAgentTool: (name: string, argsJson: string) => runAgentTool(agentHost, name, argsJson),
    fileExists: (p: string) => {
      const n = wsRef(p)
      return n !== null && workspace.get(n) !== undefined
    },
    openFile: (p: string, line?: number) => {
      const n = wsRef(p)
      if (!n) return
      openFile(n)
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
   Layout: view switching, chat toggle, resizer
   ══════════════════════════════════════════════════════════════ */

type ViewName = 'explorer' | 'search' | 'scm'

function setView(view: ViewName): void {
  for (const panel of document.querySelectorAll<HTMLElement>('[data-view-panel]')) {
    panel.classList.toggle('is-hidden', panel.dataset.viewPanel !== view)
  }
  for (const btn of document.querySelectorAll<HTMLElement>('.act-btn[data-view]')) {
    btn.classList.toggle('is-active', btn.dataset.view === view)
  }
  // Switching to Search should put the caret in the field, so the icon click is
  // one step instead of two. Other views leave focus alone.
  if (view === 'search') focusSearchField()
}

/**
 * Focus the workspace search field. On a narrow screen the drawer stays
 * `visibility: hidden` until its 0.2s open transition ends, and a focus taken
 * while it is hidden is silently dropped, so retry on rAF until it sticks.
 * On desktop the first call lands and the loop never starts.
 */
function focusSearchField(): void {
  const input = els.searchInput
  input.focus()
  let frames = 0
  const retry = (): void => {
    if (document.activeElement === input) return
    input.focus()
    if (document.activeElement !== input && ++frames < 24) requestAnimationFrame(retry)
  }
  requestAnimationFrame(retry)
}

/* ══════════════════════════════════════════════════════════════
   Layout — fixed columns on desktop, overlay drawers on narrow screens
   ══════════════════════════════════════════════════════════════ */

const narrow = window.matchMedia('(max-width: 900px)')
const isNarrow = (): boolean => narrow.matches

function relayout(): void {
  requestAnimationFrame(() => editor.layout())
}

function syncScrim(): void {
  const open =
    els.body.classList.contains('sidebar-open') || els.body.classList.contains('chat-open')
  els.scrim.hidden = !open
}

function syncChatButton(): void {
  const on = isNarrow() ? els.body.classList.contains('chat-open') : !ui.chatCollapsed
  els.btnToggleRight.classList.toggle('is-on', on)
}

/** Slide the sidebar in over the editor. No-op on desktop. */
function setSidebarOpen(open: boolean): void {
  if (!isNarrow()) return
  els.body.classList.toggle('sidebar-open', open)
  if (open) els.body.classList.remove('chat-open')
  syncScrim()
  syncChatButton()
  relayout()
}

/** Slide the chat panel in over the editor. No-op on desktop. */
function setChatOpen(open: boolean): void {
  if (!isNarrow()) return
  els.body.classList.toggle('chat-open', open)
  if (open) els.body.classList.remove('sidebar-open')
  syncScrim()
  syncChatButton()
  relayout()
}

function closeDrawers(): void {
  if (!els.body.classList.contains('sidebar-open') && !els.body.classList.contains('chat-open')) {
    return
  }
  els.body.classList.remove('sidebar-open', 'chat-open')
  syncScrim()
  syncChatButton()
  relayout()
}

function setChatCollapsed(collapsed: boolean): void {
  ui.chatCollapsed = collapsed
  els.body.classList.toggle('chat-collapsed', collapsed)
  // The attribute is what the pre-paint rules in index.html read; without this
  // a reopen would paint collapsed for a frame on the next load.
  document.documentElement.toggleAttribute('data-chat-collapsed', collapsed)
  saveUi(ui)
  syncChatButton()
  relayout()
}

/**
 * Collapse the side bar to nothing. On narrow screens the side bar is a drawer
 * instead, so the flag is remembered but not applied — and the CSS keeps its
 * own override there, because a `.body.sidebar-collapsed` rule would otherwise
 * out-specify the media query's two-column grid.
 */
function setSidebarCollapsed(collapsed: boolean): void {
  ui.sidebarCollapsed = collapsed
  els.body.classList.toggle('sidebar-collapsed', collapsed && !isNarrow())
  // Derived from the class rather than the argument: a narrow screen ignores
  // the collapse, and the pre-paint rules must ignore it too.
  document.documentElement.toggleAttribute(
    'data-sidebar-collapsed',
    els.body.classList.contains('sidebar-collapsed'),
  )
  saveUi(ui)
  relayout()
}

const isSidebarCollapsed = (): boolean =>
  !isNarrow() && els.body.classList.contains('sidebar-collapsed')

/** The one way to toggle the AI panel, whatever the screen size. */
function toggleChatPanel(): void {
  if (isNarrow()) {
    const open = !els.body.classList.contains('chat-open')
    setChatOpen(open)
    if (open) chat?.focus()
    return
  }
  setChatCollapsed(!ui.chatCollapsed)
}

const THEME_TITLE: Record<ThemeName, string> = {
  dark: 'Switch to light theme (Ctrl+Alt+T)',
  light: 'Switch to dark theme (Ctrl+Alt+T)',
}

function syncThemeButton(): void {
  els.btnTheme.title = THEME_TITLE[ui.theme]
  els.btnTheme.setAttribute('aria-label', THEME_TITLE[ui.theme])
}

/** Swap between One Dark Pro and One Dark Pro Light. */
function toggleTheme(): void {
  ui.theme = ui.theme === 'dark' ? 'light' : 'dark'
  document.documentElement.dataset.theme = ui.theme
  setMonacoTheme(ui.theme)
  syncThemeButton()
  saveUi(ui)
}

function applyUi(): void {
  document.documentElement.style.setProperty('--chat-w', `${ui.chatWidth}px`)
  document.documentElement.style.setProperty('--sidebar-w', `${ui.sidebarWidth}px`)
  document.documentElement.dataset.theme = ui.theme
  setMonacoTheme(ui.theme)
  syncThemeButton()
  setChatCollapsed(ui.chatCollapsed)
  setSidebarCollapsed(ui.sidebarCollapsed)
  syncScrim()
}

/* Activity bar. Clicking a view's button shows that view, switches to it, or —
   if it is already the one showing — closes the side bar, the way VS Code does.
   The active button stays marked while collapsed, so you can see what will come
   back, and pressing it again re-opens the side bar. */
for (const btn of document.querySelectorAll<HTMLElement>('.act-btn[data-view]')) {
  btn.addEventListener('click', () => {
    const view = btn.dataset.view as ViewName
    if (isNarrow()) {
      // Tapping the view that is already showing closes the drawer again.
      if (els.body.classList.contains('sidebar-open') && btn.classList.contains('is-active')) {
        closeDrawers()
        return
      }
      setView(view)
      setSidebarOpen(true)
      // The drawer is off-canvas until it opens, so a focus taken in setView
      // lands on a hidden field and is dropped. Take it again now it is shown.
      if (view === 'search') focusSearchField()
      return
    }
    if (btn.classList.contains('is-active') && !isSidebarCollapsed()) {
      setSidebarCollapsed(true)
      return
    }
    setView(view)
    setSidebarCollapsed(false)
  })
}

els.btnToggleRight.addEventListener('click', toggleChatPanel)
document.getElementById('btn-chat-close')?.addEventListener('click', () => {
  if (isNarrow()) closeDrawers()
  else setChatCollapsed(true)
})
els.sbAi.addEventListener('click', () => {
  if (isNarrow()) {
    const open = !els.body.classList.contains('chat-open')
    setChatOpen(open)
    if (open) chat?.focus()
    return
  }
  if (ui.chatCollapsed) setChatCollapsed(false)
  else chat?.focus()
})

els.scrim.addEventListener('click', closeDrawers)

// Crossing the breakpoint must never leave a drawer stuck open, and the side
// bar's collapsed flag only applies on desktop.
narrow.addEventListener('change', () => {
  closeDrawers()
  setSidebarCollapsed(ui.sidebarCollapsed)
  relayout()
})

/* Monaco rebuilds the minimap canvas on every layout, so a drag that re-lays the
   editor many times a second paints the map blank on each step — it flashes
   instead of sliding. Hold a frozen copy of the last map over the canvas while
   the divider is held; it comes off on release and the live map takes over. */
function freezeMinimap(): () => void {
  const canvas = els.editorHost.querySelector<HTMLCanvasElement>('.minimap canvas')
  if (!canvas || !canvas.width || !canvas.height || !canvas.parentElement) return () => { }
  const freeze = document.createElement('div')
  freeze.className = 'minimap-freeze'
  freeze.style.backgroundImage = `url(${canvas.toDataURL()})`
  canvas.parentElement.appendChild(freeze)
  return () => freeze.remove()
}

/* Resizers — one pointer-capture drag loop per divider. `onStart` fires on
   grab (where a drag records the width it began from), `onResize` gets every
   move while the drag is live; `onDone` fires once on release, which is where a
   new width is persisted. */
function installResizer(
  el: HTMLElement,
  onResize: (e: PointerEvent) => void,
  onDone: () => void,
  onStart?: () => void,
): void {
  let dragging = false
  let thaw = (): void => { }
  el.addEventListener('pointerdown', (e) => {
    dragging = true
    el.classList.add('is-dragging')
    el.setPointerCapture(e.pointerId)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    thaw = freezeMinimap()
    onStart?.()
  })
  el.addEventListener('pointermove', (e) => {
    if (!dragging) return
    onResize(e)
  })
  const endDrag = (e: PointerEvent) => {
    if (!dragging) return
    dragging = false
    el.classList.remove('is-dragging')
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    try {
      el.releasePointerCapture(e.pointerId)
    } catch {
      /* already released */
    }
    onDone()
    thaw()
    thaw = (): void => { }
  }
  el.addEventListener('pointerup', endDrag)
  el.addEventListener('pointercancel', endDrag)
}

/* Panel widths. The floors match the Settings rows (`workbench.sideBarWidth`);
   each panel also has a *close* threshold below its floor, so a drag that runs
   on past the minimum shuts the panel instead of only stopping at it — the
   divider closes a panel the same way the activity bar's own button does. The
   gap between floor and threshold is the snap zone: the panel stops shrinking,
   and a little further on it gives up. Dragging back out of the zone reopens
   the panel at its floor, so a mis-drag is undoable without letting go. */
const SIDEBAR_MIN_W = 160
const SIDEBAR_MAX_W = 500
const SIDEBAR_CLOSE_W = 110
const CHAT_MIN_W = 280
const CHAT_MAX_W = 760
const CHAT_CLOSE_W = 200

/* The width a drag started from, so a drag that ends by closing the panel can
   put the panel's remembered width back — the panel then reopens where it was,
   not squashed to its floor, exactly as the Ctrl+B toggle does. */
let sidebarW0 = ui.sidebarWidth
let chatW0 = ui.chatWidth

/* Chat panel: measured from the right edge, so it grows leftwards. */
installResizer(
  els.chatResizer,
  (e) => {
    const rect = els.body.getBoundingClientRect()
    const raw = rect.right - e.clientX
    if (raw < CHAT_CLOSE_W) {
      if (!ui.chatCollapsed) setChatCollapsed(true)
      return
    }
    if (ui.chatCollapsed) setChatCollapsed(false)
    const width = Math.min(Math.max(raw, CHAT_MIN_W), Math.min(CHAT_MAX_W, rect.width - 320))
    document.documentElement.style.setProperty('--chat-w', `${width}px`)
    ui.chatWidth = width
    editor.layout()
  },
  () => {
    // Closed by the drag: keep the width the panel had before it, so reopening
    // restores it instead of the floor the drag had squeezed it down to.
    if (ui.chatCollapsed && chatW0 >= CHAT_MIN_W) {
      ui.chatWidth = chatW0
      document.documentElement.style.setProperty('--chat-w', `${chatW0}px`)
    }
    saveUi(ui)
  },
  () => {
    chatW0 = ui.chatWidth
  },
)

/* Side bar: measured from the activity bar's right edge (48px), so it grows
   rightwards. */
installResizer(
  els.sidebarResizer,
  (e) => {
    const rect = els.body.getBoundingClientRect()
    const raw = e.clientX - rect.left - 48
    if (raw < SIDEBAR_CLOSE_W) {
      if (!isSidebarCollapsed()) setSidebarCollapsed(true)
      return
    }
    if (isSidebarCollapsed()) setSidebarCollapsed(false)
    const width = Math.min(Math.max(raw, SIDEBAR_MIN_W), Math.min(SIDEBAR_MAX_W, rect.width - 320))
    document.documentElement.style.setProperty('--sidebar-w', `${width}px`)
    ui.sidebarWidth = width
    editor.layout()
  },
  () => {
    if (ui.sidebarCollapsed && sidebarW0 >= SIDEBAR_MIN_W) {
      ui.sidebarWidth = sidebarW0
      document.documentElement.style.setProperty('--sidebar-w', `${sidebarW0}px`)
    }
    saveUi(ui)
  },
  () => {
    sidebarW0 = ui.sidebarWidth
  },
)

/* ══════════════════════════════════════════════════════════════
   File loading
   ══════════════════════════════════════════════════════════════ */

/**
 * Show a directory that has just been opened, whether it was picked just now or
 * remembered from the last session. The old tabs go, and the ones from the last
 * session come back — filtered against what is actually there, since a folder
 * may have changed while it was closed — or the first file if nothing was.
 */
function applyDirectory(opened: number, skipped: number, session: Session | null): void {
  gitState = null
  gitPhase = 'unknown'
  gitSerialized = ''
  gitHistory = []
  openTabs = []
  positionList = []
  positionIndex = -1
  lastRecordedKey = null
  clearTimeout(cursorSettleTimer ?? undefined)
  cursorSettleTimer = null
  updateHistoryButtons()
  activePath = null
  editor.setModel(null)
  els.welcome.classList.remove('is-hidden')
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
    // Opening each in turn rebuilds the tab strip in its old order; the active
    // file is opened last so it is the one in front.
    for (const path of remembered) openFile(path, true, false)
    const active = session?.active && remembered.includes(session.active) ? session.active : remembered[0]
    openFile(active, true, false)
    return
  }
  const first = workspace.paths()[0]
  if (first) openFile(first, true, false)
  void refreshGit()
}

/** Open the picker and show the folder the user chooses. */
async function openFolder(): Promise<void> {
  if (!canOpenDirectory()) {
    pickFilesFallback(true)
    return
  }
  try {
    const { handle, opened, skipped } = await workspace.openDirectory()
    // Remember it before anything else: this is the folder the next load —
    // including a rebuild — will be offered back.
    await saveLastWorkspace([handle])
    applyDirectory(opened, skipped, loadSession(workspace.identity))
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return
    toast((err as Error).message, 'err')
  }
}

/** Add a folder to the open workspace — the multi-root flow. */
async function addFolder(): Promise<void> {
  try {
    if (import.meta.env.DEV && (await hostAvailable())) {
      // Dev mode: the host picker knows the absolute path, so the added root
      // reopens by path on the next load.
      await openHostPickerFor(true)
      return
    }
    if (!canOpenDirectory()) {
      pickFilesFallback(true)
      return
    }
    const { handle, opened, skipped } = await workspace.addDirectory()
    const realHandles = workspace.roots.filter((r) => !!r.handle).map((r) => r.handle as FileSystemDirectoryHandle)
    await saveLastWorkspace(realHandles)
    renderTree()
    saveSession()
    toast(`Added ${handle.name} — ${opened} file${opened === 1 ? '' : 's'}`, 'ok')
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return
    toast((err as Error).message, 'err')
  }
}

/** Open a saved `.code-workspace` file and rebuild the workspace from it. */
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

/** Shared parse + resolve + apply used by the file picker and the fallback. */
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
  // Replace the workspace, then re-open every folder the file lists.
  workspace.clearWorkspace()
  let opened = 0
  let skipped = 0
  let added = 0
  for (const storedPath of folders) {
    const isAbsolute = storedPath.startsWith('/')
    try {
      if (import.meta.env.DEV && isAbsolute && (await hostAvailable())) {
        const { opened: o, skipped: sk } = await loadHostTree(storedPath, true)
        opened += o
        skipped += sk
        added++
        continue
      }
      if (!canOpenDirectory()) {
        skipped++
        continue
      }
      const handle = (await (window as any).showDirectoryPicker({ mode: 'readwrite', id: 'codechat' })) as FileSystemDirectoryHandle
      const { opened: o, skipped: sk } = await workspace.addDirectory(handle)
      opened += o
      skipped += sk
      added++
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        // A cancelled picker means the user changed their mind — stop the
        // load cleanly, keeping whatever the file listed before the cancel.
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
  // Apply the workspace file's settings on top of the current ones.
  if (settings) {
    const parsed = parseSettings(JSON.stringify(settings))
    if (parsed.error) {
      toast(`Settings in ${fileName} could not be read — ignored`, 'info')
    } else {
      applyingSettingsJson = true
      try {
        for (const [id, value] of Object.entries(parsed.values)) {
          const def = settingById(id)
          if (def) setSetting(def, value)
        }
      } finally {
        applyingSettingsJson = false
      }
      if (parsed.unknown.length) {
        toast(`${fileName}: ignored unknown settings — ${parsed.unknown.join(', ')}`, 'info')
      }
    }
  }
  const realHandles = workspace.roots.filter((r) => !!r.handle).map((r) => r.handle as FileSystemDirectoryHandle)
  await saveLastWorkspace(realHandles)
  renderTree()
  renderTabs()
  saveSession()
  toast(`Opened ${fileName} — ${added} folder${added === 1 ? '' : 's'}, ${opened} file${opened === 1 ? '' : 's'}`, 'ok')
  const first = workspace.paths()[0]
  if (first) openFile(first, true, false)
  void refreshGit()
}

/** Write the current workspace to a `.code-workspace` file. */
async function saveWorkspaceFile(): Promise<void> {
  if (!workspace.roots.length) {
    toast('Open a folder first', 'info')
    return
  }
  const folders = workspace.roots.map((r) => ({
    path: r.hostPath ?? r.name,
  }))
  // Only non-default settings — the same delta the settings page shows.
  const settings: Record<string, unknown> = {}
  for (const def of JSON_SETTINGS) {
    if (def.type === 'info') continue
    if (!isSettingModified(def)) continue
    const value = getSetting(def)
    if (value !== undefined && value !== null) settings[def.id] = value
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
  // No picker — download the file instead.
  try {
    const blob = new Blob([text], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'workspace.code-workspace'
    a.click()
    URL.revokeObjectURL(url)
    toast(`Saved workspace — ${folders.length} folder${folders.length === 1 ? '' : 's'}`, 'ok')
  } catch (err) {
    toast((err as Error).message, 'err')
  }
}

/**
 * Read a remembered handle back in. Called either on its own (the browser still
 * holds the permission, so nothing has to be asked) or from the toast button,
 * which is the only place a lapsed permission can be asked for again.
 */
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
    // Renamed, moved or unmounted — do not keep offering a folder that is gone.
    await clearLastWorkspace()
    toast(`Could not reopen ${handle.name}: ${(err as Error).message}`, 'err')
  }
}

/** Reopen the remembered folders, prompting per folder for a lapsed grant. */
async function reopenHandles(handles: FileSystemDirectoryHandle[]): Promise<boolean> {
  const granted: FileSystemDirectoryHandle[] = []
  const prompt: FileSystemDirectoryHandle[] = []
  for (const handle of handles) {
    const permission = await directoryPermission(handle)
    if (permission === 'granted') granted.push(handle)
    else if (permission === 'prompt') prompt.push(handle)
    // denied: forget it silently — the folder is gone.
  }
  if (granted.length) {
    workspace.clearWorkspace()
    let opened = 0
    let skipped = 0
    for (const handle of granted) {
      try {
        // The first grant replaces the blank workspace; the rest add on.
        const result = workspace.roots.length
          ? await workspace.addDirectory(handle)
          : await workspace.openDirectory(handle)
        opened += result.opened
        skipped += result.skipped
      } catch {
        /* one unreadable folder must not lose the rest */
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

/** Reopen the folders this browser last held, asking for permission if it lapsed. */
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
    const n = await workspace.addFiles(input.files)
    renderTree()
    toast(`Added ${n} file${n === 1 ? '' : 's'} to the workspace`, 'ok')
    const first = workspace.paths()[0]
    if (first) openFile(first, true, false)
  })
  input.click()
}

/** Host path of the open folder, or '' when the workspace is bridgeless. */
function currentHostFolder(): string {
  if (!import.meta.env.DEV) return ''
  const root = workspace.roots.find((r) => !!r.hostPath)
  return root?.hostPath ?? hostRootOf(workspace.rootHandle) ?? ''
}

/* Window/tab title: "CodeChat — <folder>" once a folder is open, the plain
   subtitle otherwise. Host-backed folders show the full host path; picker and
   fallback folders only carry a name, which is shown instead. */
function updateWindowTitle(): void {
  let display = workspace.displayName !== 'untitled' ? workspace.displayName : ''
  if (import.meta.env.DEV) {
    display = currentHostFolder() || display
  }
  document.title = display ? `CodeChat — ${display}` : 'CodeChat — Browser IDE'
}

/** Row of recent folders inside the host picker. */
function renderHostRecents(): void {
  if (!import.meta.env.DEV) return
  const wrap = document.getElementById('host-recent')
  const row = document.getElementById('host-recent-row')
  if (!wrap || !row) return
  const current = currentHostFolder().replace(/\/+$/, '')
  const list = recentHostFolders().filter((p) => p.replace(/\/+$/, '') !== current)
  if (!list.length) {
    wrap.classList.add('is-hidden')
    return
  }
  wrap.classList.remove('is-hidden')
  row.innerHTML = ''
  for (const path of list) {
    const btn = document.createElement('button')
    btn.className = 'recent-btn'
    btn.type = 'button'
    btn.title = `Open ${path}`
    const name = path.split('/').filter(Boolean).pop() || path
    btn.innerHTML = `${folderIcon(false)}<span class="recent-name">${escapeHtml(name)}</span>`
    btn.addEventListener('click', () => void openHostFolder(path))
    row.appendChild(btn)
  }
}

/** Row of recent host folders under the welcome screen, dev only. */
function renderRecentFolders(): void {
  if (!import.meta.env.DEV) return
  const wrap = document.getElementById('welcome-recent')
  const row = document.getElementById('welcome-recent-row')
  if (!wrap || !row) return
  const list = recentHostFolders()
  if (!list.length) {
    wrap.classList.add('is-hidden')
    return
  }
  wrap.classList.remove('is-hidden')
  row.innerHTML = ''
  for (const path of list) {
    const btn = document.createElement('button')
    btn.className = 'recent-btn'
    btn.type = 'button'
    btn.title = path
    const name = path.split('/').filter(Boolean).pop() || path
    btn.innerHTML = `${folderIcon(false)}<span class="recent-name">${escapeHtml(name)}</span>`
    btn.addEventListener('click', () => void openHostFolder(path))
    row.appendChild(btn)
  }
}

/* ══════════════════════════════════════════════════════════════
   Open Folder on Host (dev-server bridge)
   ══════════════════════════════════════════════════════════════ */

/**
 * The browser's folder picker browses the machine the browser runs on, which is
 * the wrong machine whenever CodeChat is opened from another computer. The dev
 * server therefore exposes its own tree (host-bridge.ts) and this dialog
 * walks it by path. A static build has no endpoints, so the dialog reports
 * itself unavailable and the picker stays the only route.
 */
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
  // Default to ~/Code instead of the bare home root when nothing is remembered.
  await browseHost(startAt || lastHostPath() || joinPath(info.root, 'Code'), info.root)
}

function closeHostPicker(): void {
  hostEls().open.classList.add('is-hidden')
}

/** Read one folder on the host and list the folders inside it.
 *  `fallback` is used when `target` cannot be listed (e.g. no ~/Code on this host). */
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
    const row = document.createElement('div')
    row.className = `host-row${entry.path === hostSelected ? ' is-sel' : ''}`
    row.setAttribute('role', 'option')
    row.dataset.path = entry.path
    row.innerHTML = `${folderIcon(false)}<span class="host-row-name">${escapeHtml(entry.name)}</span>`
    row.addEventListener('click', () => {
      hostSelected = entry.path
      renderHostList()
    })
    row.addEventListener('dblclick', () => void browseHost(entry.path))
    hostEls().list.appendChild(row)
  }
}

/** True when the host picker's confirm button should ADD instead of REPLACE. */
let hostPickerAddMode = false

/** Open the host picker for an Add Folder flow — the confirm button adds. */
async function openHostPickerFor(addMode: boolean): Promise<void> {
  hostPickerAddMode = addMode
  await openHostPicker()
}

/** Read the whole folder in one request and hand it to the workspace. */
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
  // Every node_modules the walk skipped is listed but not read — thousands of
  // paths each, content on demand.
  for (const dir of tree.skippedDirs ?? []) {
    try {
      const nm = await hostPaths(joinPath(tree.root, dir))
      if (!nm.files.length) continue
      workspace.addLazyFiles(
        `${result.rootName}/${dir}/`,
        nm.files.map((f) => ({
          path: f.path,
          binary: f.binary,
          handle: hostFileHandle(joinPath(joinPath(tree.root, dir), f.path)),
        })),
      )
    } catch {
      /* unreadable node_modules — the tree just lacks that one */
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

/**
 * Open a file handed over by another app, e.g. a Hermes tool card's "Open in
 * CodeChat" link on a write_file/patch call. The path is absolute, so the
 * bridge resolves the repository that holds it (host-bridge.ts `open`), the
 * repo becomes the workspace and the file's tab is revealed.
 *
 * Only the dev server has a filesystem behind it; a static build answers the
 * same URL with its starter project, so the parameter is ignored rather than
 * failing. It is consumed once and then dropped from the address bar — the
 * deep link is a handover, not a mode, and a reload should not drag the tab
 * back to the file an agent happened to edit earlier.
 */
async function openLinkedFile(): Promise<boolean> {
  const wanted = new URLSearchParams(location.search).get('open')
  if (!wanted) return false
  if (!(await hostAvailable())) return false
  try {
    const target = await hostOpenFile(wanted)
    const { opened, skipped } = await loadHostTree(target.root)
    applyDirectory(opened, skipped, loadSession(workspace.identity))
    openFile(target.path, true)
    // Land with the file selected and scrolled into view in the explorer.
    els.tree.querySelector('.row.is-active')?.scrollIntoView({ block: 'nearest' })
  } catch (err) {
    toast(`Could not open ${wanted}: ${(err as Error).message}`, 'err')
    return false
  }
  history.replaceState(null, '', location.pathname + location.hash)
  return true
}

/**
 * Restore one window's state after a desktop rebuild/restart. The state comes
 * from the main process — a snapshot taken before the restart, consumed once by
 * this renderer. Only host-bridge folders have a path to re-open by; anything
 * else is left to the normal boot restore.
 */
async function applyRelaunchState(state: RelaunchState): Promise<boolean> {
  if (!state?.hostPath) return false
  const { opened, skipped } = await loadHostTree(state.hostPath)
  applyDirectory(opened, skipped, {
    root: workspace.identity,
    tabs: (state.tabs ?? []).filter((p): p is string => typeof p === 'string'),
    active: typeof state.active === 'string' ? state.active : null,
  })
  return true
}

/**
 * Put the host folder from the last session back. The path is in localStorage,
 * so there is no permission to re-ask for and nothing to click — but a folder
 * that has since gone is forgotten rather than offered again.
 */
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

/**
 * Re-read what the workspace is showing and fold the result in, so code that
 * changed outside the IDE — an agent, a formatter, another editor — shows up
 * without the tree collapsing or an unsaved buffer being thrown away.
 *
 * The source follows the workspace: the host folder behind the dev-server
 * bridge or the browser's own directory handle. A blank default has nothing
 * to re-read.
 */
async function readWorkspaceSource(): Promise<RefreshStats | null> {
  if (workspace.isRealDirectory) {
    if (import.meta.env.DEV && (await hostAvailable())) {
      // One request per folder, the same route the folders were opened
      // through — so a refresh reads the disk exactly as opening it would.
      const stats: RefreshStats = { opened: 0, added: 0, changed: 0, removed: 0, kept: 0, skipped: 0 }
      let didHost = false
      for (const root of workspace.roots) {
        if (!root.hostPath) continue
        didHost = true
        const tree = await hostTree(root.hostPath)
        const s = workspace.applyRefresh(
          tree.files.map((file) => ({
            path: `${root.name}/${file.path}`,
            content: file.content,
            binary: file.binary,
            handle: hostFileHandle(joinPath(tree.root, file.path)),
          })),
          tree.skipped,
          root.name,
        )
        stats.opened += s.opened
        stats.added += s.added
        stats.changed += s.changed
        stats.removed += s.removed
        stats.kept += s.kept
        stats.skipped += s.skipped
      }
      if (didHost) return stats
    }
    const stats = await workspace.refreshDirectory()
    if (!stats) toast('This workspace has no folder behind it to re-read', 'err')
    return stats
  }

  // In-memory workspace — no source behind it to re-read.
  toast('Nothing to refresh — this workspace has no source behind it', 'info')
  return null
}

/**
 * Show a refresh that has already landed: tabs whose file is gone leave with
 * it, buffers with no unsaved edits follow the disk, and the editor keeps its
 * cursor where it was.
 */
function showRefreshed(stats: RefreshStats): void {
  const surviving: string[] = []
  for (const path of openTabs) {
    const known = isSpecialId(path) ? workspace.get(previewSource(path)) : workspace.get(path)
    if (known) {
      surviving.push(path)
      continue
    }
    const model = models.get(path)
    if (model && !model.isDisposed()) model.dispose()
    models.delete(path)
  }
  openTabs = surviving

  const activeGone =
    activePath && !(isSpecialId(activePath) ? workspace.get(previewSource(activePath)) : workspace.get(activePath))
  if (activeGone) {
    activePath = null
    hidePreviews()
    editor.setModel(null)
    els.welcome.classList.remove('is-hidden')
    if (import.meta.env.DEV) renderRecentFolders()
  }

  // A file with unsaved edits was left alone by the workspace, so its model is
  // already right; every other open buffer has to be told the new text.
  for (const path of openTabs) {
    if (isSpecialId(path)) continue
    const file = workspace.get(path)
    if (!file || file.binary || workspace.isDirty(path)) continue
    const model = models.get(path)
    if (model && !model.isDisposed() && model.getValue() !== file.content) model.setValue(file.content)
  }

  const target = activePath ?? openTabs[0] ?? null
  const targetOk = target && (isSpecialId(target) ? workspace.get(previewSource(target)) : workspace.get(target))
  if (target && targetOk) {
    const position = editor.getPosition()
    const scroll = editor.getScrollTop()
    activateTab(target, true, false)
    // openFile rebuilds the model handle but not the view: put the cursor back
    // where the reader left it (Monaco clamps to the new length).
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

/** Read the workspace's source again and show whatever moved. */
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

// Wired only when the dev server is behind the page. In a build this whole block
// is dead, and with it every picker function and the host/host-fs module.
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

// One click should land on host folders: over Tailscale the OS picker would
// browse the client machine, which is never what is wanted there.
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
/** Ask for a path and create a file in the workspace. */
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

/**
 * Ask for a path and make a directory. Nothing is added to the editor: a folder
 * has no buffer, it only has to appear in the explorer — and, when a real
 * directory is open, on disk.
 */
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
}, 5000)

window.addEventListener('dragover', (e) => e.preventDefault())
window.addEventListener('drop', async (e) => {
  e.preventDefault()
  if (!e.dataTransfer?.files?.length) return
  const n = await workspace.addFiles(e.dataTransfer.files)
  renderTree()
  toast(`Added ${n} file${n === 1 ? '' : 's'}`, 'ok')
})

/* ══════════════════════════════════════════════════════════════
   Commands + keyboard
   ══════════════════════════════════════════════════════════════ */

/** Write one workspace file, applying the files.* rewrites to its buffer first. */
async function savePath(path: string): Promise<'disk' | 'memory'> {
  const file = workspace.get(path)
  if (!file) throw new Error(`No such file: ${path}`)
  const model = models.get(path)
  if (!model) {
    const saved = workspace.save(path, applySaveTransforms(file.content))
    void saved.then(() => { refreshGitSoon(); refreshActiveDiffSoon() })
    return saved
  }
  // files.* rewrites run before the write and join the undo stack, so one
  // Ctrl+Z puts the raw text back.
  const before = model.getValue()
  const after = applySaveTransforms(before)
  if (after !== before) {
    editor.pushUndoStop()
    editor.executeEdits('save-transforms', [{ range: model.getFullModelRange(), text: after }])
    editor.pushUndoStop()
  }
  const saved = workspace.save(path, model.getValue())
  void saved.then(() => { refreshGitSoon(); refreshActiveDiffSoon() })
  return saved
}

/** Write every changed file back — to disk where there is a handle, in-memory otherwise. */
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
  if (!activePath) return
  const raw = activePath
  const path = previewSource(raw)
  if (!isPreviewId(raw) && !editor.getModel()) return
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
  // Dev only — the menu entry that fires it does not exist in a static build.
  ...(import.meta.env.DEV ? { 'open-host-folder': () => void openHostPicker() } : {}),
  'reopen-folder': () => void reopenLastFolder(),
  'add-folder': () => void addFolder(),
  'open-workspace': () => void openWorkspaceFile(),
  'save-workspace': () => void saveWorkspaceFile(),
  refresh: () => void refreshWorkspace(),
  'new-file': newFile,
  'new-folder': () => void newFolder(),
  save: () => void saveActive(),
  'save-all': () => void saveAll(),
  'quick-open': () => openQuickOpen(),
  'toggle-theme': () => toggleTheme(),
  settings: () => openSettings(),
}

for (const btn of document.querySelectorAll<HTMLElement>('[data-command]')) {
  btn.addEventListener('click', () => commands[btn.dataset.command!]?.())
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
    // A dev server can also reopen a folder by path; a static build has only the
    // browser's own handle, so this half folds out.
    let hostPath = ''
    if (import.meta.env.DEV) hostPath = lastHostPath()
    reopen.disabled = !handles?.length && !hostPath
    reopen.title = handles?.length
      ? `Reopen ${handles.map((h) => h.name).join(' + ')}`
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
  // Choosing an entry runs its command and drops the menu behind it.
  if ((e.target as HTMLElement).closest('.menu-item')) setFileMenuOpen(false)
})
// Anywhere else dismisses it, like every other menu.
document.addEventListener('click', () => setFileMenuOpen(false))

/** Attach the current selection — transcript text if any is highlighted in the
 *  chat, else the editor's — to the next message, revealing the panel. */
function attachSelectionToChat(): void {
  if (chat?.attachChatSelection()) {
    if (isNarrow()) setChatOpen(true)
    else if (ui.chatCollapsed) setChatCollapsed(false)
    return
  }
  if (!chat?.addSelectionToChat()) return
  if (isNarrow()) setChatOpen(true)
  else if (ui.chatCollapsed) setChatCollapsed(false)
}

// Ctrl+` toggles the integrated terminal. Capture phase: xterm and Monaco
// see the key first otherwise, and the shell would get a stray backtick. The
// terminal module is dev-only (it is the host bridge's pty), so it is pulled
// in lazily behind import.meta.env.DEV — a static build never bundles it.
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.code !== 'Backquote') return
  e.preventDefault()
  e.stopPropagation()
  if (!import.meta.env.DEV) {
    toast('Terminal is only available on the dev server', 'info')
    return
  }
  const cwd = workspace.roots.find((r) => !!r.hostPath)?.hostPath ?? hostRootOf(workspace.rootHandle)
  void import('./host/terminal').then((m) => {
    m.wireTerminal()
    return m.toggleTerminal(cwd)
  })
}, true)

window.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey

  // Ctrl+L attaches the highlighted chunk. Ctrl+Shift+L works too (browsers
  // don't reserve it) for when Ctrl+L is taken by the address bar. Monaco
  // handles the editor case, so skip if it already did.
  if (mod && !e.altKey && e.key.toLowerCase() === 'l') {
    if (e.defaultPrevented) return
    e.preventDefault()
    attachSelectionToChat()
    return
  }

  if (mod && e.altKey && e.key.toLowerCase() === 'c') {
    e.preventDefault()
    toggleChatPanel()
    return
  }
  if (mod && e.altKey && e.key.toLowerCase() === 't') {
    e.preventDefault()
    toggleTheme()
    return
  }
  if (mod && e.altKey && e.key.toLowerCase() === 'n') {
    e.preventDefault()
    newFile()
    return
  }
  if (mod && e.altKey && e.key.toLowerCase() === 'f') {
    e.preventDefault()
    void newFolder()
    return
  }
  if (mod && e.altKey && e.key.toLowerCase() === 'r') {
    // Ctrl+Alt+R, not Ctrl+R: the plain one reloads the page and the browser
    // will not give it up.
    e.preventDefault()
    void refreshWorkspace()
    return
  }
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') {
    e.preventDefault()
    if (import.meta.env.DEV) void openHostPicker()
    else void openFolder()
    return
  }
  if (mod && e.altKey && e.key.toLowerCase() === 'o') {
    e.preventDefault()
    void openFolder()
    return
  }
  if (import.meta.env.DEV) {
    if (mod && e.altKey && e.key.toLowerCase() === 'h') {
      e.preventDefault()
      void openHostPicker()
      return
    }
  }
  if (mod && !e.shiftKey && e.key.toLowerCase() === 'p') {
    e.preventDefault()
    openQuickOpen()
    return
  }
  if (mod && !e.shiftKey && e.key === ',') {
    e.preventDefault()
    openSettings()
    return
  }
  if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault()
    void saveActive()
    return
  }
  if (mod && e.key.toLowerCase() === 'b') {
    e.preventDefault()
    if (isNarrow()) setSidebarOpen(!els.body.classList.contains('sidebar-open'))
    else setSidebarCollapsed(!ui.sidebarCollapsed)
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
    if (!els.quickOpen.classList.contains('is-hidden')) {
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
  if (mod && e.shiftKey && e.key.toLowerCase() === 'k') {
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

/* One accessor layer over three backing stores: the app settings key, the
   workbench UiState, and `settings.core` for the VS Code core settings. The
   page in settings/settings-ui.ts only ever talks to these. */

function getSetting(def: SettingDef): unknown {
  switch (def.id) {
    case 'codechat.model':
      return settings.model
    case 'codechat.reasoning':
      return settings.reasoning
    case 'workbench.colorTheme':
      return ui.theme
    case 'workbench.sideBarWidth':
      return ui.sidebarWidth
    case 'workbench.chatPanelWidth':
      return ui.chatWidth
    default:
      return settings.core[def.id] ?? def.default
  }
}

function isSettingModified(def: SettingDef): boolean {
  // A read-only row has no value to differ from a default.
  if (def.type === 'info') return false
  const value = getSetting(def)
  if (typeof def.default === 'number') return Number(value) !== def.default
  return value !== def.default
}

/* Typed reads of a core setting, for the places that need a plain value. */
function coreValue(id: string): unknown {
  const def = settingById(id)
  return def ? getSetting(def) : undefined
}
function coreNumber(id: string, fallback: number): number {
  const value = Number(coreValue(id))
  return Number.isFinite(value) ? value : fallback
}
function coreBool(id: string): boolean {
  return coreValue(id) === true
}

/** The whole catalogue as nested Monaco options, so one updateOptions call covers it. */
function monacoCoreOptions(): monaco.editor.IEditorOptions {
  return buildMonacoOptions(getSetting) as unknown as monaco.editor.IEditorOptions
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

/** Push one setting's new value to whatever it drives. */
function applySetting(def: SettingDef): void {
  if (def.monaco) {
    editor.updateOptions(monacoCoreOptions())
    return
  }
  switch (def.id) {
    case 'codechat.model':
      chat?.refreshModelBadge()
      syncModelSurfaces()
      break
    case 'codechat.reasoning':
      els.thinkSelect.value = settings.reasoning
      break
    case 'codechat.numCtx':
      els.ctxSelect.value = String(coreNumber('codechat.numCtx', 0))
      break
    case 'workbench.colorTheme':
    case 'workbench.sideBarWidth':
    case 'workbench.chatPanelWidth':
      applyUi()
      editor.layout()
      break
    case 'files.autoSave':
    case 'files.autoSaveDelay':
      scheduleAutoSave()
      break
  }
}

/** Every settings write goes through here: store, persist, then apply. */
function setSetting(def: SettingDef, value: unknown): void {
  switch (def.id) {
    case 'codechat.model':
      settings = { ...settings, model: String(value) || DEFAULT_MODEL }
      break
    case 'codechat.reasoning':
      settings = { ...settings, reasoning: value as ReasoningEffort }
      break
    case 'workbench.colorTheme':
      ui.theme = value === 'light' ? 'light' : 'dark'
      break
    case 'workbench.sideBarWidth':
      ui.sidebarWidth = clamp(Number(value), 160, 500)
      break
    case 'workbench.chatPanelWidth':
      ui.chatWidth = clamp(Number(value), 280, 760)
      break
    default:
      settings = { ...settings, core: { ...settings.core, [def.id]: value } }
  }
  saveSettings(settings)
  saveUi(ui)
  applySetting(def)
}

function resetSetting(def: SettingDef): void {
  setSetting(def, def.default)
}

/* ══════════════════════════════════════════════════════════════
   settings.json
   ══════════════════════════════════════════════════════════════ */

/** Two values are the same setting value, whatever type they arrived as. */
function sameSettingValue(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b)
  return a === b
}

/**
 * Apply a whole settings.json document. Present keys are set; absent keys go
 * back to their default, which is what deleting a line in VS Code's
 * settings.json does. Everything goes through `setSetting`, so persistence and
 * the apply hooks run exactly as they do from the settings page — but only for
 * settings that actually changed, so a one-line edit costs one write.
 */
function applySettingsFromJson(values: Record<string, unknown>): void {
  applyingSettingsJson = true
  try {
    for (const def of JSON_SETTINGS) {
      const present = Object.prototype.hasOwnProperty.call(values, def.id)
      const next = present ? values[def.id] : def.default
      if (sameSettingValue(getSetting(def), next)) continue
      setSetting(def, next)
    }
  } finally {
    applyingSettingsJson = false
  }
  // The document is the source of truth for what was just written; make sure
  // the JSON-language diagnostics catch up now rather than on the next edit.
  editor.layout()
}

settingsJson = createSettingsJsonView({
  get: (def) => getSetting(def),
  apply: applySettingsFromJson,
})

document.getElementById('btn-open-settings-json')?.addEventListener('click', () => openSettingsJson())
document.getElementById('btn-sj-ui')?.addEventListener('click', () => openSettings())
document.getElementById('btn-sj-close')?.addEventListener('click', () => settingsJson?.close())

const settingsPage = createSettingsPage({
  get: getSetting,
  isModified: isSettingModified,
  set: setSetting,
  reset: resetSetting,
  // A live-options setting gets the same picker the chat header uses.
  liveSelect: (_def, host, label) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'sp-model-btn'
    const text = document.createElement('span')
    const chev = document.createElement('span')
    chev.className = 'sp-model-btn-chev'
    chev.textContent = '⌄'
    chev.setAttribute('aria-hidden', 'true')
    btn.append(text, chev)
    host.appendChild(btn)
    // It is a button, not a form field, so the label must not claim it.
    label.removeAttribute('for')

    settingsModelPicker = createModelPicker(btn, modelPickerDeps())
    return () => {
      text.textContent = settings.model
      btn.title = settings.model
    }
  },
})

document.getElementById('btn-open-settings')?.addEventListener('click', () => {
  // Same toggle rule as the view buttons: a second click closes it again.
  if (settingsPage.isOpen) closeSettings()
  else openSettings()
})

// The chat's thinking selector and the settings page are two views of one value,
// so each writes through the same setter and re-syncs the other.
els.thinkSelect.addEventListener('change', () => {
  const def = settingById('codechat.reasoning')
  if (!def) return
  setSetting(def, els.thinkSelect.value)
  settingsPage.refresh()
  toast(settings.reasoning === 'off' ? 'Thinking off' : `Thinking: ${settings.reasoning}`, 'ok')
})

// The composer's context-window selector and the settings row are two views of
// one value, same pattern as the thinking selector.
els.ctxSelect.addEventListener('change', () => {
  const def = settingById('codechat.numCtx')
  if (!def) return
  setSetting(def, els.ctxSelect.value)
  settingsPage.refresh()
  const opt = els.ctxSelect.selectedOptions[0]
  toast(`Context window: ${opt ? opt.textContent : els.ctxSelect.value}`, 'ok')
})

/* ══════════════════════════════════════════════════════════════
   Boot
   ══════════════════════════════════════════════════════════════ */

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

workspace.onChange(() => {
  renderTree()
  renderTabs()
  renderScm()
  refreshGitSoon()
})

applyUi()
syncSettingsButton()
els.thinkSelect.value = settings.reasoning
els.ctxSelect.value = String(coreNumber('codechat.numCtx', 0))
renderTree()
renderTabs()
setView('explorer')

if (import.meta.env.DEV) renderRecentFolders()

// Ollama is the only backend; say so at boot when it is not reachable.
void fetch(`${OLLAMA_BASE}/api/tags`).then(
  (res) => {
    if (!res.ok) toast(`Ollama answered ${res.status} — chat may not work`, 'info', 6000)
  },
  () => toast(`Ollama not reachable at ${OLLAMA_BASE} — start it to use chat`, 'info', 6000),
)

// Then, if a real folder was open last time, put it back over it — the starter
// loads first so the IDE is usable immediately either way. A host-bridge folder
// is remembered by path and wins over the picker's IndexedDB handle, and a
// deep link (`?open=…`, from a Hermes tool card) wins over both.
void (async () => {
  if (import.meta.env.DEV) {
    // Rebuild/restart: the shell hands each window its own saved state, once.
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

  // Hand the main process this window's workspace state (one-shot snapshot at
  // rebuild). Dev/development-shell only — the static build drops it.
  if (import.meta.env.DEV) {
    ; (window as any).codechatShellState = () => ({
      hostPath: currentHostFolder() || null,
      rootName: workspace.displayName,
      tabs: openTabs.filter((t) => !isSpecialId(t)),
      active: activePath && !isSpecialId(activePath) ? activePath : null,
    })
  }

  // Expose a tiny handle for manual poking from the console.
  ; (window as any).codechat = {
    workspace,
    editor,
    get chat() { return chat },
    monaco,
    get settings() {
      return settings
    },
    get theme() {
      return ui.theme
    },
    toggleTheme,
  }

// ── Desktop shell: outdated-build popup ─────────────────────────────
// Only present inside the Electron shell (preload exposes window.codechatShell).
// The static/dev builds never see this.
interface RelaunchState {
  hostPath: string | null
  tabs?: string[]
  active?: string | null
}

type ShellBridge = {
  status(): Promise<{ outdated: boolean; builtAt: number | null }>
  rebuild(): Promise<{ ok: boolean; error?: string }>
  relaunch(): Promise<{ ok: boolean }>
  restoreState?(): Promise<RelaunchState | null>
  minimize?(): void
  toggleMaximize?(): void
  close?(): void
}

function shellBridge(): ShellBridge | null {
  return (window as any).codechatShell ?? null
}

function dirtyBuffers(): string[] {
  const out: string[] = []
  for (const file of workspace.files.values()) {
    if (!file.binary && workspace.isDirty(file.path)) out.push(file.path)
  }
  return out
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
    for (const b of buttons) b.disabled = busy
    if (note !== undefined) { errEl.textContent = note; errEl.hidden = false }
  }
  const close = (): void => overlay.remove()
  overlay.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act]')
    if (btn) {
      const act = btn.dataset.act
      if (act === 'later') return close()
      if (act === 'relaunch' || act === 'rebuild') {
        void (async () => {
          if (!(await confirmDiscardIfDirty())) return
          if (act === 'relaunch') { void shell.relaunch(); return }
          setBusy(true, 'Rebuilding… this can take a minute.')
          const result = await shell.rebuild()
          if (!result.ok) setBusy(false, `Build failed: ${(result.error ?? '').split('\n').slice(-6).join(' ')}`)
          // On success the main process relaunches the app; nothing else to do.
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

// Frameless window: reveal the in-titlebar minimize/close controls and wire
// them to the shell. Double-clicking the title bar toggles maximize.
void (() => {
  const shell = shellBridge()
  if (!shell?.minimize || !shell.close) return
  const controls = document.getElementById('win-controls')
  if (!controls) return
  controls.hidden = false
  document.getElementById('btn-win-min')?.addEventListener('click', () => shell.minimize?.())
  document.getElementById('btn-win-close')?.addEventListener('click', () => {
    // Same guard the shell uses elsewhere: confirm before dropping unsaved buffers.
    void (async () => { if (await confirmDiscardIfDirty()) shell.close?.() })()
  })
  const bar = document.querySelector<HTMLElement>('.titlebar')
  bar?.addEventListener('dblclick', (e) => {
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
  } catch { /* shell IPC unavailable — never block boot */ }
})()
