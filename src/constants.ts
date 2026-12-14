import type { ReasoningEffort } from './ollama'
import type { ThemeName } from './monaco/monaco'

export const SETTINGS_KEY = 'codechat.settings.v1'
export const UI_KEY = 'codechat.ui.v1'
export const SESSION_KEY = 'codechat.session.v1'
export const SEARCH_HISTORY_KEY = 'codechat.searchHistory.v1'

export const SEARCH_HISTORY_MAX = 50

export const PREVIEW_PREFIX = 'mdview:'
export const HTML_PREVIEW_PREFIX = 'htmlview:'
export const DIFF_PREFIX = 'diff:'

export const MARKDOWN_PATH_RE = /\.(md|markdown|mdown|mkd|mdx)$/i
export const HTML_PATH_RE = /\.(html?|xhtml)$/i

export const OPEN_FILE_ICON =
  '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 2.8H4a1.2 1.2 0 0 0-1.2 1.2v8a1.2 1.2 0 0 0 1.2 1.2h8a1.2 1.2 0 0 0 1.2-1.2V9.5"/><path d="M9.6 2.6h3.8v3.8"/><path d="M13 3 8.2 7.8"/></svg>'
export const TWISTY =
  '<span class="twisty"><svg width="10" height="10" viewBox="0 0 16 16" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6"><path d="M6 4l4 4-4 4"/></svg></span>'
export const REPLACE_ICON =
  '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" ' +
  'stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M2 5h8M7 2.5 10 5l-3 2.5"/><path d="M2 11h12"/></svg>'

export const TOAST_FADE_MS = 220
export const DEFAULT_TOAST_DURATION_MS = 3200
export const CURSOR_SETTLE_MS = 350
export const GIT_REFRESH_DEBOUNCE_MS = 300
export const DIFF_REFRESH_DEBOUNCE_MS = 250
export const SESSION_SAVE_DEBOUNCE_MS = 400
export const SEARCH_DEBOUNCE_MS = 160
export const GIT_REFRESH_INTERVAL_MS = 5000

export const CURSOR_HISTORY_MAX = 60

export const CLOSE_TAB_CHORD = 'Ctrl+W'
export const SAVE_CHORD = 'Ctrl+S'
export const THEME_TOGGLE_CHORD = 'Ctrl+Alt+T'

export const REASONING_LEVELS: ReasoningEffort[] = ['off', 'low', 'medium', 'high']

export const GIT_STATUS_TITLE: Record<string, string> = {
  A: 'Added',
  M: 'Modified',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  T: 'Type changed',
  U: 'Untracked',
  '!': 'Merge conflict',
}

export const THEME_TITLE: Record<ThemeName, string> = {
  dark: `Switch to light theme (${THEME_TOGGLE_CHORD})`,
  light: `Switch to dark theme (${THEME_TOGGLE_CHORD})`,
}
