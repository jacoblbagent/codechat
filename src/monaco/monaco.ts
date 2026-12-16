import * as monaco from 'monaco-editor'
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker'
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker'
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker'
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker'
import { LANG_BY_EXT, LANG_LABEL, MONACO_THEME, DARK_RULES, LIGHT_RULES } from './constants'
import type { ThemeName } from './types'
import { pathTokenAt, pathTokenRangeAt, resolvePathToken } from '../lib/path-click'
export { MONACO_THEME } from './constants'
export type { ThemeName } from './types'

/* ── Monaco web workers (Vite `?worker` imports) ─────────────── */
;(self as any).MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    switch (label) {
      case 'json':
        return new jsonWorker()
      case 'css':
      case 'scss':
      case 'less':
        return new cssWorker()
      case 'html':
      case 'handlebars':
      case 'razor':
        return new htmlWorker()
      case 'typescript':
      case 'javascript':
        return new tsWorker()
      default:
        return new editorWorker()
    }
  },
}

/* ── Language detection ──────────────────────────────────────── */

export function languageFor(name: string): string {
  const base = name.toLowerCase()
  if (base === 'dockerfile') return 'dockerfile'
  if (base === '.gitignore' || base.endsWith('.gitignore')) return 'ignore'
  if (base.startsWith('.env')) return 'ini'
  const extension = base.includes('.') ? base.split('.').pop()! : ''
  return LANG_BY_EXT[extension] ?? 'plaintext'
}

export function languageLabel(languageId: string): string {
  if (LANG_LABEL[languageId]) return LANG_LABEL[languageId]
  return languageId.charAt(0).toUpperCase() + languageId.slice(1)
}

/* ── File-type icons (16px grid) ─────────────────────────────── */
export function fileIcon(name: string): string {
  const lang = languageFor(name)
  const colorByLanguage: Record<string, string> = {
    typescript: '#3178c6',
    javascript: '#f1dd35',
    json: '#f1dd35',
    css: '#42a5f5',
    scss: '#e91e63',
    html: '#e44d26',
    markdown: '#7cb7ff',
    python: '#3572a5',
    rust: '#dea584',
    go: '#00add8',
    shell: '#4eaa25',
  }
  const color = colorByLanguage[lang] ?? '#9aa0a6'
  const isMd = lang === 'markdown'
  const isFolder = false
  void isFolder

  if (isMd) {
    return `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><rect x="1" y="3" width="14" height="10" rx="1.5" stroke="${color}" stroke-width="1.2"/><path d="M3.6 10.6V6.2l1.8 2 1.8-2v4.4M10 6.2v4.4m0 0L8.6 9.1M10 10.6l1.4-1.5" stroke="${color}" stroke-width="1.1" stroke-linecap="round"/></svg>`
  }
  if (lang === 'json') {
    return `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M6 2.5C4.5 2.5 4.2 3.4 4.2 4.6c0 1.4-.4 2-1.7 2.4 1.3.4 1.7 1 1.7 2.4 0 1.2.3 2.1 1.8 2.1M10 2.5c1.5 0 1.8.9 1.8 2.1 0 1.4.4 2 1.7 2.4-1.3.4-1.7 1-1.7 2.4 0 1.2-.3 2.1-1.8 2.1" stroke="${color}" stroke-width="1.2" stroke-linecap="round"/></svg>`
  }
  return `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M9.2 1.8H4.2a1 1 0 0 0-1 1v10.4a1 1 0 0 0 1 1h7.6a1 1 0 0 0 1-1V5.4l-3.6-3.6Z" stroke="${color}" stroke-width="1.2" stroke-linejoin="round"/><path d="M9.2 1.8v3.6h3.6" stroke="${color}" stroke-width="1.2" stroke-linejoin="round"/></svg>`
}

export function folderIcon(open: boolean): string {
  const color = '#c09553'
  return open
    ? `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M1.8 12.6V4a1 1 0 0 1 1-1h3.1l1.3 1.5h6a1 1 0 0 1 1 1v1.1" stroke="${color}" stroke-width="1.2" stroke-linejoin="round"/><path d="M1.8 12.6 3.4 7.2h11.1l-1.7 5.4H1.8Z" stroke="${color}" stroke-width="1.2" stroke-linejoin="round"/></svg>`
    : `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M1.8 12.4V4a1 1 0 0 1 1-1h3.1l1.3 1.5h6a1 1 0 0 1 1 1v6.9a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1Z" stroke="${color}" stroke-width="1.2" stroke-linejoin="round"/></svg>`
}

/* ── Themes: One Dark Pro (dark) and One Dark Pro Light ───────
   Both are registered up front so switching themes is instant and the
   editor never lags behind the shell chrome. */

