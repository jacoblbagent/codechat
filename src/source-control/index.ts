import { SCM_KEY, MAX_COMMITS, MAX_ROOTS, LCS_CELL_CAP } from './constants'
import type { Commit, CommitFile, DiffStat, Stored } from './types'

export type { Commit, CommitFile, DiffStat, RootState, Stored } from './types'

function revisionId(message: string, timestamp: number, files: CommitFile[]): string {
  let hash = 0x811c9dc5
  const feed = (text: string): void => {
    for (let index = 0; index < text.length; index++) {
      hash ^= text.charCodeAt(index)
      hash = Math.imul(hash, 0x01000193) >>> 0
    }
  }
  feed(message)
  feed(String(timestamp))
  for (const file of files) {
    feed(file.path)
    feed(file.content)
  }
  return hash.toString(16).padStart(8, '0')
}

export function createRepo() {
  let root = ''
  let commits: Commit[] = []
  let staged = new Set<string>()
  let store: Stored = { order: [], roots: {} }
  let loaded = false

  /* ── storage ──────────────────────────────────────────────── */

  function load(): void {
    loaded = true
    try {
      const rawJson = localStorage.getItem(SCM_KEY)
      if (!rawJson) return
      const parsed = JSON.parse(rawJson) as Stored
      if (!parsed || typeof parsed !== 'object' || !parsed.roots) return
      store = {
        order: Array.isArray(parsed.order) ? parsed.order.filter((entry) => typeof entry === 'string') : [],
        roots: parsed.roots,
      }
    } catch {
    }
  }

  function reset(newRoot: string): void {
    if (!loaded) load()
    root = newRoot
    const state = store.roots[root]
    commits = Array.isArray(state?.commits) ? state.commits.filter(isCommit) : []
    staged = new Set(Array.isArray(state?.staged) ? state.staged.filter((path) => typeof path === 'string') : [])
  }

  function persist(): void {
    if (!root) return
    store.roots[root] = { commits, staged: [...staged] }
    store.order = [root, ...store.order.filter((rootPath) => rootPath !== root)].slice(0, MAX_ROOTS)
    for (const drop of Object.keys(store.roots)) {
      if (!store.order.includes(drop)) delete store.roots[drop]
    }
    try {
      localStorage.setItem(SCM_KEY, JSON.stringify(store))
    } catch {
      try {
        store.roots[root] = { commits: commits.slice(0, 5), staged: [...staged] }
        store.order = [root]
        store.roots = { [root]: store.roots[root] }
        localStorage.setItem(SCM_KEY, JSON.stringify(store))
      } catch {
      }
    }
  }

  /* ── staging ──────────────────────────────────────────────── */

  function isStaged(path: string): boolean {
    return staged.has(path)
  }

  function pruneStaged(changed: string[]): void {
    const live = new Set(changed)
    let dropped = false
    for (const path of [...staged]) {
      if (!live.has(path)) {
        staged.delete(path)
        dropped = true
      }
    }
    if (dropped) persist()
  }

  function stage(paths: string[]): void {
    for (const path of paths) staged.add(path)
    persist()
  }

  function unstage(paths: string[]): void {
    for (const path of paths) staged.delete(path)
    persist()
  }

  /* ── commits ──────────────────────────────────────────────── */

  function commit(message: string, files: CommitFile[]): Commit | null {
    const text = message.trim()
    if (!text || !files.length) return null

    const timestamp = Date.now()
    const next: Commit = { id: revisionId(text, timestamp, files), message: text, at: timestamp, files }
    commits.unshift(next)
    if (commits.length > MAX_COMMITS) commits.length = MAX_COMMITS
    for (const file of files) staged.delete(file.path)
    persist()
    return next
  }

  function contentIn(commitEntry: Commit, path: string): string | undefined {
    return commitEntry.files.find((file) => file.path === path)?.content
  }

  function find(commitId: string): Commit | undefined {
    return commits.find((commitEntry) => commitEntry.id === commitId)
  }

  return {
    get root() { return root },
    set root(newRoot: string) { root = newRoot },
    get commits() { return commits },
    isStaged,
    pruneStaged,
    stage,
    unstage,
    commit,
    contentIn,
    find,
    reset,
  }
}

function isCommit(value: unknown): value is Commit {
  if (!value || typeof value !== 'object') return false
  const commit = value as Commit
  return (
    typeof commit.id === 'string' &&
    typeof commit.message === 'string' &&
    typeof commit.at === 'number' &&
    Array.isArray(commit.files) &&
    commit.files.every((file) => file && typeof file.path === 'string' && typeof file.content === 'string')
  )
}

export function fmtAgo(timestamp: number, currentTime = Date.now()): string {
  const seconds = Math.max(0, Math.round((currentTime - timestamp) / 1000))
  if (seconds < 45) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`
  const days = Math.round(hours / 24)
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`
  return new Date(timestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

function lines(text: string): string[] {
  return text === '' ? [] : text.split('\n')
}

function lcsLength(beforeLines: string[], afterLines: string[]): number {
  let prev = new Uint32Array(afterLines.length + 1)
  let currentRows = new Uint32Array(afterLines.length + 1)
  for (let leftIndex = 1; leftIndex <= beforeLines.length; leftIndex++) {
    for (let rightIndex = 1; rightIndex <= afterLines.length; rightIndex++) {
      currentRows[rightIndex] = beforeLines[leftIndex - 1] === afterLines[rightIndex - 1] ? prev[rightIndex - 1] + 1 : Math.max(prev[rightIndex], currentRows[rightIndex - 1])
    }
    const swap = prev
    prev = currentRows
    currentRows = swap
  }
  return prev[afterLines.length]
}

function multisetStat(before: string[], after: string[]): DiffStat {
  const counts = new Map<string, number>()
  for (const line of before) counts.set(line, (counts.get(line) ?? 0) + 1)

  let added = 0
  for (const line of after) {
    const left = counts.get(line) ?? 0
    if (left > 0) counts.set(line, left - 1)
    else added += 1
  }

  let removed = 0
  for (const left of counts.values()) removed += left
  return { added, removed }
}

export function diffStat(before: string, after: string): DiffStat {
  if (before === after) return { added: 0, removed: 0 }
  const beforeLines = lines(before)
  const afterLines = lines(after)
  if (!beforeLines.length) return { added: afterLines.length, removed: 0 }
  if (!afterLines.length) return { added: 0, removed: beforeLines.length }

  if (beforeLines.length * afterLines.length > LCS_CELL_CAP) return multisetStat(beforeLines, afterLines)

  const common = lcsLength(beforeLines, afterLines)
  return { added: afterLines.length - common, removed: beforeLines.length - common }
}

export * from './constants'
