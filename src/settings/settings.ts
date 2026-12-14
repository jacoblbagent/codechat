
import { FONT_STACK } from './constants'
import type { SettingDef, SettingGroup } from './types'
export { FONT_STACK }

const makeSetting = (
  settingId: string,
  label: string,
  description: string,
  type: SettingDef['type'],
  defaultValue: string | number | boolean,
  extra: Partial<SettingDef> = {},
): SettingDef => ({ id: settingId, label, description, type, default: defaultValue, ...extra })

const makeSelectSetting = (
  settingId: string,
  label: string,
  description: string,
  defaultValue: string,
  options: [string, string][],
  extra: Partial<SettingDef> = {},
): SettingDef =>
  makeSetting(settingId, label, description, 'select', defaultValue, {
    options: options.map(([value, labelText]) => ({ value, label: labelText })),
    ...extra,
  })

const makeNumberSetting = (
  settingId: string,
  label: string,
  description: string,
  defaultValue: number,
  minValue: number,
  maxValue: number,
  extra: Partial<SettingDef> = {},
): SettingDef => makeSetting(settingId, label, description, 'number', defaultValue, { min: minValue, max: maxValue, step: 1, ...extra })

const bool = (
  settingId: string,
  label: string,
  description: string,
  defaultValue: boolean,
  extra: Partial<SettingDef> = {},
): SettingDef => makeSetting(settingId, label, description, 'boolean', defaultValue, extra)

const edit = (settingId: string, label: string, description: string, type: SettingDef['type'],
  defaultValue: string | number | boolean, monaco: string, extra: Partial<SettingDef> = {}): SettingDef =>
  makeSetting(settingId, label, description, type, defaultValue, { monaco, ...extra })

const editSel = (settingId: string, label: string, description: string, defaultValue: string,
  options: [string, string][], monaco: string, extra: Partial<SettingDef> = {}): SettingDef =>
  makeSelectSetting(settingId, label, description, defaultValue, options, { monaco, ...extra })

const editNum = (settingId: string, label: string, description: string, defaultValue: number,
  minValue: number, maxValue: number, monaco: string, extra: Partial<SettingDef> = {}): SettingDef =>
  makeNumberSetting(settingId, label, description, defaultValue, minValue, maxValue, { monaco, ...extra })

const editBool = (settingId: string, label: string, description: string, defaultValue: boolean,
  monaco: string, extra: Partial<SettingDef> = {}): SettingDef =>
  bool(settingId, label, description, defaultValue, { monaco, ...extra })