let defined = false
export function defineTheme(): void {
  if (defined) return
  defined = true

  monaco.editor.defineTheme(MONACO_THEME.dark, {
    base: 'vs-dark',
    inherit: true,
    rules: DARK_RULES,
    colors: {
      'editor.background': '#282c34',
      'editor.foreground': '#abb2bf',
      'editorLineNumber.foreground': '#495162',
      'editorLineNumber.activeForeground': '#abb2bf',
      'editor.selectionBackground': '#67769660',
      'editor.inactiveSelectionBackground': '#67769630',
      'editor.selectionHighlightBackground': '#ffd33d44',
      'editor.selectionHighlightBorder': '#dddddd',
      'editor.wordHighlightBackground': '#d2e0ff2f',
      'editor.wordHighlightBorder': '#7f848e',
      'editor.wordHighlightStrongBackground': '#abb2bf26',
      'editor.wordHighlightStrongBorder': '#7f848e',
      'editor.lineHighlightBackground': '#2c313c',
      'editorCursor.foreground': '#528bff',
      'editorIndentGuide.background1': '#3b4048',
      'editorIndentGuide.activeBackground1': '#c8c8c859',
      'editorWhitespace.foreground': '#ffffff1d',
      'editorBracketHighlight.foreground1': '#d19a66',
      'editorBracketHighlight.foreground2': '#c678dd',
      'editorBracketHighlight.foreground3': '#56b6c2',
      'editorBracketHighlight.foreground4': '#d19a66',
      'editorBracketHighlight.foreground5': '#c678dd',
      'editorBracketHighlight.foreground6': '#56b6c2',
      'editorBracketMatch.background': '#515a6b',
      'editorBracketMatch.border': '#515a6b',
      'editorGutter.background': '#282c34',
      'editorWidget.background': '#21252b',
      'editorWidget.border': '#181a1f',
      'editorSuggestWidget.background': '#21252b',
      'editorSuggestWidget.selectedBackground': '#2c313a',
      'editorHoverWidget.background': '#21252b',
      'scrollbarSlider.background': '#4e566660',
      'scrollbarSlider.hoverBackground': '#5a637580',
      'minimap.background': '#282c34',
    },
  })

  monaco.editor.defineTheme(MONACO_THEME.light, {
    base: 'vs',
    inherit: true,
    rules: LIGHT_RULES,
    colors: {
      'editor.background': '#fafafa',
      'editor.foreground': '#383a42',
      'editorLineNumber.foreground': '#9d9d9f',
      'editorLineNumber.activeForeground': '#383a42',
      'editor.selectionBackground': '#e5e5e6',
      'editor.inactiveSelectionBackground': '#f0f0f1',
      'editor.selectionHighlightBackground': '#e5c07b66',
      'editor.wordHighlightBackground': '#4078f21f',
      'editor.wordHighlightBorder': '#a0a1a7',
      'editor.lineHighlightBackground': '#f2f2f2',
      'editorCursor.foreground': '#526fff',
      'editorIndentGuide.background1': '#d3d3d3',
      'editorIndentGuide.activeBackground1': '#939393',
      'editorWhitespace.foreground': '#d3d3d3',
      'editorBracketHighlight.foreground1': '#986801',
      'editorBracketHighlight.foreground2': '#a626a4',
      'editorBracketHighlight.foreground3': '#0184bc',
      'editorBracketHighlight.foreground4': '#986801',
      'editorBracketHighlight.foreground5': '#a626a4',
      'editorBracketHighlight.foreground6': '#0184bc',
      'editorBracketMatch.background': '#d3d3d3',
      'editorBracketMatch.border': '#d3d3d3',
      'editorGutter.background': '#fafafa',
      'editorWidget.background': '#f0f0f1',
      'editorWidget.border': '#d4d4d5',
      'editorSuggestWidget.background': '#f0f0f1',
      'editorSuggestWidget.selectedBackground': '#e5e5e6',
      'editorHoverWidget.background': '#f0f0f1',
      'scrollbarSlider.background': '#00000026',
      'scrollbarSlider.hoverBackground': '#00000040',
      'minimap.background': '#fafafa',
    },
  })
}

export function setMonacoTheme(theme: ThemeName): void {
  defineTheme()
  monaco.editor.setTheme(MONACO_THEME[theme])
}

