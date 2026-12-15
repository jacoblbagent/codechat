/**
 * Host bridge for the dev server: file IO, git, sessions under /api/host/*.
 *
 * The IDE opens folders with the File System Access picker, which browses the
 * machine the *browser* runs on. When CodeChat is reached from another computer
 * (Tailscale, another laptop) or from a browser that has no picker, that machine
 * is not this one — so nothing under ~/Code is reachable. This middleware
 * exposes this host's tree under `/api/host/*` instead.
 *
 * It is a dev-server plugin only (`apply: 'serve'`): a static build has no
 * server and falls back to the picker. Every path is resolved and confined to
 * `$HOME` (override with `CODECHAT_ROOT`), so `..` and symlinks cannot walk out
 * of it, and symlinked directories are not descended into.
 */

import { existsSync, promises as fsp, realpathSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as os from 'node:os'
import * as path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'

const execFileP = promisify(execFile)

const MAX_FILE = 2 * 1024 * 1024   // a deep link must reach a big single-file app too
const MAX_TOTAL = 24 * 1024 * 1024
const MAX_FILES = 6000
/** Path-only listing (no file reads) for lazily-loaded trees such as node_modules. */
const MAX_PATHS = 40000

/** Folders that are never worth walking — the same list the client uses. */
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', '.venv', 'venv',
  '__pycache__', '.cache', 'coverage', '.turbo', '.gradle', 'target',
])

const BINARY_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico', 'bmp', 'tiff',
  'mp3', 'wav', 'ogg', 'flac', 'm4a', 'mp4', 'mov', 'webm', 'mkv', 'avi',
  'zip', 'gz', 'tar', 'rar', '7z', 'bz2', 'xz', 'pdf', 'woff', 'woff2',
  'ttf', 'otf', 'eot', 'exe', 'dll', 'so', 'dylib', 'bin', 'wasm', 'class',
  'jar', 'db', 'sqlite', 'sqlite3', 'lock', 'pyc',
])

interface TreeFile {
  path: string
  content: string
  /** Binary files carry no content — the client shows them dimmed, not editable. */
  binary?: boolean
}

export function resolveSharedRoot(): string {
  const configured = process.env.CODECHAT_ROOT
  const base = configured ? path.resolve(configured) : os.homedir()
  try {
    return realpathSync(base)
  } catch {
    return base
  }
}

function pathWithinRoot(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + path.sep)
}

/**
 * Resolve a client-supplied path against the root and refuse anything that
 * lands outside it. A path that does not exist yet (a new file or folder) is
 * judged by its nearest existing parent, which is also where a symlink would
 * have to be for the escape to work.
 */
export function confineToRoot(root: string, input: string): string {
  const target = path.resolve(root, input || '.')
  let real: string
  try {
    real = realpathSync(target)
  } catch {
    try {
      real = path.join(realpathSync(path.dirname(target)), path.basename(target))
    } catch {
      throw Object.assign(new Error('No such folder'), { status: 404 })
    }
  }
  if (!pathWithinRoot(root, real)) {
    throw Object.assign(new Error('That path is outside the shared root'), { status: 403 })
  }
  return real
}

function hasBinaryExtension(name: string): boolean {
  const dotIndex = name.lastIndexOf('.')
  return dotIndex >= 0 && BINARY_EXT.has(name.slice(dotIndex + 1).toLowerCase())
}

function looksBinaryContent(text: string): boolean {
  return text.includes('\u0000')
}

function readJsonBody(request: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_TOTAL) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8')
      if (!rawBody) return resolve({})
      try {
        resolve(JSON.parse(rawBody))
      } catch {
        reject(Object.assign(new Error('Body must be JSON'), { status: 400 }))
      }
    })
    request.on('error', reject)
  })
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  response.statusCode = status
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.end(payload)
}

