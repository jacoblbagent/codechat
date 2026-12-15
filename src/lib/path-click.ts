/* ══════════════════════════════════════════════════════════════
   Ctrl/Cmd+click on relative paths
   ══════════════════════════════════════════════════════════════
   Pure logic for resolving the path-like token under the cursor to a
   workspace file. Kept free of Monaco imports so it can run anywhere.

   The token under the cursor must look like a path — it contains a '/',
   starts with './' or '../', or carries a known file extension — and is
   resolved against the current file's directory, or as a root-prefixed
   workspace-relative path. Extensionless tokens are tried with common
   extensions. Unresolvable tokens are ignored. */

export interface PathTokenModel {
  getLineContent(lineNumber: number): string
}

export interface PathTarget {
  roots: { name: string }[]
  get(path: string): unknown
}

const PATH_TOKEN_RE = /[.\w/-]+/g
const PATH_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|html|css|scss|less|py|rs|go|toml|ya?ml|sh|bash|zsh|sql|xml|svg|ini|txt|env|gitignore|conf|cfg|lock|yml)$/i
const PATH_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.md', '.html', '.css', '.scss', '.less', '.py', '.rs', '.go', '.toml', '.yml', '.yaml', '.sh', '.sql', '.xml', '.svg', '.ini', '.txt', '.env', '.gitignore', '.conf', '.lock']

export function joinRel(base: string, rel: string): string {
  const parts = base ? base.split('/') : []
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') { parts.pop(); continue }
    parts.push(seg)
  }
  return parts.join('/')
}

export interface PathTokenRange {
  token: string
  start: number
  end: number
}

export function pathTokenRangeAt(line: string, columnIndex: number): PathTokenRange | null {
  let best: PathTokenRange | null = null
  for (const match of line.matchAll(PATH_TOKEN_RE)) {
    const start = match.index
    const rawEnd = start + match[0].length
    if (columnIndex < start || columnIndex >= rawEnd) continue
    const token = match[0].replace(/[./]+$/, '')
    if (!token || token.startsWith('/')) continue
    const hasSlash = token.includes('/')
    const relPrefix = token.startsWith('./') || token.startsWith('../')
    const hasKnownExt = PATH_EXT_RE.test(token)
    if (!hasSlash && !relPrefix && !hasKnownExt) continue
    const candidate = { token, start, end: start + token.length }
    if (!best || token.length > best.token.length) best = candidate
  }
  return best
}

export function pathTokenAt(line: string, columnIndex: number): string | null {
  return pathTokenRangeAt(line, columnIndex)?.token ?? null
}

export function resolvePathToken(token: string, currentPath: string | null, target: PathTarget): string | null {
  if (!currentPath) return null
  const roots = target.roots
  const firstSegment = token.split('/')[0]
  const candidates: string[] = []
  if (roots.some((root) => root.name === firstSegment)) candidates.push(token)
  const parentDir = currentPath.includes('/') ? currentPath.slice(0, currentPath.lastIndexOf('/')) : ''
  if (token.startsWith('./') || token.startsWith('../')) {
    candidates.push(joinRel(parentDir, token))
  } else if (token.startsWith('/')) {
    return null
  } else if (token.includes('/')) {
    candidates.push(joinRel(parentDir, token))
    if (roots[0]) candidates.push(`${roots[0].name}/${token}`)
  } else {
    candidates.push(parentDir ? `${parentDir}/${token}` : token)
  }
  const basename = token.slice(token.lastIndexOf('/') + 1)
  const hasExtension = basename.includes('.')
  const extensions = hasExtension ? [''] : ['', ...PATH_EXTENSIONS]
  const seen = new Set<string>()
  for (const base of candidates) {
    for (const ext of extensions) {
      const candidate = base + ext
      if (seen.has(candidate)) continue
      seen.add(candidate)
      if (target.get(candidate)) return candidate
    }
    if (!hasExtension) {
      for (const ext of PATH_EXTENSIONS) {
        const candidate = `${base}/index${ext}`
        if (seen.has(candidate)) continue
        seen.add(candidate)
        if (target.get(candidate)) return candidate
      }
    }
  }
  return null
}
