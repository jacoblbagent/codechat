/* ══════════════════════════════════════════════════════════════
   Git-ignored paths set — filled by the source-control refresh.
   Paths are workspace-relative (e.g. "codechat/dist/foo.js").
   ══════════════════════════════════════════════════════════════ */

let ignored = new Set<string>()

export function setIgnoredPaths(paths: Iterable<string>): void {
  ignored = new Set(paths)
}

export function isIgnoredPath(path: string): boolean {
  if (ignored.has(path)) return true
  const parts = path.split('/')
  for (let index = 1; index < parts.length; index++) {
    if (ignored.has(parts.slice(0, index).join('/'))) return true
  }
  return false
}