/** Walk a folder on this host, skipping what the editor could not use anyway. */
async function readFolderTree(root: string, directoryPath: string): Promise<{ files: TreeFile[]; skipped: number; skippedDirs: string[] }> {
  const files: TreeFile[] = []
  const skippedDirs: string[] = []
  let skipped = 0
  let total = 0

  const walk = async (current: string, prefix: string): Promise<void> => {
    let entries
    try {
      entries = await fsp.readdir(current, { withFileTypes: true })
    } catch {
      skipped++
      return
    }
    for (const entry of entries) {
      if (files.length >= MAX_FILES || total >= MAX_TOTAL) {
        skipped++
        continue
      }
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) {
        skipped++
        continue
      }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) {
          // Remember node_modules locations so the client can lazy-load them.
          if (entry.name === 'node_modules') skippedDirs.push(relativePath)
          skipped++
          continue
        }
        await walk(path.join(current, entry.name), relativePath)
        continue
      }
      if (!entry.isFile()) {
        skipped++
        continue
      }
      const full = path.join(current, entry.name)
      if (hasBinaryExtension(entry.name)) {
        // Binary files are listed but not read — the client shows them dimmed.
        files.push({ path: relativePath, content: '', binary: true })
        continue
      }
      try {
        const info = await fsp.stat(full)
        if (info.size > MAX_FILE) {
          skipped++
          continue
        }
        const content = await fsp.readFile(full, 'utf8')
        if (looksBinaryContent(content)) {
          files.push({ path: relativePath, content: '', binary: true })
          continue
        }
        total += content.length
        files.push({ path: relativePath, content })
      } catch {
        skipped++
      }
    }
  }

  await walk(directoryPath, '')
  return { files, skipped, skippedDirs }
}

/**
 * Recursive path listing with no file reads — used for node_modules, where the
 * client needs the shape of the tree (for the explorer) but content per file on
 * demand. Unlike readFolderTree this descends into node_modules itself, but still
 * skips the other noise dirs and never follows symlinks.
 */
async function walkFilePaths(root: string, directoryPath: string): Promise<{ files: Array<{ path: string; binary?: boolean }>; skipped: number; truncated: boolean }> {
  const files: Array<{ path: string; binary?: boolean }> = []
  let skipped = 0
  let truncated = false
  const walk = async (current: string, prefix: string): Promise<void> => {
    if (truncated) return
    let entries
    try {
      entries = await fsp.readdir(current, { withFileTypes: true })
    } catch {
      skipped++
      return
    }
    for (const entry of entries) {
      if (files.length >= MAX_PATHS) {
        truncated = true
        return
      }
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) {
        skipped++
        continue
      }
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && SKIP_DIRS.has(entry.name)) {
          skipped++
          continue
        }
        await walk(path.join(current, entry.name), relativePath)
        continue
      }
      if (!entry.isFile()) {
        skipped++
        continue
      }
      const extension = path.extname(entry.name).slice(1).toLowerCase()
      if (BINARY_EXT.has(extension)) files.push({ path: relativePath, binary: true })
      else files.push({ path: relativePath })
    }
  }
  await walk(directoryPath, '')
  return { files, skipped, truncated }
}

/* ── git ─────────────────────────────────────────────────────────────
   The Source Control panel shows the repository the workspace lives in —
   real `git` output, not a reconstruction. Every route takes a directory
   (confined like every other route) and answers for the repository that
   contains it; file paths are workspace-relative and may never escape the
   directory the client asked about. */

const GIT_TIMEOUT = 20000

async function runGit(directoryPath: string, args: string[]): Promise<string> {
  const { stdout } = await execFileP('git', ['-C', directoryPath, ...args], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: GIT_TIMEOUT,
  })
  return stdout
}

/** `git show <spec>` that reports a missing object as null instead of throwing. */
async function gitShowOrNull(topLevelPath: string, spec: string): Promise<string | null> {
  try {
    return await runGit(topLevelPath, ['show', spec])
  } catch {
    return null
  }
}

/** The repository toplevel for a directory, or null when it is not in one. */
async function gitToplevel(directoryPath: string): Promise<string | null> {
  try {
    const topLevelPath = (await runGit(directoryPath, ['rev-parse', '--show-toplevel'])).trim()
    return topLevelPath || null
  } catch {
    return null
  }
}