export const SETTING_GROUPS: SettingGroup[] = [
  /* ══ VS Code core: Editor ═══════════════════════════════════ */
  {
    id: 'editor-font',
    label: 'Editor: Font',
    scope: 'vscode',
    settings: [
      edit('editor.fontFamily', 'Font family', 'The font family used in the editor.',
        'text', FONT_STACK, 'fontFamily', { wide: true }),
      editNum('editor.fontSize', 'Font size', 'Font size in pixels.', 13, 8, 40, 'fontSize'),
      editNum('editor.lineHeight', 'Line height',
        '0 = automatic. Values below 8 are a multiple of the font size; 8 or more are pixels.',
        1.55, 0, 60, 'lineHeight', { step: 0.05 }),
      editNum('editor.letterSpacing', 'Letter spacing', 'Extra space between characters, in pixels.',
        0, -3, 8, 'letterSpacing'),
      editBool('editor.fontLigatures', 'Font ligatures', 'Render ligatures for sequences like => and !=.',
        true, 'fontLigatures'),
      editSel('editor.fontWeight', 'Font weight', 'The editor font weight.',
        'normal', [['normal', 'normal'], ['bold', 'bold'], ['300', '300'], ['500', '500'], ['600', '600'], ['700', '700']],
        'fontWeight'),
    ],
  },
  {
    id: 'editor-cursor',
    label: 'Editor: Cursor',
    scope: 'vscode',
    settings: [
      editSel('editor.cursorStyle', 'Cursor style', 'The shape of the text cursor.',
        'line', [['line', 'line'], ['block', 'block'], ['underline', 'underline'], ['line-thin', 'line-thin'],
          ['block-outline', 'block-outline'], ['underline-thin', 'underline-thin']], 'cursorStyle'),
      editSel('editor.cursorBlinking', 'Cursor blinking', 'How the cursor animates.',
        'smooth', [['blink', 'blink'], ['smooth', 'smooth'], ['phase', 'phase'], ['expand', 'expand'], ['solid', 'solid']],
        'cursorBlinking'),
      editSel('editor.cursorSmoothCaretAnimation', 'Smooth caret animation',
        'Animate the cursor when it moves.',
        'off', [['off', 'off'], ['explicit', 'explicit'], ['on', 'on']], 'cursorSmoothCaretAnimation'),
      editNum('editor.cursorSurroundingLines', 'Cursor surrounding lines',
        'Minimum number of visible lines above and below the cursor.', 0, 0, 30, 'cursorSurroundingLines'),
      editNum('editor.cursorWidth', 'Cursor width', 'Width of the cursor when cursor style is line. 0 = default.',
        0, 0, 10, 'cursorWidth'),
    ],
  },
  {
    id: 'editor-indentation',
    label: 'Editor: Indentation',
    scope: 'vscode',
    settings: [
      editNum('editor.tabSize', 'Tab size', 'The number of spaces a tab is equal to.',
        2, 1, 16, 'tabSize'),
      editBool('editor.insertSpaces', 'Insert spaces', 'Insert spaces when pressing Tab.',
        true, 'insertSpaces'),
      editBool('editor.detectIndentation', 'Detect indentation',
        'Let the file\'s own contents decide tab size and whether to use spaces.', true, 'detectIndentation'),
      editBool('editor.trimAutoWhitespace', 'Trim auto whitespace',
        'Remove trailing auto-inserted whitespace.', true, 'trimAutoWhitespace'),
      editSel('editor.autoIndent', 'Auto indent', 'How the editor re-indents as you type.',
        'advanced', [['none', 'none'], ['keep', 'keep'], ['brackets', 'brackets'], ['advanced', 'advanced'], ['full', 'full']],
        'autoIndent'),
      editSel('editor.wordWrap', 'Word wrap', 'How lines should wrap.',
        'off', [['off', 'off'], ['on', 'on'], ['wordWrapColumn', 'wordWrapColumn'], ['bounded', 'bounded']], 'wordWrap'),
      editNum('editor.wordWrapColumn', 'Word wrap column',
        'Column at which to wrap when wordWrap is wordWrapColumn or bounded.', 80, 20, 300, 'wordWrapColumn'),
      editSel('editor.wrappingIndent', 'Wrapping indent', 'Indentation of wrapped lines.',
        'same', [['none', 'none'], ['same', 'same'], ['indent', 'indent'], ['deepIndent', 'deepIndent']], 'wrappingIndent'),
      editSel('editor.wrappingStrategy', 'Wrapping strategy',
        'advanced wraps more accurately but can be slower on large documents.',
        'simple', [['simple', 'simple'], ['advanced', 'advanced']], 'wrappingStrategy'),
    ],
  },
  {
    id: 'editor-display',
    label: 'Editor: Display',
    scope: 'vscode',
    settings: [
      editSel('editor.lineNumbers', 'Line numbers', 'Control the display of line numbers.',
        'on', [['off', 'off'], ['on', 'on'], ['relative', 'relative'], ['interval', 'interval']], 'lineNumbers'),
      editBool('editor.glyphMargin', 'Glyph margin',
        'Show the glyph margin to the left of the line numbers.', false, 'glyphMargin'),
      editSel('editor.renderLineHighlight', 'Highlight active line', 'Where the current line is highlighted.',
        'all', [['none', 'none'], ['gutter', 'gutter'], ['line', 'line'], ['all', 'all']], 'renderLineHighlight'),
      editBool('editor.renderLineHighlightOnlyWhenFocus', 'Highlight active line on focus only',
        'Only highlight the current line when the editor has focus.', false, 'renderLineHighlightOnlyWhenFocus'),
      editSel('editor.renderWhitespace', 'Render whitespace', 'When to show whitespace characters.',
        'selection', [['none', 'none'], ['boundary', 'boundary'], ['selection', 'selection'], ['trailing', 'trailing'], ['all', 'all']],
        'renderWhitespace'),
      editBool('editor.renderControlCharacters', 'Render control characters',
        'Show control characters as their Unicode pictograph.', true, 'renderControlCharacters'),
      editSel('editor.renderFinalNewline', 'Render final newline', 'Show a final newline at the end of the file.',
        'on', [['on', 'on'], ['off', 'off'], ['dimmed', 'dimmed']], 'renderFinalNewline'),
      editBool('editor.selectionHighlight', 'Selection highlight', 'Highlight occurrences of the selection.',
        true, 'selectionHighlight'),
      editSel('editor.occurrencesHighlight', 'Occurrences highlight',
        'Highlight semantic occurrences of the symbol under the cursor.',
        'singleFile', [['off', 'off'], ['singleFile', 'singleFile'], ['multiFile', 'multiFile']], 'occurrencesHighlight'),
      editBool('editor.roundedSelection', 'Rounded selection', 'Selections have rounded corners.', true, 'roundedSelection'),
      editBool('editor.links', 'Links', 'Detect links in the editor and make them clickable.', true, 'links'),
      editBool('editor.colorDecorators', 'Color decorators',
        'Show inline colour swatches for colour literals.', true, 'colorDecorators'),
      editBool('editor.codeLens', 'Code lens', 'Show code lens above declarations.', true, 'codeLens'),
      editBool('editor.folding', 'Folding', 'Enable code folding.', true, 'folding'),
      editSel('editor.showFoldingControls', 'Show folding controls',
        'When to show the folding controls in the gutter.',
        'mouseover', [['always', 'always'], ['never', 'never'], ['mouseover', 'mouseover']], 'showFoldingControls'),
      editBool('editor.guidesIndentation', 'Indentation guides',
        'Render vertical lines under the indentation of the current scope.', true, 'guides.indentation'),
      editBool('editor.guidesActiveIndentation', 'Highlight active indentation',
        'Highlight the indentation guide of the block the cursor is in.', true, 'guides.highlightActiveIndentation'),
      editBool('editor.bracketPairColorization', 'Bracket pair colourisation',
        'Colour matched brackets so they are easy to tell apart.', true, 'bracketPairColorization.enabled'),
      editBool('editor.stickyScroll', 'Sticky scroll',
        'Keep the enclosing scope pinned to the top while scrolling.', false, 'stickyScroll.enabled'),
      editNum('editor.stickyScrollMaxLineCount', 'Sticky scroll max lines',
        'Maximum number of sticky lines shown at once.', 5, 1, 20, 'stickyScroll.maxLineCount'),
      editNum('editor.paddingTop', 'Padding top', 'Top padding of the editor, in pixels.', 8, 0, 40, 'padding.top'),
      editNum('editor.paddingBottom', 'Padding bottom', 'Bottom padding of the editor, in pixels.',
        0, 0, 40, 'padding.bottom'),
    ],
  },
  {
    id: 'editor-minimap',
    label: 'Editor: Minimap',
    scope: 'vscode',
    settings: [
      editBool('editor.minimap.enabled', 'Minimap', 'Show the code overview to the side of the editor.',
        true, 'minimap.enabled'),
      editSel('editor.minimap.side', 'Minimap side', 'Which side of the editor the minimap sits on.',
        'right', [['right', 'right'], ['left', 'left']], 'minimap.side'),
      editSel('editor.minimap.size', 'Minimap size', 'How the minimap is sized relative to the editor.',
        'proportional', [['proportional', 'proportional'], ['fill', 'fill'], ['fit', 'fit']], 'minimap.size'),
      editBool('editor.minimap.renderCharacters', 'Minimap characters',
        'Render actual characters instead of blocks in the minimap.', false, 'minimap.renderCharacters'),
      editSel('editor.minimap.showSlider', 'Minimap slider', 'When to show the minimap slider.',
        'mouseover', [['always', 'always'], ['mouseover', 'mouseover']], 'minimap.showSlider'),
      editNum('editor.minimap.maxColumn', 'Minimap max column',
        'Limit the minimap width to the given number of columns.', 90, 20, 200, 'minimap.maxColumn'),
    ],
  },
  {
    id: 'editor-scrolling',
    label: 'Editor: Scrolling',
    scope: 'vscode',
    settings: [
      editBool('editor.smoothScrolling', 'Smooth scrolling',
        'Animate scrolling instead of jumping.', true, 'smoothScrolling'),
      editBool('editor.mouseWheelZoom', 'Mouse wheel zoom',
        'Zoom the editor font with Ctrl and the mouse wheel.', false, 'mouseWheelZoom'),
      editBool('editor.scrollBeyondLastLine', 'Scroll beyond last line',
        'Allow scrolling past the last line.', false, 'scrollBeyondLastLine'),
      editNum('editor.fastScrollSensitivity', 'Fast scroll sensitivity',
        'Multiplier for scrolling with Alt held.', 5, 1, 20, 'fastScrollSensitivity'),
      editNum('editor.mouseWheelScrollSensitivity', 'Mouse wheel scroll sensitivity',
        'Multiplier for mouse wheel scrolling.', 1, 0.1, 10, 'mouseWheelScrollSensitivity', { step: 0.1 }),
      editNum('editor.scrollbarVerticalSize', 'Vertical scrollbar size',
        'Width of the vertical scrollbar, in pixels.', 10, 4, 30, 'scrollbar.verticalScrollbarSize'),
      editNum('editor.scrollbarHorizontalSize', 'Horizontal scrollbar size',
        'Height of the horizontal scrollbar, in pixels.', 10, 4, 30, 'scrollbar.horizontalScrollbarSize'),
      editBool('editor.scrollbarAlwaysConsumeMouseWheel', 'Scrollbar consumes mouse wheel',
        'Consume the mouse wheel rather than scrolling the page when the scrollbar ends.',
        true, 'scrollbar.alwaysConsumeMouseWheel'),
    ],
  },
  {
    id: 'editor-suggest',
    label: 'Editor: Suggestions',
    scope: 'vscode',
    settings: [
      editBool('editor.quickSuggestions', 'Quick suggestions',
        'Suggest while typing, not only on the trigger character.', true, 'quickSuggestions'),
      editNum('editor.quickSuggestionsDelay', 'Quick suggestions delay',
        'Delay before quick suggestions appear, in milliseconds.', 10, 0, 2000, 'quickSuggestionsDelay'),
      editBool('editor.suggestOnTriggerCharacters', 'Suggest on trigger characters',
        'Suggest after typing a trigger character such as a dot.', true, 'suggestOnTriggerCharacters'),
      editSel('editor.acceptSuggestionOnEnter', 'Accept suggestion on Enter',
        'Accept a suggestion with Enter alongside inserting a new line.',
        'on', [['on', 'on'], ['smart', 'smart'], ['off', 'off']], 'acceptSuggestionOnEnter'),
      editSel('editor.tabCompletion', 'Tab completion', 'Complete with Tab.',
        'on', [['on', 'on'], ['off', 'off'], ['onlySnippets', 'onlySnippets']], 'tabCompletion'),
      editSel('editor.snippetSuggestions', 'Snippet suggestions', 'Where snippets appear among suggestions.',
        'top', [['top', 'top'], ['bottom', 'bottom'], ['inline', 'inline'], ['none', 'none']], 'snippetSuggestions'),
      editSel('editor.wordBasedSuggestions', 'Word based suggestions',
        'Suggest words from the document and from open documents.',
        'currentDocument', [['off', 'off'], ['currentDocument', 'currentDocument'],
          ['matchingDocuments', 'matchingDocuments'], ['allDocuments', 'allDocuments']], 'wordBasedSuggestions'),
      editSel('editor.suggestSelection', 'Suggest selection', 'Which suggestion is selected first.',
        'first', [['first', 'first'], ['recentlyUsed', 'recentlyUsed'], ['recentlyUsedByPrefix', 'recentlyUsedByPrefix']],
        'suggestSelection'),
      editSel('editor.inlayHints', 'Inlay hints', 'Show inline hints for types and parameter names.',
        'on', [['on', 'on'], ['off', 'off'], ['offUnlessPressed', 'offUnlessPressed'], ['onUnlessPressed', 'onUnlessPressed']],
        'inlayHints.enabled'),
      editBool('editor.parameterHints', 'Parameter hints', 'Show parameter hints while typing a call.',
        true, 'parameterHints.enabled'),
    ],
  },
  {
    id: 'editor-editing',
    label: 'Editor: Editing',
    scope: 'vscode',
    settings: [
      editBool('editor.formatOnPaste', 'Format on paste', 'Format pasted content.', false, 'formatOnPaste'),
      editBool('editor.formatOnType', 'Format on type', 'Format a line as you finish typing it.', false, 'formatOnType'),
      editSel('editor.autoClosingBrackets', 'Auto closing brackets', 'Automatically close brackets.',
        'languageDefined', [['languageDefined', 'languageDefined'], ['always', 'always'],
          ['beforeWhitespace', 'beforeWhitespace'], ['never', 'never']], 'autoClosingBrackets'),
      editSel('editor.autoClosingQuotes', 'Auto closing quotes', 'Automatically close quotes.',
        'languageDefined', [['languageDefined', 'languageDefined'], ['always', 'always'],
          ['beforeWhitespace', 'beforeWhitespace'], ['never', 'never']], 'autoClosingQuotes'),
      editSel('editor.autoClosingOvertype', 'Auto closing overtype',
        'Type over a closing bracket instead of inserting a duplicate.',
        'auto', [['always', 'always'], ['auto', 'auto'], ['never', 'never']], 'autoClosingOvertype'),
      editSel('editor.autoSurround', 'Auto surround', 'Wrap a selection when you type a quote or bracket.',
        'languageDefined', [['languageDefined', 'languageDefined'], ['quotes', 'quotes'],
          ['brackets', 'brackets'], ['never', 'never']], 'autoSurround'),
      editBool('editor.dragAndDrop', 'Drag and drop', 'Move a selection by dragging it.', false, 'dragAndDrop'),
      editBool('editor.linkedEditing', 'Linked editing',
        'Rename a tag and its matching tag together in HTML.', false, 'linkedEditing'),
      editSel('editor.matchBrackets', 'Match brackets', 'Highlight the bracket matching the one at the cursor.',
        'always', [['never', 'never'], ['near', 'near'], ['always', 'always']], 'matchBrackets'),
      editSel('editor.multiCursorModifier', 'Multi cursor modifier',
        'The modifier used to add cursors with the mouse.',
        'alt', [['alt', 'alt'], ['ctrlCmd', 'ctrlCmd']], 'multiCursorModifier'),
      editBool('editor.columnSelection', 'Column selection',
        'Select a rectangular block by dragging with the modifier held.', false, 'columnSelection'),
      editBool('editor.emptySelectionClipboard', 'Empty selection clipboard',
        'Copy or cut the whole line when nothing is selected.', true, 'emptySelectionClipboard'),
      editBool('editor.copyWithSyntaxHighlighting', 'Copy with syntax highlighting',
        'Copy text with its colours into the clipboard.', true, 'copyWithSyntaxHighlighting'),
      editBool('editor.readOnly', 'Read only', 'Prevent editing in the editor.', false, 'readOnly'),
      editBool('editor.unicodeHighlightAmbiguous', 'Highlight ambiguous characters',
        'Warn about characters that look like other characters.', false, 'unicodeHighlight.ambiguousCharacters'),
      editBool('editor.unicodeHighlightInvisible', 'Highlight invisible characters',
        'Warn about invisible Unicode characters.', true, 'unicodeHighlight.invisibleCharacters'),
      editNum('editor.maxTokenizationLineLength', 'Max tokenization line length',
        'Lines longer than this are not tokenised, for performance.', 20000, 1000, 100000,
        'maxTokenizationLineLength', { step: 1000 }),
      editBool('editor.largeFileOptimizations', 'Large file optimizations',
        'Apply memory-saving tweaks to very large files.', true, 'largeFileOptimizations'),
    ],
  },

  /* ══ VS Code core: Workbench & Files ════════════════════════ */
  {
    id: 'workbench',
    label: 'Workbench',
    scope: 'vscode',
    settings: [
      makeSetting('workbench.colorTheme', 'Colour theme', 'The colour theme for the whole workbench.',
        'select', 'dark', {
          ui: 'theme',
          options: [
            { value: 'dark', label: 'One Dark Pro' },
            { value: 'light', label: 'One Dark Pro Light' },
          ],
        }),
      makeNumberSetting('workbench.sideBarWidth', 'Side bar width', 'Width of the explorer side bar, in pixels.',
        240, 160, 500, { ui: 'sidebarWidth' }),
      makeNumberSetting('workbench.chatPanelWidth', 'Chat panel width', 'Width of the AI chat panel, in pixels.',
        400, 280, 760, { ui: 'chatWidth' }),
    ],
  },
  {
    id: 'files',
    label: 'Files',
    scope: 'vscode',
    settings: [
      makeSelectSetting('files.autoSave', 'Auto save',
        'Write changes to disk automatically. Only applies to a real folder opened from your machine; the built-in demo workspace has no files to write.',
        'off', [['off', 'off'], ['afterDelay', 'afterDelay']]),
      makeNumberSetting('files.autoSaveDelay', 'Auto save delay',
        'Delay after typing before an auto save, in milliseconds.', 1000, 200, 10000,
        { step: 100 }),
      bool('files.trimTrailingWhitespace', 'Trim trailing whitespace',
        'Remove trailing whitespace at the end of every line when saving.', false),
      bool('files.insertFinalNewline', 'Insert final newline',
        'Ensure the file ends with exactly one newline when saving.', false),
      bool('files.trimFinalNewlines', 'Trim final newlines',
        'Remove every newline at the end of the file when saving.', false),
    ],
  },

  /* ══ CodeChat ═══════════════════════════════════════════════ */
  {
    id: 'codechat',
    label: 'CodeChat',
    scope: 'app',
    settings: [
      makeSelectSetting('codechat.model', 'Model',
        'The model the chat panel talks to. The list is every model pulled into the local Ollama daemon.',
        'qwen3.6-27b:latest-ctx81920', [],
        { optionsSource: 'ollama-models', allowCustom: true, placeholder: 'model:tag' }),
      makeSelectSetting('codechat.reasoning', 'Thinking level',
        'How much reasoning the model does before answering. Off disables thinking.',
        'off', [['off', 'Off'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]),
      makeSelectSetting('codechat.numCtx', 'Context window',
        "Tokens of context Ollama keeps per request (num_ctx). Auto keeps the model's own setting.",
        '0', [['0', 'Auto (model default)'], ['8192', '8,192'], ['16384', '16,384'], ['32768', '32,768'], ['65536', '65,536'], ['131072', '131,072']]),
      makeNumberSetting('codechat.maxContextChars', 'Max context characters',
        'Cap on the whole-file context block sent with a message.', 24000, 2000, 200000,
        { step: 1000 }),
    ],
  },
]

export const ALL_SETTINGS: SettingDef[] = SETTING_GROUPS.flatMap((group) => group.settings)

const BY_ID = new Map(ALL_SETTINGS.map((setting) => [setting.id, setting]))

export function settingById(settingId: string): SettingDef | undefined {
  return BY_ID.get(settingId)
}

export const CORE_SETTINGS = ALL_SETTINGS.filter((setting) => !setting.id.startsWith('codechat.') && !setting.ui)

export function defaultCore(): Record<string, unknown> {
  const output: Record<string, unknown> = {}
  for (const setting of CORE_SETTINGS) output[setting.id] = setting.default
  return output
}

export function buildMonacoOptions(getValue: (setting: SettingDef) => unknown): Record<string, unknown> {
  const output: Record<string, unknown> = {}
  for (const setting of ALL_SETTINGS) {
    if (!setting.monaco) continue
    const parts = setting.monaco.split('.')
    let currentNode: Record<string, unknown> = output
    for (let index = 0; index < parts.length - 1; index++) {
      const next = currentNode[parts[index]]
      if (!next || typeof next !== 'object') currentNode[parts[index]] = {}
      currentNode = currentNode[parts[index]] as Record<string, unknown>
    }
    currentNode[parts[parts.length - 1]] = getValue(setting)
  }
  return output
}

export const MONACO_SETTING_IDS = ALL_SETTINGS.filter((setting) => setting.monaco).map((setting) => setting.id)

/* ══════════════════════════════════════════════════════════════
   State — persistence and accessor layer

   One owner for the app's settings and UI state: the localStorage keys, the
   typed accessors the settings page and the chat config talk to, and the
   apply hooks that push a change through to whatever it drives. Everything
   here goes through the same functions the page uses, so the two never
   disagree about a value.
   ══════════════════════════════════════════════════════════════ */

import { DEFAULT_MODEL } from '../ollama/ollama'
import { SETTINGS_KEY, UI_KEY, REASONING_LEVELS } from '../constants'
import type { monaco } from '../monaco/monaco'
import type { Settings, UiState } from '../types'

export interface SettingsStateDeps {
  getEditor(): { updateOptions(options: monaco.editor.IEditorOptions): void; layout(): void }
  elements: { thinkSelect: HTMLSelectElement; ctxSelect: HTMLSelectElement }
  getChat(): { refreshModelBadge(): void } | null
  getSettingsJson(): { externalChange(): void } | null
  syncModelSurfaces(): void
  applyUi(): void
  runAutoSave(): void
}

export interface SettingsState {
  get settings(): Settings
  uiState: UiState
  getSetting(settingDef: SettingDef): unknown
  isSettingModified(settingDef: SettingDef): boolean
  coreValue(settingId: string): unknown
  coreNumber(settingId: string, fallback: number): number
  coreBool(settingId: string): boolean
  monacoCoreOptions(): monaco.editor.IEditorOptions
  applySetting(settingDef: SettingDef): void
  setSetting(settingDef: SettingDef, value: unknown): void
  resetSetting(settingDef: SettingDef): void
  applySettingsFromJson(values: Record<string, unknown>): void
  applyBulk<T>(fn: () => T): T
  applySaveTransforms(text: string): string
  scheduleAutoSave(): void
  saveUi(): void
  saveSettings(): void
}

export function createSettingsState(deps: SettingsStateDeps): SettingsState {
  const fallback: Settings = { model: DEFAULT_MODEL, reasoning: 'off', core: {} }

  function initialTheme(): 'dark' | 'light' {
    const preset = document.documentElement.dataset.theme
    return preset === 'light' ? 'light' : 'dark'
  }

  function loadSettings(): Settings {
    try {
      const rawSettings = localStorage.getItem(SETTINGS_KEY)
      if (!rawSettings) return fallback
      const merged = { ...fallback, ...(JSON.parse(rawSettings) as Partial<Settings>) }
      if (!REASONING_LEVELS.includes(merged.reasoning)) merged.reasoning = 'off'
      merged.core = { ...defaultCore(), ...(merged.core ?? {}) }
      return merged
    } catch {
      return fallback
    }
  }

  function saveSettings(): void {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
    } catch {
    }
  }

  function loadUi(): UiState {
    const uiFallback: UiState = {
      chatCollapsed: false,
      sidebarCollapsed: false,
      chatWidth: 400,
      sidebarWidth: 240,
      theme: initialTheme(),
    }
    try {
      const rawUi = localStorage.getItem(UI_KEY)
      if (!rawUi) return uiFallback
      return { ...uiFallback, ...(JSON.parse(rawUi) as Partial<UiState>) }
    } catch {
      return uiFallback
    }
  }

  let settings = loadSettings()
  const uiState = loadUi()
  let applyingSettingsJson = false
  let autoSaveTimer: number | null = null

  function saveUi(): void {
    try {
      localStorage.setItem(UI_KEY, JSON.stringify(uiState))
    } catch {
    }
    if (!applyingSettingsJson) deps.getSettingsJson()?.externalChange()
  }

  function getSetting(settingDef: SettingDef): unknown {
    switch (settingDef.id) {
      case 'codechat.model':
        return settings.model
      case 'codechat.reasoning':
        return settings.reasoning
      case 'workbench.colorTheme':
        return uiState.theme
      case 'workbench.sideBarWidth':
        return uiState.sidebarWidth
      case 'workbench.chatPanelWidth':
        return uiState.chatWidth
      default:
        return settings.core[settingDef.id] ?? settingDef.default
    }
  }

  function isSettingModified(settingDef: SettingDef): boolean {
    if (settingDef.type === 'info') return false
    const value = getSetting(settingDef)
    if (typeof settingDef.default === 'number') return Number(value) !== settingDef.default
    return value !== settingDef.default
  }

  function coreValue(settingId: string): unknown {
    const settingDef = settingById(settingId)
    return settingDef ? getSetting(settingDef) : undefined
  }
  function coreNumber(settingId: string, fallbackValue: number): number {
    const value = Number(coreValue(settingId))
    return Number.isFinite(value) ? value : fallbackValue
  }
  function coreBool(settingId: string): boolean {
    return coreValue(settingId) === true
  }

  function monacoCoreOptions(): monaco.editor.IEditorOptions {
    return buildMonacoOptions(getSetting) as unknown as monaco.editor.IEditorOptions
  }

  function clamp(value: number, minBound: number, maxBound: number): number {
    return Math.min(Math.max(value, minBound), maxBound)
  }

  function applySaveTransforms(text: string): string {
    let outText = text
    if (coreBool('files.trimTrailingWhitespace')) outText = outText.replace(/[ \t]+$/gm, '')
    if (coreBool('files.trimFinalNewlines')) outText = outText.replace(/\n+$/, '')
    if (coreBool('files.insertFinalNewline') && !outText.endsWith('\n')) outText += '\n'
    return outText
  }

  function scheduleAutoSave(): void {
    if (autoSaveTimer !== null) {
      clearTimeout(autoSaveTimer)
      autoSaveTimer = null
    }
    if (coreValue('files.autoSave') !== 'afterDelay') return
    autoSaveTimer = window.setTimeout(() => {
      autoSaveTimer = null
      deps.runAutoSave()
    }, coreNumber('files.autoSaveDelay', 1000))
  }

  function applySetting(settingDef: SettingDef): void {
    if (settingDef.monaco) {
      deps.getEditor().updateOptions(monacoCoreOptions())
      return
    }
    switch (settingDef.id) {
      case 'codechat.model':
        deps.getChat()?.refreshModelBadge()
        deps.syncModelSurfaces()
        break
      case 'codechat.reasoning':
        deps.elements.thinkSelect.value = settings.reasoning
        break
      case 'codechat.numCtx':
        deps.elements.ctxSelect.value = String(coreNumber('codechat.numCtx', 0))
        break
      case 'workbench.colorTheme':
      case 'workbench.sideBarWidth':
      case 'workbench.chatPanelWidth':
        deps.applyUi()
        deps.getEditor().layout()
        break
      case 'files.autoSave':
      case 'files.autoSaveDelay':
        scheduleAutoSave()
        break
    }
  }

  function setSetting(settingDef: SettingDef, value: unknown): void {
    switch (settingDef.id) {
      case 'codechat.model':
        settings = { ...settings, model: String(value) || DEFAULT_MODEL }
        break
      case 'codechat.reasoning':
        settings = { ...settings, reasoning: value as Settings['reasoning'] }
        break
      case 'workbench.colorTheme':
        uiState.theme = value === 'light' ? 'light' : 'dark'
        break
      case 'workbench.sideBarWidth':
        uiState.sidebarWidth = clamp(Number(value), 160, 500)
        break
      case 'workbench.chatPanelWidth':
        uiState.chatWidth = clamp(Number(value), 280, 760)
        break
      default:
        settings = { ...settings, core: { ...settings.core, [settingDef.id]: value } }
    }
    saveSettings()
    saveUi()
    applySetting(settingDef)
  }

  function resetSetting(settingDef: SettingDef): void {
    setSetting(settingDef, settingDef.default)
  }

  function sameSettingValue(valueA: unknown, valueB: unknown): boolean {
    if (typeof valueA === 'number' || typeof valueB === 'number') return Number(valueA) === Number(valueB)
    return valueA === valueB
  }

  function applySettingsFromJson(values: Record<string, unknown>): void {
    applyingSettingsJson = true
    try {
      for (const settingDef of ALL_SETTINGS.filter((setting) => setting.type !== 'info')) {
        const present = Object.prototype.hasOwnProperty.call(values, settingDef.id)
        const next = present ? values[settingDef.id] : settingDef.default
        if (sameSettingValue(getSetting(settingDef), next)) continue
        setSetting(settingDef, next)
      }
    } finally {
      applyingSettingsJson = false
    }
    deps.getEditor().layout()
  }

  function applyBulk<T>(fn: () => T): T {
    applyingSettingsJson = true
    try {
      return fn()
    } finally {
      applyingSettingsJson = false
    }
  }

  return {
    get settings() {
      return settings
    },
    uiState,
    getSetting,
    isSettingModified,
    coreValue,
    coreNumber,
    coreBool,
    monacoCoreOptions,
    applySetting,
    setSetting,
    resetSetting,
    applySettingsFromJson,
    applyBulk,
    applySaveTransforms,
    scheduleAutoSave,
    saveUi,
    saveSettings,
  }
}
