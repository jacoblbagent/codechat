
const RECENT_KEY = 'codechat.host.recent.v1'
const RECENT_LIMIT = 6

function isHiddenFolder(path: string): boolean {
  const name = path.split('/').filter(Boolean).pop() ?? ''
  return name.startsWith('.')
}

export function recentHostFolders(): string[] {
  try {
    const storedRaw = localStorage.getItem(RECENT_KEY)
    const list = storedRaw ? JSON.parse(storedRaw) : []
    if (!Array.isArray(list)) return []
    return list.filter((candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0 && !isHiddenFolder(candidate)).slice(0, RECENT_LIMIT)
  } catch {
    return []
  }
}

export function rememberRecentHostFolder(path: string): void {
  try {
    if (!path || isHiddenFolder(path)) return
    const list = [path, ...recentHostFolders().filter((otherPath) => otherPath !== path)].slice(0, RECENT_LIMIT)
    localStorage.setItem(RECENT_KEY, JSON.stringify(list))
  } catch {
  }
}