/** A client-supplied file path resolved inside `dir`, or a 400 error. */
function confineRelativePath(directoryPath: string, relativePath: string): string {
  if (!relativePath || path.isAbsolute(relativePath)) {
    throw Object.assign(new Error('file must be a relative path'), { status: 400 })
  }
  const absolutePath = path.resolve(directoryPath, relativePath)
  if (!pathWithinRoot(directoryPath, absolutePath)) {
    throw Object.assign(new Error('file escapes the workspace'), { status: 400 })
  }
  return absolutePath
}

/** Relative, posix-separated path of `abs` inside the repo toplevel. */
function repoRelativePath(topLevelPath: string, absolutePath: string): string {
  return path.relative(topLevelPath, absolutePath).split(path.sep).join('/')
}

interface GitFileEntry {
  path: string
  origPath?: string
  status: string
  added: number
  removed: number
}

/** Parse `git status --porcelain=v1 --branch -z` into branch info and entries. */
function parseGitStatus(rawStatus: string): {
  branch: string
  upstream: string
  ahead: number
  behind: number
  entries: Array<{ xy: string; path: string; origPath?: string }>
} {
  const tokens = rawStatus.split('\0')
  let branch = ''
  let upstream = ''
  let ahead = 0
  let behind = 0
  const entries: Array<{ xy: string; path: string; origPath?: string }> = []
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (!token) continue
    if (token.startsWith('## ')) {
      // `main`, `main...origin/main`, `main...origin/main [ahead 2, behind 1]`,
      // or `No commits yet on main` before the first commit.
      let head = token.slice(3)
      const aheadM = head.match(/ahead (\d+)/)
      const behindM = head.match(/behind (\d+)/)
      ahead = aheadM ? Number(aheadM[1]) : 0
      behind = behindM ? Number(behindM[1]) : 0
      head = head.replace(/\s*\[[^\]]*\]\s*$/, '')
      const noCommits = head.match(/^No commits yet on (.+)$/)
      if (noCommits) {
        branch = noCommits[1]
      } else {
        const separator = head.indexOf('...')
        if (separator >= 0) {
          branch = head.slice(0, separator)
          upstream = head.slice(separator + 3)
        } else {
          branch = head
        }
      }
      continue
    }
    const xyCode = token.slice(0, 2)
    let pathName = token.slice(3)
    let origPath: string | undefined
    if (xyCode.includes('R') || xyCode.includes('C')) {
      origPath = tokens[++index]
    }
    entries.push({ xy: xyCode, path: pathName, origPath })
  }
  return { branch, upstream, ahead, behind, entries }
}

/** Parse `git diff [--cached] --numstat -z` into per-path added/removed counts. */
function parseGitNumstat(rawNumstat: string): Map<string, { added: number; removed: number }> {
  const numstatMap = new Map<string, { added: number; removed: number }>()
  const tokens = rawNumstat.split('\0')
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (!token) continue
    const match = token.match(/^(\d+|-)\t(\d+|-)\t([\s\S]*)$/)
    if (!match) continue
    let pathName = match[3]
    if (pathName === '') {
      // Rename: `added\tremoved\t\0old\0new\0`
      index++ // old path
      pathName = tokens[++index] ?? ''
    }
    numstatMap.set(pathName, {
      added: match[1] === '-' ? 0 : Number(match[1]),
      removed: match[2] === '-' ? 0 : Number(match[2]),
    })
  }
  return numstatMap
}

