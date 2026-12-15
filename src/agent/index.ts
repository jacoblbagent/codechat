import type {
  AgentHost,
  AgentToolResult,
  AgentTools,
  ReadFileOptions,
  SearchFilesOptions,
  ToolkitDeps,
} from './types'
import { LIST_FILES_CAP, MAX_TOOL_OUTPUT, READ_BUDGET, SCOPED_LAZY_LOAD_CAP, SEARCH_LIMIT, SEARCH_SCAN_CAP } from './constants'

export type {
  Workspace,
  AgentToolResult,
  AgentHost,
  ToolkitDeps,
  AgentTools,
  ReadFileOptions,
  SearchFilesOptions,
} from './types'
export { AGENT_TOOL_DEFS } from './constants'
import { AGENT_TOOL_DEFS } from './constants'

function normAgentPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '').trim()
}

function requiredPath(path: string, label = 'path'): string {
  const normalized = normAgentPath(path)
  if (!normalized) throw new Error(`${label} is required`)
  if (normalized.includes('\u0000')) throw new Error(`${label} contains an invalid character`)
  if (normalized.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`${label} must stay inside the workspace`)
  }
  return normalized
}

function globRegExp(pattern: string): RegExp {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*')
    .replace(/\?/g, '[^/]')
  return new RegExp(`^${source}$`)
}

function isAgentVisible(path: string): boolean {
  return (
    !path.includes('/node_modules/') &&
    !path.startsWith('node_modules/') &&
    path !== 'dist-electron' &&
    !path.startsWith('dist-electron/') &&
    !path.includes('/dist-electron/')
  )
}

function ok(output: string): AgentToolResult {
  return { ok: true, output }
}

function fail(message: string): AgentToolResult {
  return { ok: false, output: `error: ${message}` }
}