export function editorOptions(
  theme: ThemeName = 'dark',
): monaco.editor.IStandaloneEditorConstructionOptions {
  return {
    theme: MONACO_THEME[theme],
    automaticLayout: true,
    fontFamily: "'SF Mono', 'Cascadia Code', 'JetBrains Mono', Menlo, Consolas, monospace",
    fontSize: 13,
    lineHeight: 1.55,
    fontLigatures: true,
    minimap: { enabled: true, renderCharacters: false, maxColumn: 90 },
    scrollBeyondLastLine: false,
    renderWhitespace: 'selection',
    renderLineHighlight: 'all',
    cursorBlinking: 'smooth',
    smoothScrolling: true,
    bracketPairColorization: { enabled: true },
    'semanticHighlighting.enabled': true,
    guides: { bracketPairs: true, indentation: true },
    tabSize: 2,
    insertSpaces: true,
    wordWrap: 'off',
    padding: { top: 8 },
    scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
    stickyScroll: { enabled: false },
    suggestOnTriggerCharacters: true,
    tabCompletion: 'on',
  }
}

function uriFor(path: string): monaco.Uri {
  const clean = path.replace(/^\/+/, '')
  return monaco.Uri.parse(`inmemory://codechat/${clean}`)
}

export { monaco }

/* ── Cursor history ────────────────────────────────────────────
   Back/forward through every distinct cursor position the user settles on
   (browser-history model: list + index). Rapid moves coalesce — the position
   is recorded ~350ms after the cursor stops moving. Entries only cover
   workspace files; preview tabs are never recorded. */

export interface CursorHistoryDeps {
  editor: monaco.editor.IStandaloneCodeEditor
  isFilePath: (path: string | null) => path is string
  openFile: (path: string, keepFocus?: boolean) => void
  getActivePath: () => string | null
  backBtn: HTMLButtonElement | null
  forwardBtn: HTMLButtonElement | null
  historyMax: number
  settleMs: number
}

export interface CursorHistory {
  scheduleCursorHistory(): void
  reset(): void
}

export function installCursorHistory(deps: CursorHistoryDeps): CursorHistory {
  const { editor, isFilePath, openFile, getActivePath, backBtn, forwardBtn, historyMax, settleMs } = deps

  interface CursorEntry {
    path: string
    lineNumber: number
    column: number
  }

  let positionList: CursorEntry[] = []
  let positionIndex = -1
  let restoringHistory = false
  let cursorSettleTimer: number | null = null
  let lastRecordedKey: string | null = null

  function cursorEntryKey(entry: CursorEntry): string {
    return `${entry.path}:${entry.lineNumber}:${entry.column}`
  }
  function updateHistoryButtons(): void {
    if (backBtn) backBtn.disabled = positionIndex <= 0
    if (forwardBtn) forwardBtn.disabled = positionIndex >= positionList.length - 1
  }
  function scheduleCursorHistory(): void {
    if (cursorSettleTimer !== null) clearTimeout(cursorSettleTimer)
    if (restoringHistory) return
    cursorSettleTimer = window.setTimeout(() => {
      cursorSettleTimer = null
      if (restoringHistory) return
      const path = getActivePath()
      const model = editor.getModel()
      const cursorPos = editor.getPosition()
      if (!isFilePath(path) || !model || !cursorPos) return
      const entry = { path, lineNumber: cursorPos.lineNumber, column: cursorPos.column }
      const cursorKey = cursorEntryKey(entry)
      if (cursorKey === lastRecordedKey) return
      positionList = positionList.slice(0, positionIndex + 1)
      positionList.push(entry)
      if (positionList.length > historyMax) positionList.shift()
      positionIndex = positionList.length - 1
      lastRecordedKey = cursorKey
      updateHistoryButtons()
    }, settleMs)
  }
  function restoreHistoryEntry(entry: CursorEntry): void {
    restoringHistory = true
    try {
      const activePath = getActivePath()
      if (entry.path !== activePath) openFile(entry.path, true)
      else editor.focus()
      const model = editor.getModel()
      if (model) {
        let line = Math.min(entry.lineNumber, model.getLineCount())
        const lineLen = model.getLineLength(line)
        const column = Math.max(1, Math.min(entry.column, lineLen + 1))
        editor.setPosition({ lineNumber: line, column })
        editor.revealPositionInCenterIfOutsideViewport({ lineNumber: line, column })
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

  backBtn?.addEventListener('click', () => goBack())
  forwardBtn?.addEventListener('click', () => goForward())
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.code !== 'Minus') return
    e.preventDefault()
    e.stopPropagation()
    if (e.shiftKey) goForward()
    else goBack()
  }, true)
  updateHistoryButtons()

  return {
    scheduleCursorHistory,
    reset(): void {
      positionList = []
      positionIndex = -1
      lastRecordedKey = null
      clearTimeout(cursorSettleTimer ?? undefined)
      cursorSettleTimer = null
      updateHistoryButtons()
    },
  }
}

