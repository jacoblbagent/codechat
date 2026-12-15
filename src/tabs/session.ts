import { SESSION_KEY, SESSION_SAVE_DEBOUNCE_MS } from './constants'
import { isSpecialId, tabState } from './index'
import type { Session, Workspace } from './types'

let deps: { workspace: Workspace } | null = null
let sessionTimer: number | null = null

export function initTabSession(d: { workspace: Workspace }): void {
  deps = d
}

export function saveSession(): void {
  const workspace = deps!.workspace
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

export function loadSession(root: string): Session | null {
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

export function scheduleSaveSession(): void {
  if (sessionTimer !== null) clearTimeout(sessionTimer)
  sessionTimer = window.setTimeout(() => {
    sessionTimer = null
    saveSession()
  }, SESSION_SAVE_DEBOUNCE_MS)
}
