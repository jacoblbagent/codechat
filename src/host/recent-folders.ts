/**
 * Recent host folders, most recent first. Pure localStorage — the welcome-screen
 * row that renders it is dev-only (see src/host/host-ui.ts), but the storage itself
 * needs no bridge and is safe to ship in a static build.
 */

const RECENT_KEY = 'codechat.host.recent.v1'
const RECENT_LIMIT = 6

/** Dot-folder paths (`.git`, `.codechat`, ...) are never real recent folders:
 *  they are hidden control directories (git, the sessions store), not projects. */
function isHiddenFolder(path: string): boolean {
  const name = path.split('/').filter(Boolean).pop() ?? ''
  return name.startsWith('.')
}

/** Folders opened through the bridge, most recent first (localStorage). */
export function recentHostFolders(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    const list = raw ? JSON.parse(raw) : []
    if (!Array.isArray(list)) return []
    return list.filter((x): x is string => typeof x === 'string' && x.length > 0 && !isHiddenFolder(x)).slice(0, RECENT_LIMIT)
  } catch {
    return []
  }
}

/** Record a folder as just-opened; the same path is never twice in the list. */
export function rememberRecentHostFolder(path: string): void {
  try {
    if (!path || isHiddenFolder(path)) return
    const list = [path, ...recentHostFolders().filter((p) => p !== path)].slice(0, RECENT_LIMIT)
    localStorage.setItem(RECENT_KEY, JSON.stringify(list))
  } catch {
    /* private mode — the list just is not remembered */
  }
}