export function createAgentTools(deps: ToolkitDeps): AgentTools {
  const { workspace, models, editor, scheduleAutoSave, savePath, onPathMoved, onPathsDeleted, onFileChanged } = deps

  async function persist(path: string): Promise<string> {
    if (!savePath) return ''
    try {
      await savePath(path)
      return ''
    } catch (err) {
      return ` — save to disk failed: ${(err as Error).message}`
    }
  }

  function resolveExisting(pathInput: string): string {
    const path = requiredPath(pathInput)
    const exists = (candidate: string): boolean =>
      workspace.get(candidate) !== undefined || workspace.directoryPaths().includes(candidate)
    if (exists(path)) return path
    const matches = workspace.roots
      .map((root) => `${root.name}/${path}`)
      .filter((candidate) => exists(candidate))
    if (matches.length > 1) {
      throw new Error(`${path} exists in multiple workspace roots — use a full path such as ${matches[0]}`)
    }
    return matches.length === 1 ? matches[0] : path
  }

  // Up to 3 visible paths sharing the missing path's basename (or ending with
  // it), so a wrong folder guess gets a concrete correction.
  function suggestPaths(missing: string): string {
    const base = missing.split('/').pop()?.toLowerCase() ?? ''
    if (!base) return ''
    const tail = `/${missing.toLowerCase()}`
    const candidates = workspace.paths().filter(isAgentVisible)
    const byTail = candidates.filter((candidate) => candidate.toLowerCase().endsWith(tail))
    const byBase = candidates.filter((candidate) => candidate.split('/').pop()?.toLowerCase() === base)
    const picks = [...new Set([...byTail, ...byBase])].slice(0, 3)
    return picks.length ? ` — did you mean ${picks.join(', ')}?` : ' — use find_files or list_files to see what exists'
  }

  function resolveExistingDirectory(pathInput: string): string {
    const path = pathInput.trim() ? resolveExisting(pathInput) : ''
    if (!path) return ''
    if (!workspace.directoryPaths().includes(path)) {
      if (workspace.get(path)) throw new Error(`${path} is a file, not a folder`)
      throw new Error(`no such folder: ${path}`)
    }
    return path
  }

  function resolveNew(pathInput: string): string {
    return workspace.resolveNewPath(requiredPath(pathInput))
  }

  function affectedFiles(path: string): string[] {
    const prefix = `${path}/`
    return workspace.paths().filter((candidate) => candidate === path || candidate.startsWith(prefix))
  }

  function applyAgentEdit(path: string, next: string): void {
    const file = workspace.get(path)
    const model = models.get(path)
    if (model && !model.isDisposed()) {
      const visible = model === editor.getModel()
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: next }], () => null)
      if (!visible && file) file.content = next
    } else if (file) {
      file.content = next
    }
    workspace.emit()
    scheduleAutoSave()
  }

  const agentHost: AgentHost = {
    listFiles(prefix: string): string {
      const normalizedPath = prefix.trim() ? resolveExisting(prefix) : ''
      const matchingPaths = workspace
        .paths()
        .filter((path) => !normalizedPath || path === normalizedPath || path.startsWith(`${normalizedPath}/`))
        .filter(isAgentVisible)
      if (!matchingPaths.length) return normalizedPath ? `no files under ${normalizedPath}/` : 'no files in the workspace'
      const shown = matchingPaths.slice(0, LIST_FILES_CAP).join('\n')
      return matchingPaths.length > LIST_FILES_CAP
        ? `${shown}\n… and ${matchingPaths.length - LIST_FILES_CAP} more — narrow with the prefix argument`
        : shown
    },

    listDirectory(path: string, recursive: boolean): string {
      const directory = resolveExistingDirectory(path)
      let entries: string[]
      if (recursive) {
        const prefix = directory ? `${directory}/` : ''
        const directories = workspace
          .directoryPaths()
          .filter((candidate) => candidate !== directory && candidate.startsWith(prefix))
          .map((candidate) => `${candidate}/`)
        const files = workspace.paths().filter((candidate) => candidate.startsWith(prefix))
        entries = [...directories, ...files].sort((first, second) => first.localeCompare(second))
      } else {
        entries = workspace
          .listDirectory(directory)
          .map((entry) => (entry.kind === 'directory' ? `${entry.path}/` : entry.path))
      }
      if (!entries.length) return directory ? `(empty directory: ${directory})` : '(no workspace roots)'
      const shown = entries.slice(0, LIST_FILES_CAP).join('\n')
      return entries.length > LIST_FILES_CAP
        ? `${shown}\n… and ${entries.length - LIST_FILES_CAP} more — narrow with the path argument`
        : shown
    },

    findFiles(pattern: string): string {
      const trimmed = pattern.trim()
      if (!trimmed) return 'error: pattern is required'
      const regex = globRegExp(trimmed)
      const matchingPaths = workspace.paths().filter((path) => regex.test(path) && isAgentVisible(path))
      if (!matchingPaths.length) return `no files matching "${trimmed}"`
      const shown = matchingPaths.slice(0, LIST_FILES_CAP).join('\n')
      return matchingPaths.length > LIST_FILES_CAP
        ? `${shown}\n… and ${matchingPaths.length - LIST_FILES_CAP} more — narrow the pattern`
        : shown
    },

    async readFile(path: string, options: ReadFileOptions = {}): Promise<AgentToolResult> {
      const normalizedPath = resolveExisting(path)
      const file = workspace.get(normalizedPath)
      if (!file) {
        if (workspace.directoryPaths().includes(normalizedPath)) {
          return fail(`${normalizedPath} is a folder — use list_directory`)
        }
        return fail(`no such file: ${normalizedPath}${suggestPaths(normalizedPath)}`)
      }
      if (file.binary) return fail(`${normalizedPath} is a binary file`)
      if (file.lazy) await workspace.ensureLoaded(normalizedPath)
      const text = workspace.get(normalizedPath)?.content ?? ''
      const { startLine, endLine } = options
      const ranged = startLine !== undefined || endLine !== undefined
      if (!ranged && text.length <= READ_BUDGET) return ok(text || '(empty file)')

      const lines = text.split('\n')
      const start = startLine ?? 1
      const end = Math.min(endLine ?? lines.length, lines.length)
      if (!Number.isInteger(start) || !Number.isInteger(endLine ?? end) || start < 1 || end < 1) {
        return fail('start_line and end_line must be positive integers')
      }
      if (start > end) return fail(`start_line must be <= end_line (${normalizedPath} has ${lines.length} lines)`)
      if (start > lines.length) return fail(`${normalizedPath} has ${lines.length} line${lines.length === 1 ? '' : 's'}`)
      // Page whole lines into the output budget instead of clipping mid-line,
      // and say exactly where to resume — a clipped 5k-line file was otherwise
      // unreachable past the cut.
      let shown = lines[start - 1]
      let last = start
      while (last < end && shown.length + lines[last].length + 1 <= READ_BUDGET) {
        shown += `\n${lines[last]}`
        last += 1
      }
      const footer = last < end
        ? `[lines ${start}-${last} of ${lines.length} — call read_file with start_line=${last + 1} to continue]`
        : `[lines ${start}-${last} of ${lines.length}]`
      return ok(`${shown}\n${footer}`)
    },

    async editFile(path: string, oldString: string, newString: string): Promise<AgentToolResult> {
      const normalizedPath = resolveExisting(path)
      const file = workspace.get(normalizedPath)
      if (!file) return fail(`no such file: ${normalizedPath}${suggestPaths(normalizedPath)}`)
      if (file.binary) return fail(`${normalizedPath} is binary`)
      if (!oldString) return fail('old_string must not be empty — use append_file or write_file to add text')
      if (oldString === newString) return fail('old_string and new_string are identical — nothing to change')
      if (file.lazy) await workspace.ensureLoaded(normalizedPath)
      const content = file.content
      // CRLF files: models send \n line endings; match and write in the file's own style.
      const crlf = content.includes('\r\n') && !oldString.includes('\r')
      const needle = crlf ? oldString.replace(/\n/g, '\r\n') : oldString
      const replacement = crlf ? newString.replace(/\r?\n/g, '\r\n') : newString
      const first = content.indexOf(needle)
      if (first === -1) return fail(`old_string not found in ${normalizedPath}${nearMissHint(content, oldString)}`)
      const second = content.indexOf(needle, first + needle.length)
      if (second !== -1) {
        const lineA = lineAt(content, first)
        const lineB = lineAt(content, second)
        return fail(`old_string appears more than once in ${normalizedPath} (lines ${lineA} and ${lineB}${content.indexOf(needle, second + needle.length) !== -1 ? ', …' : ''}) — include more surrounding context`)
      }
      const nextContent = content.slice(0, first) + replacement + content.slice(first + needle.length)
      applyAgentEdit(normalizedPath, nextContent)
      onFileChanged?.(normalizedPath, content, nextContent)
      const warning = await persist(normalizedPath)
      return ok(`edited ${normalizedPath} at line ${lineAt(content, first)}${warning}`)
    },

    async writeFile(path: string, content: string): Promise<AgentToolResult> {
      const target = resolveNew(path)
      if (workspace.directoryPaths().includes(target)) return fail(`${target} is a folder`)
      const existing = workspace.get(target)
      if (existing?.binary) return fail(`${target} is binary`)
      if (existing?.lazy) await workspace.ensureLoaded(target)
      if (existing) {
        applyAgentEdit(target, content)
        onFileChanged?.(target, existing.content ?? '', content)
        const warning = await persist(target)
        return ok(`overwrote ${target}${warning}`)
      }
      const where = await workspace.createFile(target, content)
      onFileChanged?.(target, '', content)
      return ok(`created ${target}${where === 'memory' ? ' (in memory only — no folder behind it)' : ''}`)
    },

    async appendFile(path: string, content: string): Promise<AgentToolResult> {
      const normalizedPath = resolveExisting(path)
      const file = workspace.get(normalizedPath)
      if (!file) return fail(`no such file: ${normalizedPath}${suggestPaths(normalizedPath)} (write_file creates new files)`)
      if (file.binary) return fail(`${normalizedPath} is binary`)
      if (file.lazy) await workspace.ensureLoaded(normalizedPath)
      const beforeAppend = workspace.get(normalizedPath)?.content ?? ''
      applyAgentEdit(normalizedPath, beforeAppend + content)
      onFileChanged?.(normalizedPath, beforeAppend, beforeAppend + content)
      const warning = await persist(normalizedPath)
      return ok(`appended ${content.length} character${content.length === 1 ? '' : 's'} to ${normalizedPath}${warning}`)
    },

    async searchFiles(query: string, options: SearchFilesOptions = {}): Promise<AgentToolResult> {
      if (!query.trim()) return fail('query is required')
      if (options.regex) {
        try {
          new RegExp(query, options.caseSensitive ? 'g' : 'gi')
        } catch (error) {
          return fail(`invalid regular expression: ${(error as Error).message}`)
        }
      }
      const scope = options.path?.trim() ? resolveExisting(options.path) : ''
      if (scope && !workspace.get(scope) && !workspace.directoryPaths().includes(scope)) {
        return fail(`no such file or folder: ${scope}`)
      }
      const limit = Math.min(Math.max(Math.floor(options.maxResults ?? SEARCH_LIMIT), 1), 200)
      const inScope = (path: string): boolean => !scope || path === scope || path.startsWith(`${scope}/`)
      // Lazy (never-opened) files have no content and were silently skipped;
      // load them when the scope is narrow enough to do it cheaply.
      if (scope) {
        const lazy = workspace.paths().filter((path) => inScope(path) && workspace.get(path)?.lazy && !workspace.get(path)?.binary)
        if (lazy.length <= SCOPED_LAZY_LOAD_CAP) {
          for (const path of lazy) await workspace.ensureLoaded(path).catch(() => undefined)
        }
      }
      // Scope BEFORE the limit: filtering after it dropped every in-scope hit
      // that sat behind `limit` out-of-scope ones.
      const hits = workspace
        .search(query, SEARCH_SCAN_CAP, {
          regex: options.regex,
          caseSensitive: options.caseSensitive,
          wholeWord: options.wholeWord,
        })
        .filter((hit) => inScope(hit.path) && isAgentVisible(hit.path))
      if (!hits.length) {
        const hint = /^\d+$/.test(query.trim())
          ? ' — search_files matches file contents, not line numbers; use read_file with start_line/end_line'
          : ' — search_files matches file contents only (use find_files for file names); try a shorter or different literal'
        return ok(`no matches for "${query}"${scope ? ` in ${scope}` : ''}${hint}`)
      }
      const rows = hits.slice(0, limit).map((searchHit) => `${searchHit.path}:${searchHit.line}: ${searchHit.text.trim().slice(0, 300)}`)
      const files = new Set(hits.map((hit) => hit.path)).size
      if (hits.length > limit) {
        const total = hits.length >= SEARCH_SCAN_CAP ? `${SEARCH_SCAN_CAP}+` : String(hits.length)
        rows.push(`… ${total} matches in ${files}${hits.length >= SEARCH_SCAN_CAP ? '+' : ''} files, showing ${limit} — narrow with path or a more specific query`)
      }
      return ok(rows.join('\n'))
    },

    async fileInfo(path: string): Promise<AgentToolResult> {
      const normalizedPath = resolveExisting(path)
      const info = await workspace.stat(normalizedPath)
      if (!info) return fail(`no such file or folder: ${normalizedPath}${suggestPaths(normalizedPath)}`)
      if (info.kind === 'file') {
        const file = workspace.get(normalizedPath)
        if (file && !file.binary && !file.lazy) {
          return ok(JSON.stringify({ ...info, lines: file.content.split('\n').length }, null, 2))
        }
      }
      return ok(JSON.stringify(info, null, 2))
    },

    async createDirectory(path: string): Promise<AgentToolResult> {
      const target = resolveNew(path)
      if (workspace.get(target)) return fail(`${target} is a file`)
      if (workspace.directoryPaths().includes(target)) return ok(`folder already exists: ${target}`)
      const where = await workspace.createFolder(target)
      return ok(`created folder ${target}${where === 'memory' ? ' (in memory only — no folder behind it)' : ''}`)
    },

    async deleteFile(path: string): Promise<AgentToolResult> {
      const normalizedPath = resolveExisting(path)
      if (!workspace.get(normalizedPath)) {
        if (workspace.directoryPaths().includes(normalizedPath)) {
          return fail(`${normalizedPath} is a folder — use delete_directory`)
        }
        return fail(`no such file: ${normalizedPath}${suggestPaths(normalizedPath)}`)
      }
      const where = await workspace.deletePath(normalizedPath, { expect: 'file' })
      onPathsDeleted?.([normalizedPath])
      scheduleAutoSave()
      return ok(`deleted ${normalizedPath}${where === 'memory' ? ' (from the in-memory workspace)' : ''}`)
    },

    async deleteDirectory(path: string, recursive: boolean): Promise<AgentToolResult> {
      const normalizedPath = resolveExistingDirectory(path)
      if (workspace.roots.some((root) => root.name === normalizedPath)) {
        return fail('the workspace root cannot be deleted')
      }
      const removedFiles = affectedFiles(normalizedPath)
      const where = await workspace.deletePath(normalizedPath, { expect: 'directory', recursive })
      onPathsDeleted?.(removedFiles)
      scheduleAutoSave()
      return ok(
        `deleted folder ${normalizedPath}${recursive ? ' and its contents' : ''}${where === 'memory' ? ' (from the in-memory workspace)' : ''}`,
      )
    },

    async movePath(source: string, destination: string): Promise<AgentToolResult> {
      const sourcePath = resolveExisting(source)
      if (!workspace.get(sourcePath) && !workspace.directoryPaths().includes(sourcePath)) {
        return fail(`no such file or folder: ${sourcePath}`)
      }
      const target = resolveNew(destination)
      const newPath = await workspace.move(sourcePath, target)
      if (newPath !== sourcePath) onPathMoved?.(sourcePath, newPath)
      scheduleAutoSave()
      return ok(`moved ${sourcePath} → ${newPath}`)
    },

    async copyPath(source: string, destination: string): Promise<AgentToolResult> {
      const sourcePath = resolveExisting(source)
      if (!workspace.get(sourcePath) && !workspace.directoryPaths().includes(sourcePath)) {
        return fail(`no such file or folder: ${sourcePath}`)
      }
      const target = resolveNew(destination)
      const newPath = await workspace.copy(sourcePath, target)
      scheduleAutoSave()
      return ok(`copied ${sourcePath} → ${newPath}`)
    },

    async renameFile(path: string, newName: string): Promise<AgentToolResult> {
      const normalizedPath = resolveExisting(path)
      const trimmedName = newName.trim()
      if (!workspace.get(normalizedPath) && !workspace.directoryPaths().includes(normalizedPath)) {
        return fail(`no such file or folder: ${normalizedPath}`)
      }
      if (!trimmedName) return fail('newName is required')
      if (trimmedName === '.' || trimmedName === '..' || trimmedName.includes('/') || trimmedName.includes('\\')) {
        return fail('newName must be a plain file or folder name, not a path')
      }
      const newPath = await workspace.rename(normalizedPath, trimmedName)
      if (newPath !== normalizedPath) onPathMoved?.(normalizedPath, newPath)
      scheduleAutoSave()
      return ok(`renamed ${normalizedPath} → ${newPath}`)
    },
  }

  return { applyAgentEdit, agentHost }
}