export function createModelFor(
  models: Map<string, monaco.editor.ITextModel>,
  path: string,
  content: string,
): monaco.editor.ITextModel {
  let model = models.get(path)
  if (model && !model.isDisposed()) return model
  model = monaco.editor.createModel(content, languageFor(path), uriFor(path))
  models.set(path, model)
  return model
}

/* ── Ctrl/Cmd+click on relative paths ─────────────────────────
   Holding Ctrl/Cmd and clicking a path-like string in the editor jumps to
   that file. The token under the cursor is matched and resolved by
   ../lib/path-click; unresolvable tokens are ignored silently. While
   hovering with Ctrl/Cmd held, a resolvable token is underlined in the
   editor and the cursor turns to a pointer. */

export interface PathClickDeps {
  editor: monaco.editor.IStandaloneCodeEditor
  workspace: { roots: { name: string }[]; get(path: string): unknown }
  openFile: (path: string) => void
  getActivePath: () => string | null
}

const CTRL_CODES = new Set(['ControlLeft', 'ControlRight', 'MetaLeft', 'MetaRight'])

export function installPathClick(deps: PathClickDeps): () => void {
  const editor = deps.editor
  const node = editor.getContainerDomNode()
  if (!node) return () => {}
  const deco = editor.createDecorationsCollection([])

  let hoverPos: { lineNumber: number; column: number } | null = null
  let ctrlHeld = false

  function hide(): void {
    deco.clear()
    node.classList.remove('path-hover-active')
  }

  function refreshHover(): void {
    deco.clear()
    node.classList.remove('path-hover-active')
    if (!ctrlHeld || !hoverPos) return
    const model = editor.getModel()
    if (!model) return
    const lineNumber = Math.min(hoverPos.lineNumber, model.getLineCount())
    const line = model.getLineContent(lineNumber)
    const range = pathTokenRangeAt(line, hoverPos.column - 1)
    if (!range) return
    const resolved = resolvePathToken(range.token, deps.getActivePath(), deps.workspace)
    if (!resolved) return
    deco.set([{
      range: new monaco.Range(lineNumber, range.start + 1, lineNumber, range.end + 1),
      options: { inlineClassName: 'path-hover-mark' },
    }])
    node.classList.add('path-hover-active')
  }

  const onMouseMove = (event: MouseEvent): void => {
    const target = editor.getTargetAtClientPoint(event.clientX, event.clientY)
    const position = target && 'position' in target ? (target as { position: { lineNumber: number; column: number } | null }).position : null
    if (!position) {
      hoverPos = null
      ctrlHeld = event.ctrlKey || event.metaKey
      hide()
      return
    }
    hoverPos = { lineNumber: position.lineNumber, column: position.column }
    ctrlHeld = event.ctrlKey || event.metaKey
    refreshHover()
  }

  const onMouseLeave = (): void => {
    hoverPos = null
    hide()
  }

  const pressedModifiers = new Set<string>()
  const onKey = (event: KeyboardEvent, down: boolean): void => {
    if (!CTRL_CODES.has(event.code)) return
    if (down) pressedModifiers.add(event.code)
    else pressedModifiers.delete(event.code)
    ctrlHeld = pressedModifiers.size > 0
    refreshHover()
  }

  const onKeyDown = (event: KeyboardEvent): void => onKey(event, true)
  const onKeyUp = (event: KeyboardEvent): void => onKey(event, false)

  const clearOnModelChange = (): void => {
    hoverPos = null
    hide()
  }

  const handleClick = (event: MouseEvent): void => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
    const target = editor.getTargetAtClientPoint(event.clientX, event.clientY)
    if (!target || target.type !== monaco.editor.MouseTargetType.CONTENT_TEXT) return
    const position = (target as { position: { lineNumber: number; column: number } | null }).position
    if (!position) return
    const model = editor.getModel()
    if (!model) return
    const token = pathTokenAt(model.getLineContent(position.lineNumber), position.column - 1)
    if (!token) return
    const resolved = resolvePathToken(token, deps.getActivePath(), deps.workspace)
    if (!resolved) return
    event.preventDefault()
    deps.openFile(resolved)
  }
  node.addEventListener('click', handleClick)
  node.addEventListener('mousemove', onMouseMove)
  node.addEventListener('mouseleave', onMouseLeave)
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('keyup', onKeyUp, true)
  editor.onDidChangeModel(clearOnModelChange)

  return () => {
    node.removeEventListener('click', handleClick)
    node.removeEventListener('mousemove', onMouseMove)
    node.removeEventListener('mouseleave', onMouseLeave)
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('keyup', onKeyUp, true)
    deco.clear()
    node.classList.remove('path-hover-active')
  }
}