export async function handleHostRequest(
  request: IncomingMessage,
  response: ServerResponse,
  requestUrl: URL,
  action: string,
): Promise<boolean> {
  const root = resolveSharedRoot()

  switch (action) {
    case 'info': {
      sendJson(response, 200, { root, name: path.basename(root) || root, home: root })
      return true
    }

    case 'list': {
      const directoryPath = confineToRoot(root, requestUrl.searchParams.get('path') || '')
      const entries = await fsp.readdir(directoryPath, { withFileTypes: true })
      const dirs = entries
        .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
        .map((entry) => ({ name: entry.name, path: path.join(directoryPath, entry.name) }))
        .sort((firstEntry, secondEntry) => firstEntry.name.localeCompare(secondEntry.name, undefined, { numeric: true }))
      sendJson(response, 200, { path: directoryPath, parent: pathWithinRoot(root, directoryPath) && directoryPath !== root ? path.dirname(directoryPath) : null, entries: dirs })
      return true
    }

    case 'tree': {
      const directoryPath = confineToRoot(root, requestUrl.searchParams.get('path') || '')
      const { files, skipped, skippedDirs } = await readFolderTree(root, directoryPath)
      sendJson(response, 200, { root: directoryPath, name: path.basename(directoryPath) || directoryPath, files, skipped, skippedDirs })
      return true
    }

    case 'paths': {
      const directoryPath = confineToRoot(root, requestUrl.searchParams.get('path') || '')
      const { files, skipped, truncated } = await walkFilePaths(root, directoryPath)
      sendJson(response, 200, { root: directoryPath, name: path.basename(directoryPath) || directoryPath, files, skipped, truncated })
      return true
    }

    case 'read': {
      const file = confineToRoot(root, requestUrl.searchParams.get('path') || '')
      const info = await fsp.stat(file)
      if (!info.isFile()) throw Object.assign(new Error('Not a file'), { status: 400 })
      if (info.size > MAX_FILE) throw Object.assign(new Error('File is too large to open'), { status: 413 })
      response.statusCode = 200
      response.setHeader('Content-Type', 'application/octet-stream')
      response.setHeader('Cache-Control', 'no-store')
      response.end(await fsp.readFile(file))
      return true
    }

    /**
     * A deep link from another app (`?open=<absolute path>`): name the file AND
     * the repository that holds it, so the client loads one repo tree and reveals
     * one tab. Resolving the repo here, not in the browser, is what keeps a link
     * from having to walk all of `$HOME` to find a folder to open. A file with no
     * `.git` above it falls back to its own directory.
     */
    case 'open': {
      const file = confineToRoot(root, requestUrl.searchParams.get('path') || '')
      const info = await fsp.stat(file)
      if (!info.isFile()) throw Object.assign(new Error('Not a file'), { status: 400 })
      let repo = path.dirname(file)
      for (let directoryPath = path.dirname(file); pathWithinRoot(root, directoryPath); directoryPath = path.dirname(directoryPath)) {
        // A .git at the bridge root itself (home is a repo on this box) is not a
        // project — stop there and hand back the file's own folder instead of
        // loading the whole home tree as the workspace.
        if (directoryPath !== root && existsSync(path.join(directoryPath, '.git'))) {
          repo = directoryPath
          break
        }
        if (directoryPath === root) break
      }
      sendJson(response, 200, {
        file,
        root: repo,
        path: path.relative(repo, file).split(path.sep).join('/'),
      })
      return true
    }

    case 'write': {
      if (request.method !== 'POST') throw Object.assign(new Error('POST required'), { status: 405 })
      const body = await readJsonBody(request)
      const file = confineToRoot(root, String(body.path ?? ''))
      await fsp.mkdir(path.dirname(file), { recursive: true })
      if (typeof body.contentBase64 === 'string') {
        const data = Buffer.from(body.contentBase64, 'base64')
        await fsp.writeFile(file, data)
        sendJson(response, 200, { path: file, bytes: data.byteLength })
        return true
      }
      if (typeof body.content !== 'string') {
        throw Object.assign(new Error('content must be a string or contentBase64'), { status: 400 })
      }
      await fsp.writeFile(file, body.content, 'utf8')
      sendJson(response, 200, { path: file, bytes: Buffer.byteLength(body.content) })
      return true
    }

    case 'mkdir': {
      if (request.method !== 'POST') throw Object.assign(new Error('POST required'), { status: 405 })
      const body = await readJsonBody(request)
      const directoryPath = confineToRoot(root, String(body.path ?? ''))
      await fsp.mkdir(directoryPath, { recursive: true })
      sendJson(response, 200, { path: directoryPath })
      return true
    }

    // File deletion is the default; directory deletion must be explicit. An
    // empty directory can go without `recursive`, while a non-empty one needs
    // the caller to say so (the agent tool requires recursive: true).
    case 'delete': {
      if (request.method !== 'POST') throw Object.assign(new Error('POST required'), { status: 405 })
      const body = await readJsonBody(request)
      const file = confineToRoot(root, String(body.path ?? ''))
      if (file === root) throw Object.assign(new Error('Refusing to delete the root'), { status: 400 })
      const info = await fsp.lstat(file)
      if (info.isDirectory()) {
        if (body.recursive === true) await fsp.rm(file, { recursive: true, force: false })
        else await fsp.rmdir(file)
      } else {
        await fsp.unlink(file)
      }
      sendJson(response, 200, { path: file })
      return true
    }

    /**
     * Rename a file or folder in place (same parent directory). Used by the
     * explorer's Rename action through the host handles' move(). Refuses to
     * overwrite an existing entry and refuses to move the root.
     */
    case 'rename': {
      if (request.method !== 'POST') throw Object.assign(new Error('POST required'), { status: 405 })
      const body = await readJsonBody(request)
      const from = confineToRoot(root, String(body.from ?? ''))
      const toPath = confineToRoot(root, String(body.to ?? ''))
      if (from === root || toPath === root) throw Object.assign(new Error('Refusing to rename the root'), { status: 400 })
      if (path.dirname(from) !== path.dirname(toPath)) {
        throw Object.assign(new Error('Rename must stay in the same folder'), { status: 400 })
      }
      // No overwrite — fail before touching anything.
      try {
        await fsp.lstat(toPath)
        throw Object.assign(new Error('An entry with that name already exists'), { status: 409 })
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      }
      await fsp.rename(from, toPath)
      sendJson(response, 200, { from, to: toPath })
      return true
    }

    // Shared chat-session store (Electron and the tailnet browser are
    // different origins with separate localStorage; this file is the bridge).
    case 'sessions': {
      const file = path.join(root, '.codechat', 'sessions.json')
      if (request.method === 'GET') {
        try {
          const rawSessions = await fsp.readFile(file, 'utf8')
          response.statusCode = 200
          response.setHeader('Content-Type', 'application/json; charset=utf-8')
          response.setHeader('Cache-Control', 'no-store')
          response.end(rawSessions)
        } catch {
          sendJson(response, 200, null)
        }
        return true
      }
      if (request.method === 'POST') {
        const body = await readJsonBody(request)
        if (!body || typeof body !== 'object' || !Array.isArray(body.sessions)) {
          throw Object.assign(new Error('Body must be a state object with a sessions array'), { status: 400 })
        }
        await fsp.mkdir(path.dirname(file), { recursive: true })
        const tempPath = `${file}.tmp`
        await fsp.writeFile(tempPath, JSON.stringify(body), 'utf8')
        await fsp.rename(tempPath, file)
        sendJson(response, 200, { ok: true })
        return true
      }
      throw Object.assign(new Error('GET or POST required'), { status: 405 })
    }

    case 'git-status': {
      const directoryPath = confineToRoot(root, requestUrl.searchParams.get('path') || '')
      const topLevelPath = await gitToplevel(directoryPath)
      if (!topLevelPath) {
        sendJson(response, 200, { repo: false })
        return true
      }
      const [statusRaw, stagedStat, worktreeStat] = await Promise.all([
        runGit(topLevelPath, ['status', '--porcelain=v1', '--branch', '-z']),
        runGit(topLevelPath, ['diff', '--cached', '--numstat', '-z']),
        runGit(topLevelPath, ['diff', '--numstat', '-z']),
      ])
      const { branch, upstream, ahead, behind, entries } = parseGitStatus(statusRaw)
      const stagedNum = parseGitNumstat(stagedStat)
      const worktreeNum = parseGitNumstat(worktreeStat)
      const staged: GitFileEntry[] = []
      const unstaged: GitFileEntry[] = []
      const untracked: GitFileEntry[] = []
      for (const entry of entries) {
        const xStatus = entry.xy[0]
        const yStatus = entry.xy[1]
        if (entry.xy === '??') {
          untracked.push({ path: entry.path, status: 'U', added: 0, removed: 0 })
          continue
        }
        if (xStatus !== ' ' && xStatus !== '.') {
          const numStats = stagedNum.get(entry.path) ?? { added: 0, removed: 0 }
          staged.push({ path: entry.path, origPath: entry.origPath, status: xStatus, ...numStats })
        }
        if (yStatus !== ' ' && yStatus !== '.') {
          const numStats = worktreeNum.get(entry.path) ?? { added: 0, removed: 0 }
          unstaged.push({ path: entry.path, origPath: entry.origPath, status: yStatus, ...numStats })
        }
      }
      const byPath = (fileEntryA: GitFileEntry, fileEntryB: GitFileEntry) => fileEntryA.path.localeCompare(fileEntryB.path)
      staged.sort(byPath)
      unstaged.sort(byPath)
      untracked.sort(byPath)
      sendJson(response, 200, {
        repo: true,
        root: topLevelPath,
        branch,
        upstream,
        ahead,
        behind,
        staged,
        unstaged,
        untracked,
      })
      return true
    }

    // The two sides of a diff, as text. `staged=1` compares HEAD against the
    // index; otherwise the index against the working tree.
    case 'git-file': {
      const directoryPath = confineToRoot(root, requestUrl.searchParams.get('path') || '')
      const topLevelPath = await gitToplevel(directoryPath)
      if (!topLevelPath) throw Object.assign(new Error('Not a git repository'), { status: 400 })
      const relativePath = String(requestUrl.searchParams.get('file') || '')
      if (!relativePath || path.isAbsolute(relativePath) || relativePath.split('/').includes('..')) {
        throw Object.assign(new Error('file must be a repo-relative path'), { status: 400 })
      }
      const staged = requestUrl.searchParams.get('staged') === '1'
      const orig = String(requestUrl.searchParams.get('orig') || '')
      if (orig && (path.isAbsolute(orig) || orig.split('/').includes('..'))) {
        throw Object.assign(new Error('orig must be a repo-relative path'), { status: 400 })
      }
      let original: string
      let modified: string
      if (staged) {
        original = (await gitShowOrNull(topLevelPath, `HEAD:${orig || relativePath}`)) ?? ''
        modified = (await gitShowOrNull(topLevelPath, `:${relativePath}`)) ?? ''
      } else {
        original = (await gitShowOrNull(topLevelPath, `:${relativePath}`)) ?? ''
        const absolutePath = path.join(topLevelPath, relativePath)
        try {
          const info = await fsp.stat(absolutePath)
          modified = info.isFile() && info.size <= MAX_FILE * 4 ? await fsp.readFile(absolutePath, 'utf8') : ''
        } catch {
          modified = '' // deleted in the working tree
        }
      }
      if (looksBinaryContent(original) || looksBinaryContent(modified)) {
        sendJson(response, 200, { binary: true, original: '', modified: '' })
        return true
      }
      sendJson(response, 200, { binary: false, original, modified })
      return true
    }

    case 'git-log': {
      const directoryPath = confineToRoot(root, requestUrl.searchParams.get('path') || '')
      const topLevelPath = await gitToplevel(directoryPath)
      if (!topLevelPath) {
        sendJson(response, 200, { commits: [] })
        return true
      }
      const limit = Math.min(Math.max(Number(requestUrl.searchParams.get('limit')) || 30, 1), 100)
      let outText = ''
      try {
        outText = await runGit(topLevelPath, ['log', `-n`, String(limit), '--pretty=format:%h%x00%s%x00%at'])
      } catch {
        outText = '' // no commits yet
      }
      const commits = outText
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [commitId, subject, commitAt] = line.split('\0')
          return { id: commitId, subject: subject ?? '', at: Number(commitAt) * 1000 }
        })
      sendJson(response, 200, { commits })
      return true
    }

    case 'git-stage':
    case 'git-unstage': {
      if (request.method !== 'POST') throw Object.assign(new Error('POST required'), { status: 405 })
      const body = await readJsonBody(request)
      const directoryPath = confineToRoot(root, String(body.path ?? ''))
      const topLevelPath = await gitToplevel(directoryPath)
      if (!topLevelPath) throw Object.assign(new Error('Not a git repository'), { status: 400 })
      const file = typeof body.file === 'string' && body.file ? String(body.file) : null
      const stage = action === 'git-stage'
      if (file) {
        if (path.isAbsolute(file) || file.split('/').includes('..')) {
          throw Object.assign(new Error('file must be a repo-relative path'), { status: 400 })
        }
        const target = path.join(topLevelPath, file)
        if (stage) await runGit(topLevelPath, ['add', '--', target])
        else {
          try {
            await runGit(topLevelPath, ['restore', '--staged', '--', target])
          } catch {
            await runGit(topLevelPath, ['reset', '-q', '--', target])
          }
        }
      } else {
        if (stage) await runGit(topLevelPath, ['add', '-A'])
        else {
          try {
            await runGit(topLevelPath, ['restore', '--staged', '.'])
          } catch {
            await runGit(topLevelPath, ['reset', '-q'])
          }
        }
      }
      sendJson(response, 200, { ok: true })
      return true
    }

    case 'git-discard': {
      if (request.method !== 'POST') throw Object.assign(new Error('POST required'), { status: 405 })
      const body = await readJsonBody(request)
      const directoryPath = confineToRoot(root, String(body.path ?? ''))
      const topLevelPath = await gitToplevel(directoryPath)
      if (!topLevelPath) throw Object.assign(new Error('Not a git repository'), { status: 400 })
      const file = String(body.file ?? '')
      if (!file || path.isAbsolute(file) || file.split('/').includes('..')) {
        throw Object.assign(new Error('file must be a repo-relative path'), { status: 400 })
      }
      // Untracked files are not in any index — discarding one means deleting it,
      // which this route refuses to do.
      try {
        await runGit(topLevelPath, ['ls-files', '--error-unmatch', '--', path.join(topLevelPath, file)])
      } catch {
        throw Object.assign(new Error('Untracked files cannot be restored — delete them manually'), { status: 400 })
      }
      await runGit(topLevelPath, ['restore', '--worktree', '--', path.join(topLevelPath, file)])
      sendJson(response, 200, { ok: true })
      return true
    }

    case 'git-commit': {
      if (request.method !== 'POST') throw Object.assign(new Error('POST required'), { status: 405 })
      const body = await readJsonBody(request)
      const directoryPath = confineToRoot(root, String(body.path ?? ''))
      const topLevelPath = await gitToplevel(directoryPath)
      if (!topLevelPath) throw Object.assign(new Error('Not a git repository'), { status: 400 })
      const message = String(body.message ?? '').trim()
      if (!message) throw Object.assign(new Error('A commit needs a message'), { status: 400 })
      try {
        const commitOutput = await runGit(topLevelPath, ['commit', '-m', message])
        sendJson(response, 200, { ok: true, output: commitOutput.trim() })
      } catch (err: any) {
        const detail = String(err?.stderr || err?.message || 'git commit failed').trim()
        sendJson(response, 400, { error: detail.split('\n').slice(0, 4).join('\n') })
      }
      return true
    }

    default:
      return false
  }
}

export function hostFsPlugin(): Plugin {
  return {
    name: 'codechat-host-fs',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const requestUrl = request.url ?? ''
        const base = server.config.base || '/'
        const pathname = new URL(requestUrl, 'http://localhost').pathname
        const prefixes = [`${base.replace(/\/$/, '')}/api/host/`, '/api/host/']
        const matchedPrefix = prefixes.find((prefix) => pathname.startsWith(prefix))
        if (!matchedPrefix) return next()

        const action = pathname.slice(matchedPrefix.length).replace(/\/$/, '')
        const parsedUrl = new URL(requestUrl, 'http://localhost')
        void handleHostRequest(request, response, parsedUrl, action).then(
          (handled) => {
            if (!handled) sendJson(response, 404, { error: `Unknown host action: ${action}` })
          },
          (err: any) => {
            const status = typeof err?.status === 'number' ? err.status : 500
            sendJson(response, status, { error: err?.message ?? 'Host filesystem error' })
          },
        )
      })
    },
  }
}
