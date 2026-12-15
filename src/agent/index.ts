import type {
  AgentHost,
  AgentToolResult,
  AgentTools,
  ReadFileOptions,
  SearchFilesOptions,
  ToolkitDeps,
} from './types'
import { LIST_FILES_CAP, MAX_TOOL_OUTPUT, SEARCH_LIMIT } from './constants'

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
      if (!file) return fail(`no such file: ${normalizedPath} — use list_files to see what exists`)
      if (file.binary) return fail(`${normalizedPath} is a binary file`)
      if (file.lazy) await workspace.ensureLoaded(normalizedPath)
      const text = workspace.get(normalizedPath)?.content ?? ''
      const { startLine, endLine } = options
      if (startLine === undefined && endLine === undefined) return ok(text || '(empty file)')

      const lines = text.split('\n')
      const start = startLine ?? 1
      const end = endLine ?? lines.length
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < 1) {
        return fail('start_line and end_line must be positive integers')
      }
      if (start > end) return fail('start_line must be less than or equal to end_line')
      if (start > lines.length) return fail(`${normalizedPath} has ${lines.length} line${lines.length === 1 ? '' : 's'}`)
      return ok(lines.slice(start - 1, Math.min(end, lines.length)).join('\n'))
    },

    async editFile(path: string, oldString: string, newString: string): Promise<AgentToolResult> {
      const normalizedPath = resolveExisting(path)
      const file = workspace.get(normalizedPath)
      if (!file) return fail(`no such file: ${normalizedPath}`)
      if (file.binary) return fail(`${normalizedPath} is binary`)
      if (!oldString) return fail('old_string must not be empty')
      if (file.lazy) await workspace.ensureLoaded(normalizedPath)
      const content = file.content
      const first = content.indexOf(oldString)
      if (first === -1) {
        return fail(`old_string not found in ${normalizedPath} — read the file and copy the exact text`)
      }
      if (content.indexOf(oldString, first + Math.max(oldString.length, 1)) !== -1) {
        return fail(`old_string appears more than once in ${normalizedPath} — include more surrounding context`)
      }
      const nextContent = content.slice(0, first) + newString + content.slice(first + oldString.length)
      applyAgentEdit(normalizedPath, nextContent)
      onFileChanged?.(normalizedPath, content, nextContent)
      const warning = await persist(normalizedPath)
      return ok(`edited ${normalizedPath}${warning}`)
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
      if (!file) return fail(`no such file: ${normalizedPath}`)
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
      const hits = workspace
        .search(query, limit, {
          regex: options.regex,
          caseSensitive: options.caseSensitive,
          wholeWord: options.wholeWord,
        })
        .filter((hit) => !scope || hit.path === scope || hit.path.startsWith(`${scope}/`))
      if (!hits.length) return ok('no matches')
      return ok(hits.map((searchHit) => `${searchHit.path}:${searchHit.line}: ${searchHit.text.trim()}`).join('\n'))
    },

    async fileInfo(path: string): Promise<AgentToolResult> {
      const normalizedPath = resolveExisting(path)
      const info = await workspace.stat(normalizedPath)
      if (!info) return fail(`no such file or folder: ${normalizedPath}`)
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
        return fail(`no such file: ${normalizedPath}`)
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
  return text.length > MAX_TOOL_OUTPUT ? `${text.slice(0, MAX_TOOL_OUTPUT)}\n… [truncated at ${MAX_TOOL_OUTPUT} chars]` : text
}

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
  const readString = (argName: string): string | undefined =>
    typeof args[argName] === 'string' ? (args[argName] as string) : undefined
  const readBoolean = (argName: string): boolean => args[argName] === true
  const readNumber = (argName: string): number | undefined =>
    typeof args[argName] === 'number' && Number.isFinite(args[argName]) ? (args[argName] as number) : undefined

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
        return err(`unknown tool "${name}"`)
    }
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e))
  }
}