function clip(text: string): string {
  if (text.length <= MAX_TOOL_OUTPUT) return text
  const cut = text.lastIndexOf('\n', MAX_TOOL_OUTPUT)
  const kept = text.slice(0, cut > MAX_TOOL_OUTPUT / 2 ? cut : MAX_TOOL_OUTPUT) // end on a whole line
  const droppedLines = text.slice(kept.length).split('\n').length - 1
  return `${kept}\n… [truncated: ${text.length - kept.length} more chars, ~${droppedLines} lines — narrow the request]`
}

function lineAt(text: string, index: number): number {
  let line = 1
  for (let i = text.indexOf('\n'); i !== -1 && i < index; i = text.indexOf('\n', i + 1)) line += 1
  return line
}

// Explains a failed edit_file match: where the first line of old_string does
// occur, and whether only whitespace differs, so the retry can be exact.
function nearMissHint(content: string, oldString: string): string {
  const squash = (value: string): string => value.replace(/\s+/g, ' ').trim()
  const lines = content.split(/\r?\n/)
  const wanted = oldString.split(/\r?\n/)
  const firstLine = wanted.find((line) => line.trim())?.trim()
  if (!firstLine) return ' — read the file and copy the exact text'
  const at = lines.findIndex((line) => line.trim() === firstLine)
  if (at === -1) {
    return ' — its first line does not occur in the file either; read_file the file (or search_files for a distinctive identifier) and copy the exact text'
  }
  const window = lines.slice(at, at + wanted.length).join('\n')
  const whitespaceOnly = squash(window) === squash(oldString)
  return whitespaceOnly
    ? ` — the text at line ${at + 1} matches except for whitespace/indentation; copy it exactly from read_file (start_line=${at + 1})`
    : ` — its first line matches line ${at + 1} but later lines differ; read_file with start_line=${Math.max(1, at - 1)} and copy the exact text`
}

