
export const SCM_KEY = 'codechat.scm.v1'
export const MAX_COMMITS = 30
export const MAX_ROOTS = 3
export const LCS_CELL_CAP = 1_000_000

export const OPEN_FILE_ICON =
  '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 2.8H4a1.2 1.2 0 0 0-1.2 1.2v8a1.2 1.2 0 0 0 1.2 1.2h8a1.2 1.2 0 0 0 1.2-1.2V9.5"/><path d="M9.6 2.6h3.8v3.8"/><path d="M13 3 8.2 7.8"/></svg>'

export const GIT_REFRESH_DEBOUNCE_MS = 300
export const DIFF_REFRESH_DEBOUNCE_MS = 250
export const GIT_REFRESH_INTERVAL_MS = 5000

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
