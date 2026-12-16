// DEV-only helper: uncommitted line stats per workspace file, resolved through
// the host bridge (the same /api/host/git-status the SCM view uses). The map
// returned is keyed by workspace path (`${root.name}/${rel}`) and covers every
// file git reports as modified, relative to whatever repo encloses it.
import { BASE, BRIDGE } from './constants'
import { hostRootOf } from './host-fs'

export interface GitStat { added: number; removed: number }
export type GitStatMap = Record<string, GitStat>
type WorkspaceRoot = { name: string; handle?: FileSystemDirectoryHandle | null; hostPath?: string }

function hostRelativeKeys(hostRoot: string, rootName: string, absolutePath: string): string[] | null {
  const rootSegs = hostRoot.split('/').filter(Boolean)
  const absSegs = absolutePath.split('/').filter(Boolean)
  let i = 0
  while (i < rootSegs.length && i < absSegs.length && rootSegs[i] === absSegs[i]) i++
  if (i !== rootSegs.length) return null
  const rest = absSegs.slice(i)
  if (rest.length === 0) return null
  const rel = rest.join('/')
  return rootName ? [`${rootName}/${rel}`, rel] : [rel]
}

function workspacePathToAbs(roots: WorkspaceRoot[], wsPath: string): string | null {
  for (const root of roots) {
    const hostRoot = root.hostPath ?? hostRootOf(root.handle ?? null)
    if (!hostRoot) continue
    const name = root.name ?? ''
    if (name && (wsPath === name || wsPath.startsWith(`${name}/`))) {
      const rel = wsPath === name ? '' : wsPath.slice(name.length + 1)
      return rel ? `${hostRoot}/${rel}` : hostRoot
    }
    // Single unnamed root: paths are relative to it directly.
    if (roots.length === 1 && !name) return `${hostRoot}/${wsPath}`
  }
  // Fallback: a single root whose name does not prefix the path.
  if (roots.length === 1) {
    const hostRoot = roots[0].hostPath ?? hostRootOf(roots[0].handle ?? null)
    if (hostRoot) return `${hostRoot}/${wsPath}`
  }
  return null
}

export async function gitNumstat(roots: WorkspaceRoot[], paths: string[]): Promise<GitStatMap> {
  const out: GitStatMap = {}
  if (!BRIDGE) return out
  const seenRepos = new Set<string>()
  const probes = new Set<string>()
  for (const wsPath of paths) {
    const abs = workspacePathToAbs(roots, wsPath)
    if (!abs) continue
    const slash = abs.lastIndexOf('/')
    probes.add(slash > 0 ? abs.slice(0, slash) : abs)
  }
  for (const probeDir of probes) {
    try {
      const res = await fetch(`${BASE}/api/host/git-status?path=${encodeURIComponent(probeDir)}`)
      if (!res.ok) continue
      const data = await res.json()
      if (!data || data.repo !== true || typeof data.root !== 'string') continue
      const repoRoot = String(data.root).replace(/\/+$/, '')
      if (seenRepos.has(repoRoot)) continue
      seenRepos.add(repoRoot)
      const addEntry = (relPath: string, added: number, removed: number): void => {
        if (!relPath || relPath.startsWith('/')) return
        for (const r of roots) {
          const hostRoot = r.hostPath ?? hostRootOf(r.handle ?? null)
          if (!hostRoot) continue
          const keys = hostRelativeKeys(hostRoot, r.name ?? '', `${repoRoot}/${relPath}`)
          if (!keys) continue
          for (const key of keys) {
            const prev = out[key] ?? { added: 0, removed: 0 }
            prev.added += added
            prev.removed += removed
            out[key] = prev
          }
        }
      }
      for (const entry of [...(data.staged ?? []), ...(data.unstaged ?? [])]) {
        if (!entry || typeof entry.path !== 'string') continue
        addEntry(entry.path, Number(entry.added) || 0, Number(entry.removed) || 0)
      }
    } catch {
      // Bridge unreachable — leave the entry out.
    }
  }
  return out
}