// Argument names small models commonly use instead of the schema's.
const ARG_ALIASES: Record<string, string[]> = {
  path: ['file_path', 'filepath', 'file', 'filename', 'directory', 'dir'],
  prefix: ['path', 'directory', 'dir'],
  old_string: ['oldString', 'old_str', 'old', 'search'],
  new_string: ['newString', 'new_str', 'new', 'replace'],
  content: ['contents', 'text', 'data'],
  start_line: ['startLine', 'start', 'line_start', 'from_line'],
  end_line: ['endLine', 'end', 'line_end', 'to_line'],
  newName: ['new_name', 'name'],
  source: ['src', 'from', 'path'],
  destination: ['dest', 'to', 'target', 'new_path'],
  case_sensitive: ['caseSensitive'],
  whole_word: ['wholeWord'],
  max_results: ['maxResults', 'limit'],
}

const TOOL_NAMES = AGENT_TOOL_DEFS.map((def) => def.function.name)

function err(message: string): AgentToolResult {
  return { ok: false, output: `error: ${message}` }
}

export async function runAgentTool(
  host: AgentHost,
  name: string,
  argsJson: string,
): Promise<AgentToolResult> {
  let args: Record<string, unknown>
  try {
    args = argsJson.trim() ? (JSON.parse(argsJson) as Record<string, unknown>) : {}
  } catch {
    return err(`invalid JSON arguments: ${argsJson.slice(0, 200)}`)
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return err('arguments must be a JSON object')
  // Schema name first, then common aliases; models also send numbers and
  // booleans as strings ("12", "true").
  const raw = (argName: string): unknown => {
    if (args[argName] !== undefined) return args[argName]
    for (const alias of ARG_ALIASES[argName] ?? []) if (args[alias] !== undefined) return args[alias]
    return undefined
  }
  const readString = (argName: string): string | undefined => {
    const value = raw(argName)
    return typeof value === 'string' ? value : undefined
  }
  const readBoolean = (argName: string): boolean => {
    const value = raw(argName)
    return value === true || value === 'true'
  }
  const readNumber = (argName: string): number | undefined => {
    const value = raw(argName)
    const parsed = typeof value === 'string' && value.trim() ? Number(value) : value
    return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined
  }

  try {
    switch (name) {
      case 'list_files':
        return { ok: true, output: clip(await host.listFiles(readString('prefix') ?? '')) }
      case 'list_directory':
        return {
          ok: true,
          output: clip(await host.listDirectory(readString('path') ?? '', readBoolean('recursive'))),
        }
      case 'find_files': {
        const pattern = readString('pattern')
        if (!pattern) return err('find_files needs "pattern"')
        return { ok: true, output: clip(await host.findFiles(pattern)) }
      }
      case 'read_file': {
        const path = readString('path')
        if (!path) return err('read_file needs "path"')
        const result = await host.readFile(path, {
          startLine: readNumber('start_line'),
          endLine: readNumber('end_line'),
        })
        return { ok: result.ok, output: clip(result.output) }
      }
      case 'edit_file': {
        const path = readString('path')
        const oldString = readString('old_string')
        const newString = readString('new_string')
        if (!path || oldString === undefined || newString === undefined)
          return err('edit_file needs "path", "old_string" and "new_string"')
        const result = await host.editFile(path, oldString, newString)
        return { ok: result.ok, output: clip(result.output) }
      }
      case 'write_file': {
        const path = readString('path')
        const content = readString('content')
        if (!path || content === undefined) return err('write_file needs "path" and "content"')
        const result = await host.writeFile(path, content)
        return { ok: result.ok, output: clip(result.output) }
      }
      case 'append_file': {
        const path = readString('path')
        const content = readString('content')
        if (!path || content === undefined) return err('append_file needs "path" and "content"')
        const result = await host.appendFile(path, content)
        return { ok: result.ok, output: clip(result.output) }
      }
      case 'search_files': {
        const query = readString('query')
        if (!query) return err('search_files needs "query"')
        const result = await host.searchFiles(query, {
          path: readString('path'),
          regex: readBoolean('regex'),
          caseSensitive: readBoolean('case_sensitive'),
          wholeWord: readBoolean('whole_word'),
          maxResults: readNumber('max_results'),
        })
        return { ok: result.ok, output: clip(result.output) }
      }
      case 'file_info': {
        const path = readString('path')
        if (!path) return err('file_info needs "path"')
        const result = await host.fileInfo(path)
        return { ok: result.ok, output: clip(result.output) }
      }
      case 'create_directory': {
        const path = readString('path')
        if (!path) return err('create_directory needs "path"')
        const result = await host.createDirectory(path)
        return { ok: result.ok, output: clip(result.output) }
      }
      case 'delete_file': {
        const path = readString('path')
        if (!path) return err('delete_file needs "path"')
        const result = await host.deleteFile(path)
        return { ok: result.ok, output: clip(result.output) }
      }
      case 'delete_directory': {
        const path = readString('path')
        if (!path) return err('delete_directory needs "path"')
        const result = await host.deleteDirectory(path, readBoolean('recursive'))
        return { ok: result.ok, output: clip(result.output) }
      }
      case 'move_path': {
        const source = readString('source')
        const destination = readString('destination')
        if (!source || !destination) return err('move_path needs "source" and "destination"')
        const result = await host.movePath(source, destination)
        return { ok: result.ok, output: clip(result.output) }
      }
      case 'copy_path': {
        const source = readString('source')
        const destination = readString('destination')
        if (!source || !destination) return err('copy_path needs "source" and "destination"')
        const result = await host.copyPath(source, destination)
        return { ok: result.ok, output: clip(result.output) }
      }
      case 'rename_file': {
        const path = readString('path')
        const newName = readString('newName')
        if (!path || !newName) return err('rename_file needs "path" and "newName"')
        const result = await host.renameFile(path, newName)
        return { ok: result.ok, output: clip(result.output) }
      }
      default:
        return err(`unknown tool "${name}" — available tools: ${TOOL_NAMES.join(', ')}`)
    }
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e))
  }
}