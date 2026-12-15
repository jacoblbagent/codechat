/* ══════════════════════════════════════════════════════════════
   Source control — changes, staging, commits, history
   ══════════════════════════════════════════════════════════════

   A static browser IDE has no repository to talk to, so this does not pretend to
   be git — `src/source-control/index.ts` says exactly what a commit is here and what it is not.
   What the panel can honour is the workflow around it: which files have moved
   away from their last saved or committed content, which of those are staged for
   the next commit, the commit itself, and the history of what was committed.

   In a host-folder workspace (dev server) the same panel is backed by real git:
   `git status --porcelain` for changes, `git diff` for the diff tab, `git commit`
   for commits, `git log` for history. The localStorage stand-in is only used when
   there is no repository (or no bridge, e.g. a static build).
   ══════════════════════════════════════════════════════════════ */

import { fmtAgo, createRepo, diffStat, type Commit, type CommitFile } from './index'
import type {
  DiffArgs,
  GitHistoryEntry,
  GitPhase,
  GitState,
  ScmChange,
} from './types'
import type { GitFileEntry } from '../host/types'
import { confirmAction, toast } from '../ui'
import {
  tabState,
  isDiffId,
  diffTabInfo,
  openFile,
  closeTab,
  renderTabs,
  hideMarkdownPreview,
  hideHtmlPreview,
  DIFF_PREFIX,
} from '../tabs'
import { closeDrawers } from '../layout'
import { monaco, languageFor, fileIcon, folderIcon } from '../monaco'
import {
  hostReadFile,
  gitIgnored,
  gitStatus,
  gitLog,
  gitCommit,
  gitStage,
  gitUnstage,
  gitDiscard,
  gitFileDiff,
  hostRootOf,
} from '../host/host-fs'
import { setIgnoredPaths } from '../explorer/ignored'
import {
  OPEN_FILE_ICON,
  GIT_REFRESH_DEBOUNCE_MS,
  DIFF_REFRESH_DEBOUNCE_MS,
  GIT_STATUS_TITLE,
} from './constants'
import type { WsFile } from '../workspace'
import type { Workspace } from '../tabs/types'
import type { monaco as monacoType } from '../monaco'

export interface ScmElements {
  scmList: HTMLElement
  scmEmpty: HTMLElement
  scmMessage: HTMLTextAreaElement | null
  scmCommit: HTMLButtonElement | null
  scmCommitNote: HTMLElement | null
  scmLegal: HTMLElement | null
  scmEmptyTitle: HTMLElement | null
  scmEmptyHint: HTMLElement | null
  diffView: HTMLElement | null
  diffTitle: HTMLElement | null
  diffKind: HTMLElement | null
  diffEditor: HTMLElement | null
  diffOpenFile: HTMLButtonElement | null
  diffClose: HTMLButtonElement | null
  sbBranchName: HTMLElement | null
  sbLang: HTMLElement | null
  sbIndent: HTMLElement | null
  welcome: HTMLElement | null
}

export interface SourceControlDeps {
  elements: ScmElements
  workspace: Workspace
  models: Map<string, monacoType.editor.ITextModel>
  editor: monacoType.editor.IStandaloneCodeEditor
  renderTree: () => void
  savePath: (path: string) => Promise<'disk' | 'memory'>
  closeSettings: () => void
  closeSettingsJson: () => void
  syncChatActiveFile: () => void
}

export interface SourceControl {
  renderScm: () => void
  refreshGit: () => Promise<void>
  refreshGitSoon: () => void
  refreshActiveDiffSoon: () => void
  scmChangedFiles: () => WsFile[]
  syncBranchLabel: () => void
  openGitDiffTab: (repoPath: string, staged: boolean, keepFocus?: boolean, origPath?: string) => Promise<void>
  hideDiffView: () => void
  resetForNewFolder: () => void
}

export function createSourceControl(deps: SourceControlDeps): SourceControl {
  const { elements, workspace, models, editor, renderTree, savePath } = deps

  const repo = createRepo()
  const expandedCommits = new Set<string>()
  let gitState: GitState | null = null
  let gitHistory: GitHistoryEntry[] = []
  let historyCollapsed = true
  let gitPhase: GitPhase = 'unknown'
  let gitRefreshing = false
  let gitSerialized = ''
  let gitRefreshTimer: number | null = null
  let diffRefreshTimer: number | null = null
  let diffEditor: monacoType.editor.IStandaloneDiffEditor | null = null
  let diffModels: { original: monacoType.editor.ITextModel; modified: monacoType.editor.ITextModel } | null = null
  let activeDiffArgs: DiffArgs | null = null

  /* ── local (non-git) changes ─────────────────────────────── */

  function scmChangedFiles(): WsFile[] {
    const outFiles: WsFile[] = []
    for (const file of workspace.files.values()) {
      if (!file.binary && workspace.isDirty(file.path)) outFiles.push(file)
    }
    return outFiles.sort((fileA, fileB) => fileA.path.localeCompare(fileB.path))
  }

  function scmChanges(): ScmChange[] {
    return scmChangedFiles().map((file) => ({ file, stat: diffStat(file.original, file.content) }))
  }

  function syncRepo(changed: WsFile[]): void {
    if (repo.root !== workspace.identity) repo.reset(workspace.identity)
    repo.pruneStaged(changed.map((scmChange) => scmChange.path))
  }

  function scmWriteBuffer(path: string, content: string, label: string): void {
    const model = models.get(path)
    if (model && !model.isDisposed()) {
      editor.pushUndoStop()
      editor.executeEdits(label, [{ range: model.getFullModelRange(), text: content }])
      editor.pushUndoStop()
    }
    const file = workspace.get(path)
    if (file) file.content = content
  }

  /* ── rows ─────────────────────────────────────────────────── */

  function scmSection(title: string, count: number): HTMLElement {
    const head = document.createElement('div')
    head.className = 'scm-section'
    const label = document.createElement('span')
    label.className = 'scm-section-title'
    label.textContent = title
    const badge = document.createElement('span')
    badge.className = 'scm-section-count'
    badge.textContent = String(count)
    head.append(label, badge)
    return head
  }

  function scmSectionAction(parent: HTMLElement, label: string, title: string, actionKind: string): void {
    const buttonEl = document.createElement('button')
    buttonEl.type = 'button'
    buttonEl.className = 'mini-btn scm-section-action'
    buttonEl.dataset.scmBulk = actionKind
    buttonEl.title = title
    buttonEl.setAttribute('aria-label', title)
    buttonEl.textContent = label
    parent.appendChild(buttonEl)
  }

  function scmHistorySection(count: number): { head: HTMLElement; body: HTMLElement } {
    const head = document.createElement('button')
    head.type = 'button'
    head.className = 'scm-section scm-section-toggle'
    head.setAttribute('aria-expanded', String(!historyCollapsed))
    head.title = historyCollapsed ? 'Show commit history' : 'Hide commit history'

    const chev = document.createElement('span')
    chev.className = 'scm-section-chev' + (historyCollapsed ? '' : ' is-open')
    chev.setAttribute('aria-hidden', 'true')
    chev.innerHTML =
      '<svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3l5 5-5 5"/></svg>'

    const label = document.createElement('span')
    label.className = 'scm-section-title'
    label.textContent = 'History'
    const badge = document.createElement('span')
    badge.className = 'scm-section-count'
    badge.textContent = String(count)
    head.append(chev, label, badge)

    const body = document.createElement('div')
    body.className = 'scm-history-body'
    if (historyCollapsed) body.classList.add('is-hidden')

    head.addEventListener('click', () => {
      historyCollapsed = !historyCollapsed
      head.setAttribute('aria-expanded', String(!historyCollapsed))
      head.title = historyCollapsed ? 'Show commit history' : 'Hide commit history'
      chev.classList.toggle('is-open', !historyCollapsed)
      body.classList.toggle('is-hidden', historyCollapsed)
    })
    return { head, body }
  }

  function scmRow(change: ScmChange, staged: boolean): HTMLElement {
    const { file, stat } = change
    const rowEl = document.createElement('div')
    rowEl.className = 'scm-file'
    rowEl.dataset.path = file.path
    rowEl.title = file.path

    const mark = document.createElement('span')
    mark.className = 'scm-mark'
    mark.textContent = 'M'
    mark.title = 'Modified'

    const icon = document.createElement('span')
    icon.className = 'row-icon'
    icon.innerHTML = fileIcon(file.name)

    const name = document.createElement('span')
    name.className = 'scm-name'
    name.textContent = file.name

    const dirSpan = document.createElement('span')
    dirSpan.className = 'scm-dir'
    const slashIndex = file.path.lastIndexOf('/')
    dirSpan.textContent = slashIndex > 0 ? file.path.slice(0, slashIndex + 1) : ''

    const statEl = document.createElement('span')
    statEl.className = 'scm-stat'
    statEl.title = `${stat.added} line${stat.added === 1 ? '' : 's'} added, ${stat.removed} removed`
    if (stat.added) {
      const addedSpan = document.createElement('b')
      addedSpan.textContent = `+${stat.added}`
      statEl.appendChild(addedSpan)
    }
    if (stat.removed) {
      const removedSpan = document.createElement('i')
      removedSpan.textContent = `\u2212${stat.removed}`
      statEl.appendChild(removedSpan)
    }

    const actions = document.createElement('span')
    actions.className = 'scm-actions'
    const buttons: Array<[string, string, string]> = [
      ['open', OPEN_FILE_ICON, `Open ${file.name} in the editor`],
      staged
        ? ['unstage', '\u2212', `Unstage ${file.name}`]
        : ['stage', '+', `Stage ${file.name} for the next commit`],
      ['save', '\u2713', `Save ${file.name}`],
      ['discard', '\u21ba', `Discard changes in ${file.name}`],
    ]
    for (const [actionKind, glyph, title] of buttons) {
      const buttonEl = document.createElement('button')
      buttonEl.className = 'mini-btn'
      buttonEl.dataset.scm = actionKind
      buttonEl.title = title
      buttonEl.setAttribute('aria-label', title)
      if (glyph.startsWith('<svg')) buttonEl.innerHTML = glyph
      else buttonEl.textContent = glyph
      actions.appendChild(buttonEl)
    }

    rowEl.append(mark, icon, name, dirSpan, statEl, actions)
    return rowEl
  }

  function scmCommitRow(commit: Commit): HTMLElement {
    const open = expandedCommits.has(commit.id)
    const rowEl = document.createElement('div')
    rowEl.className = open ? 'scm-commit-entry is-open' : 'scm-commit-entry'
    rowEl.dataset.commit = commit.id

    const head = document.createElement('button')
    head.type = 'button'
    head.className = 'scm-commit-head'
    head.dataset.commitToggle = commit.id
    head.setAttribute('aria-expanded', String(open))

    const chevron = document.createElement('span')
    chevron.className = 'scm-commit-chev'
    chevron.setAttribute('aria-hidden', 'true')
    chevron.innerHTML =
      '<svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3l5 5-5 5"/></svg>'

    const idSpan = document.createElement('span')
    idSpan.className = 'scm-commit-id'
    idSpan.textContent = commit.id
    idSpan.title = `Revision ${commit.id}`

    const msgSpan = document.createElement('span')
    msgSpan.className = 'scm-commit-msg'
    msgSpan.textContent = commit.message
    msgSpan.title = commit.message

    const meta = document.createElement('span')
    meta.className = 'scm-commit-meta'
    meta.textContent = `${commit.files.length} file${commit.files.length === 1 ? '' : 's'} · ${fmtAgo(commit.at)}`

    head.append(chevron, idSpan, msgSpan, meta)
    rowEl.appendChild(head)

    if (open) {
      const files = document.createElement('div')
      files.className = 'scm-commit-files'
      for (const captured of commit.files) {
        const line = document.createElement('div')
        line.className = 'scm-commit-file'
        line.dataset.commitFile = captured.path

        const path = document.createElement('span')
        path.className = 'scm-commit-path'
        path.textContent = captured.path
        path.title = captured.path

        const restore = document.createElement('button')
        restore.type = 'button'
        restore.className = 'mini-btn'
        restore.dataset.restore = captured.path
        restore.dataset.commitId = commit.id
        restore.textContent = 'Restore'
        restore.title = `Put ${captured.path} back to what ${commit.id} recorded`
        restore.setAttribute('aria-label', restore.title)

        line.append(path, restore)
        files.appendChild(line)
      }
      rowEl.appendChild(files)
    }

    return rowEl
  }

  /* ═══════════════════════════════════════════════════════════
     Git — real git status for the open folder, via the host bridge.
     ═══════════════════════════════════════════════════════════ */

  function gitDir(): string | null {
    if (!import.meta.env.DEV) return null
    const root = workspace.roots.find((workspaceRoot) => !!workspaceRoot.hostPath) ?? workspace.roots[0]
    if (root?.hostPath) return root.hostPath
    return hostRootOf(workspace.rootHandle) || null
  }

  function gitWsPrefix(): string | null {
    const repoDir = gitDir()
    if (!repoDir || !gitState) return null
    const root = gitState.root.replace(/\/+$/, '')
    if (repoDir === root) return ''
    if (repoDir.startsWith(root + '/')) return repoDir.slice(root.length + 1) + '/'
    return null
  }

  const repoToWs = (filePath: string): string | null => {
    const prefix = gitWsPrefix()
    if (prefix === null) return null
    const relativePath = prefix ? (filePath.startsWith(prefix) ? filePath.slice(prefix.length) : null) : filePath
    if (relativePath === null) return null
    const primaryRootName = workspace.roots[0]?.name
    if (!primaryRootName) return relativePath
    return `${primaryRootName}/${relativePath}`
  }

  async function refreshGit(): Promise<void> {
    const repoDir = gitDir()
    if (!repoDir) {
      gitPhase = 'local'
      gitState = null
      renderScm()
      return
    }
    if (gitRefreshing) return
    gitRefreshing = true
    try {
      const gitStatusState = await gitStatus(repoDir)
      if (gitStatusState.repo) {
        const next: GitState = {
          root: gitStatusState.root ?? '',
          branch: gitStatusState.branch ?? '',
          upstream: gitStatusState.upstream ?? '',
          ahead: gitStatusState.ahead ?? 0,
          behind: gitStatusState.behind ?? 0,
          staged: gitStatusState.staged ?? [],
          unstaged: gitStatusState.unstaged ?? [],
          untracked: gitStatusState.untracked ?? [],
        }
        const serialized = JSON.stringify(next)
        const changed = serialized !== gitSerialized || gitPhase !== 'ready'
        gitState = next
        gitSerialized = serialized
        gitPhase = 'ready'
        try {
          gitHistory = (await gitLog(repoDir, 30)).commits
        } catch {
          gitHistory = []
        }
        if (changed) renderScm()
        else syncScmBadge(gitCounts().total)
        void refreshIgnored()
      } else {
        gitPhase = 'local'
        gitState = null
        setIgnoredPaths(new Set())
        renderScm()
        renderTree()
      }
    } catch {
      gitPhase = 'local'
      gitState = null
      setIgnoredPaths(new Set())
      renderScm()
      renderTree()
    } finally {
      gitRefreshing = false
      syncBranchLabel()
    }
  }

  async function refreshIgnored(): Promise<void> {
    const repoDir = gitDir()
    if (!repoDir || !gitState) {
      setIgnoredPaths(new Set())
      renderTree()
      return
    }
    try {
      const { ignored } = await gitIgnored(repoDir)
      const workspaceRelative = new Set<string>()
      for (const repoRelativePath of ignored ?? []) {
        const wsPath = repoToWs(repoRelativePath)
        if (wsPath) workspaceRelative.add(wsPath)
      }
      setIgnoredPaths(workspaceRelative)
    } catch {
      setIgnoredPaths(new Set())
    }
    renderTree()
  }

  function refreshGitSoon(): void {
    if (gitRefreshTimer !== null) window.clearTimeout(gitRefreshTimer)
    gitRefreshTimer = window.setTimeout(() => {
      gitRefreshTimer = null
      void refreshGit()
    }, GIT_REFRESH_DEBOUNCE_MS)
  }

  async function gitOp(operation: () => Promise<unknown>): Promise<boolean> {
    try {
      await operation()
      return true
    } catch (err) {
      const errorMessage = (err as Error).message ?? String(err)
      toast(`git: ${errorMessage.split('\\n')[0]}`, 'err')
      return false
    } finally {
      await refreshGit()
      refreshActiveDiffSoon()
    }
  }

  function gitCounts(): { staged: number; unstaged: number; total: number } {
    if (!gitState) return { staged: 0, unstaged: 0, total: 0 }
    const conflicts = gitState.staged.filter((e) => e.status === 'U').length
    const staged = gitState.staged.length - conflicts
    const unstaged = gitState.unstaged.length + conflicts + gitState.untracked.length
    return { staged, unstaged, total: staged + unstaged }
  }

  function gitDisplayName(path: string): { base: string; dir: string } {
    const slashIndex = path.lastIndexOf('/')
    return slashIndex >= 0 ? { base: path.slice(slashIndex + 1), dir: path.slice(0, slashIndex + 1) } : { base: path, dir: '' }
  }

  function gitRow(entry: GitFileEntry, kind: 'staged' | 'worktree'): HTMLElement {
    const wsPath = repoToWs(entry.path)
    const display = wsPath ?? entry.path
    const isDir = display.endsWith('/')
    const { base, dir: dirPart } = gitDisplayName(isDir ? display.slice(0, -1) : display)
    const letter = kind === 'worktree' && entry.status === 'U' ? 'U' : entry.status

    const rowEl = document.createElement('div')
    rowEl.className = 'scm-file'
    rowEl.dataset.gitPath = entry.path
    if (entry.origPath) rowEl.dataset.gitOrig = entry.origPath
    rowEl.dataset.gitKind = kind
    rowEl.tabIndex = 0
    rowEl.title = entry.origPath ? `${entry.path} (renamed from ${entry.origPath})` : entry.path

    const mark = document.createElement('span')
    mark.className = `scm-mark is-${letter}`
    mark.textContent = letter
    mark.title = GIT_STATUS_TITLE[letter] ?? 'Changed'

    const icon = document.createElement('span')
    icon.className = 'row-icon'
    icon.innerHTML = isDir ? folderIcon(false) : fileIcon(base)

    const name = document.createElement('span')
    name.className = 'scm-name'
    name.textContent = base
    if (wsPath && workspace.isDirty(wsPath)) {
      const dirtyDotEl = document.createElement('span')
      dirtyDotEl.className = 'scm-dirty'
      dirtyDotEl.textContent = ' •'
      dirtyDotEl.title = 'Unsaved editor changes (not in the diff)'
      name.appendChild(dirtyDotEl)
    }

    const dirEl = document.createElement('span')
    dirEl.className = 'scm-dir'
    dirEl.textContent = dirPart

    const statEl = document.createElement('span')
    statEl.className = 'scm-stat'
    let added = entry.added
    const removed = entry.removed
    if (letter === 'U' && wsPath) {
      const wsFile = workspace.get(wsPath)
      if (wsFile && !wsFile.binary && wsFile.content.length < 512 * 1024) {
        added = wsFile.content === '' ? 0 : wsFile.content.split('\\n').length - (wsFile.content.endsWith('\\n') ? 1 : 0)
      }
    }
    if (added) {
      const addedSpan = document.createElement('b')
      addedSpan.textContent = `+${added}`
      statEl.appendChild(addedSpan)
    }
    if (removed) {
      const removedSpan = document.createElement('i')
      removedSpan.textContent = `\u2212${removed}`
      statEl.appendChild(removedSpan)
    }
    if (added || removed) statEl.title = `${added} added, ${removed} removed`

    const actions = document.createElement('span')
    actions.className = 'scm-actions'
    const openable = !isDir && wsPath !== null && !!workspace.get(wsPath)
    const buttons: Array<[string, string, string]> = [
      ...(openable ? [['open', OPEN_FILE_ICON, `Open ${base} in the editor`] as [string, string, string]] : []),
      ...(kind === 'staged'
        ? [['unstage', '\u2212', `Unstage ${base}`] as [string, string, string]]
        : [['stage', '+', `Stage ${base}`] as [string, string, string]]),
    ]
    if (kind === 'worktree' && letter !== 'U') {
      buttons.push(['discard', '\u21ba', `Discard changes in ${base}`])
    }
    for (const [actionKind, glyph, title] of buttons) {
      const buttonEl = document.createElement('button')
      buttonEl.className = 'mini-btn'
      buttonEl.dataset.gitAction = actionKind
      buttonEl.title = title
      buttonEl.setAttribute('aria-label', title)
      if (glyph.startsWith('<svg')) buttonEl.innerHTML = glyph
      else buttonEl.textContent = glyph
      actions.appendChild(buttonEl)
    }

    rowEl.append(mark, icon, name, dirEl, statEl, actions)
    return rowEl
  }

  function gitBranchRow(gitStatusState: GitState): HTMLElement {
    const rowEl = document.createElement('div')
    rowEl.className = 'scm-branch'
    rowEl.innerHTML =
      '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">' +
      '<circle cx="4.5" cy="3.5" r="1.8"/><circle cx="4.5" cy="12.5" r="1.8"/><circle cx="11.5" cy="8" r="1.8"/>' +
      '<path d="M4.5 5.3v5.4M6.3 8h3.4"/></svg>'
    const name = document.createElement('span')
    name.className = 'scm-branch-name'
    name.textContent = gitStatusState.branch || 'HEAD'
    name.title = gitStatusState.upstream ? `Upstream: ${gitStatusState.upstream}` : 'No upstream configured'
    rowEl.appendChild(name)
    if (gitStatusState.upstream) {
      const upstreamEl = document.createElement('span')
      upstreamEl.className = 'scm-upstream'
      upstreamEl.textContent = gitStatusState.upstream
      rowEl.appendChild(upstreamEl)
    }
    if (gitStatusState.ahead || gitStatusState.behind) {
      const aheadBehindEl = document.createElement('span')
      aheadBehindEl.className = 'scm-aheadbehind'
      aheadBehindEl.textContent = `${gitStatusState.ahead ? `↑${gitStatusState.ahead}` : ''}${gitStatusState.ahead && gitStatusState.behind ? ' ' : ''}${gitStatusState.behind ? `↓${gitStatusState.behind}` : ''}`
      aheadBehindEl.title = `${gitStatusState.ahead} ahead, ${gitStatusState.behind} behind ${gitStatusState.upstream || 'upstream'}`
      rowEl.appendChild(aheadBehindEl)
    }
    const refresh = document.createElement('button')
    refresh.type = 'button'
    refresh.className = 'mini-btn'
    refresh.title = 'Refresh git status'
    refresh.setAttribute('aria-label', 'Refresh git status')
    refresh.innerHTML =
      '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 2v3h-3"/></svg>'
    refresh.addEventListener('click', () => void refreshGit())
    rowEl.appendChild(refresh)
    return rowEl
  }

  function gitHistoryRow(commit: GitHistoryEntry): HTMLElement {
    const rowEl = document.createElement('div')
    rowEl.className = 'scm-commit-entry'
    const head = document.createElement('div')
    head.className = 'scm-commit-head scm-commit-static'
    head.title = new Date(commit.at).toLocaleString()
    const idSpan = document.createElement('span')
    idSpan.className = 'scm-commit-id'
    idSpan.textContent = commit.id
    const msgSpan = document.createElement('span')
    msgSpan.className = 'scm-commit-msg'
    msgSpan.textContent = commit.subject
    msgSpan.title = commit.subject
    const meta = document.createElement('span')
    meta.className = 'scm-commit-meta'
    meta.textContent = fmtAgo(commit.at)
    head.append(idSpan, msgSpan, meta)
    rowEl.appendChild(head)
    return rowEl
  }

  function syncCommitBoxGit(): void {
    const buttonEl = elements.scmCommit
    const note = elements.scmCommitNote
    if (!buttonEl || !gitState) return
    const counts = gitCounts()
    const hasMessage = (elements.scmMessage?.value ?? '').trim().length > 0
    buttonEl.disabled = counts.staged === 0 || !hasMessage
    buttonEl.title = counts.staged === 0
      ? 'Stage a change first'
      : hasMessage
        ? `Commit ${counts.staged} staged file${counts.staged === 1 ? '' : 's'} to ${gitState.branch || 'HEAD'}`
        : 'A commit needs a message'
    if (note) {
      note.textContent = counts.staged
        ? `${counts.staged} of ${counts.total} staged → ${gitState.branch}`
        : counts.total
          ? 'Nothing staged'
          : 'Working tree clean'
    }
  }

  function renderGitScm(): void {
    const list = elements.scmList
    const empty = elements.scmEmpty
    if (!list || !empty || !gitState) return
    const gitStatusState = gitState

    const conflicts = gitStatusState.staged.filter((e) => e.status === 'U')
    const staged = gitStatusState.staged.filter((e) => e.status !== 'U')
    const worktree = [...conflicts.map((e) => ({ ...e, status: '!' })), ...gitStatusState.unstaged, ...gitStatusState.untracked]
      .sort((fileA, fileB) => fileA.path.localeCompare(fileB.path))
    const counts = gitCounts()

    if (elements.scmLegal) {
      elements.scmLegal.innerHTML = 'Commits run <code>git commit</code> in this repository. Nothing is pushed.'
    }

    empty.classList.toggle('is-hidden', counts.total > 0)
    if (counts.total === 0) {
      if (elements.scmEmptyTitle) elements.scmEmptyTitle.textContent = `No changes on ${gitStatusState.branch || 'this branch'}`
      if (elements.scmEmptyHint) {
        elements.scmEmptyHint.textContent = gitStatusState.upstream
          ? `Working tree clean · ${gitStatusState.ahead} ahead, ${gitStatusState.behind} behind ${gitStatusState.upstream}`
          : 'Working tree clean'
      }
    }

    list.replaceChildren()
    list.appendChild(gitBranchRow(gitStatusState))

    if (staged.length) {
      const section = scmSection('Staged Changes', staged.length)
      scmSectionAction(section, 'Unstage all', 'Unstage every change', 'git-unstage-all')
      list.appendChild(section)
      for (const entry of staged) list.appendChild(gitRow(entry, 'staged'))
    }

    if (worktree.length) {
      const section = scmSection('Changes', worktree.length)
      scmSectionAction(section, 'Stage all', 'Stage every change', 'git-stage-all')
      list.appendChild(section)
      for (const entry of worktree) list.appendChild(gitRow(entry, 'worktree'))
    }

    if (gitHistory.length) {
      const { head, body } = scmHistorySection(gitHistory.length)
      list.appendChild(head)
      for (const commit of gitHistory) body.appendChild(gitHistoryRow(commit))
      list.appendChild(body)
    }

    syncScmBadge(counts.total)
    syncCommitBoxGit()
  }

  async function reloadFromDisk(repoRelPath: string): Promise<void> {
    const wsPath = repoToWs(repoRelPath)
    if (!wsPath || !gitState) return
    const file = workspace.get(wsPath)
    if (!file) return
    try {
      const text = await hostReadFile(`${gitState.root.replace(/\/+$/, '')}/${repoRelPath}`)
      file.content = text
      file.original = text
      const model = models.get(wsPath)
      if (model && !model.isDisposed()) model.setValue(text)
      renderTabs()
      renderTree()
    } catch {
    }
  }

  /* ── diff tab ─────────────────────────────────────────────── */

  function setDiffKind(text: string): void {
    if (elements.diffKind) elements.diffKind.textContent = text
  }

  function disposeDiffModels(): void {
    if (!diffModels) return
    if (diffEditor) diffEditor.setModel(null)
    diffModels.original.dispose()
    diffModels.modified.dispose()
    diffModels = null
  }

  function hideDiffView(): void {
    elements.diffView?.classList.add('is-hidden')
    if (diffEditor) diffEditor.setModel(null)
    disposeDiffModels()
  }

  function showDiff(path: string, original: string, modified: string, binary: boolean, staged: boolean): void {
    if (!elements.diffEditor) return
    if (!diffEditor) {
      diffEditor = monaco.editor.createDiffEditor(elements.diffEditor, {
        readOnly: true,
        automaticLayout: true,
        renderSideBySide: true,
        scrollBeyondLastLine: false,
      })
    }
    disposeDiffModels()
    if (binary) {
      original = ''
      modified = ''
    }
    const lang = languageFor(path)
    const originalModel = monaco.editor.createModel(original, lang)
    const modifiedModel = monaco.editor.createModel(modified, lang)
    diffModels = { original: originalModel, modified: modifiedModel }
    diffEditor.setModel(diffModels)
    setDiffKind(
      binary
        ? 'Binary file — no textual diff'
        : staged
          ? 'Staged · HEAD → Index'
          : 'Changes · Index → Working tree',
    )
  }

  async function openGitDiffTab(repoPath: string, staged: boolean, keepFocus = false, origPath?: string): Promise<void> {
    activeDiffArgs = { path: repoPath, staged, origPath }
    const repoDir = gitDir()
    if (!repoDir) {
      toast('Git diff is only available in a host-folder workspace', 'err')
      return
    }
    const diffTabId = `${DIFF_PREFIX}${staged ? 's' : 'u'}:${repoPath}`
    deps.closeSettings()
    deps.closeSettingsJson()
    closeDrawers()
    hideMarkdownPreview()
    hideHtmlPreview()
    const wsPath = repoToWs(repoPath)
    if (!tabState.openTabs.includes(diffTabId)) {
      const srcIdx = wsPath ? tabState.openTabs.indexOf(wsPath) : -1
      tabState.openTabs.splice(srcIdx >= 0 ? srcIdx + 1 : tabState.openTabs.length, 0, diffTabId)
    }
    tabState.activePath = diffTabId
    elements.welcome?.classList.add('is-hidden')
    elements.diffView?.classList.remove('is-hidden')
    if (elements.diffTitle) {
      elements.diffTitle.textContent = repoPath
      elements.diffTitle.title = repoPath
    }
    if (elements.sbLang) elements.sbLang.textContent = 'Diff'
    if (elements.sbIndent) elements.sbIndent.textContent = ''
    setDiffKind('Loading…')
    renderTabs()
    renderTree()
    deps.syncChatActiveFile()
    try {
      const diffResult = await gitFileDiff(repoDir, repoPath, staged, activeDiffArgs.origPath)
      let { original, modified } = diffResult
      if (!staged && wsPath) {
        const wsFile = workspace.get(wsPath)
        if (wsFile && !wsFile.binary && workspace.isDirty(wsPath)) modified = wsFile.content
      }
      showDiff(repoPath, original, modified, diffResult.binary, staged)
    } catch (err) {
      setDiffKind('Diff unavailable')
      toast(`Diff failed: ${(err as Error).message.split('\\n')[0]}`, 'err')
    }
    if (!keepFocus) diffEditor?.focus()
  }

  function refreshActiveDiffSoon(): void {
    if (diffRefreshTimer !== null) window.clearTimeout(diffRefreshTimer)
    diffRefreshTimer = window.setTimeout(() => {
      diffRefreshTimer = null
      if (tabState.activePath && isDiffId(tabState.activePath)) {
        const { path, staged, origPath } = activeDiffArgs ?? { ...diffTabInfo(tabState.activePath), origPath: undefined }
        void openGitDiffTab(path, staged, true, origPath)
      }
    }, DIFF_REFRESH_DEBOUNCE_MS)
  }

  function syncBranchLabel(): void {
    if (!elements.sbBranchName) return
    elements.sbBranchName.textContent = gitState?.branch
      ? gitState.branch
      : workspace.isRealDirectory
        ? workspace.displayName
        : 'browser'
  }

  /* ── render ───────────────────────────────────────────────── */

  function renderLocalScm(): void {
    if (elements.scmLegal) {
      elements.scmLegal.innerHTML = 'Commits are recorded in this browser. No <code>.git</code> directory is written and nothing is pushed.'
    }
    if (elements.scmEmptyTitle) elements.scmEmptyTitle.textContent = 'No changes'
    if (elements.scmEmptyHint) elements.scmEmptyHint.textContent = 'A file you edit shows up here until you commit, save or discard it.'
    const changes = scmChanges()
    syncRepo(changes.map((scmChange) => scmChange.file))

    const list = elements.scmList
    const empty = elements.scmEmpty
    if (!list || !empty) return

    const staged = changes.filter((scmChange) => repo.isStaged(scmChange.file.path))
    const unstaged = changes.filter((scmChange) => !repo.isStaged(scmChange.file.path))

    empty.classList.toggle('is-hidden', changes.length > 0 || repo.commits.length > 0)
    list.replaceChildren()

    if (staged.length) {
      const section = scmSection('Staged Changes', staged.length)
      scmSectionAction(section, 'Unstage all', 'Unstage every change', 'unstage-all')
      list.appendChild(section)
      for (const change of staged) list.appendChild(scmRow(change, true))
    }

    if (unstaged.length) {
      const section = scmSection('Changes', unstaged.length)
      scmSectionAction(section, 'Stage all', 'Stage every change for the next commit', 'stage-all')
      list.appendChild(section)
      for (const change of unstaged) list.appendChild(scmRow(change, false))
    }

    if (repo.commits.length) {
      const { head, body } = scmHistorySection(repo.commits.length)
      list.appendChild(head)
      for (const commit of repo.commits) body.appendChild(scmCommitRow(commit))
      list.appendChild(body)
    }

    syncScmBadge(changes.length)
    syncCommitBox(staged.length, changes.length)
  }

  function renderScm(): void {
    if (gitPhase === 'ready' && gitState) {
      renderGitScm()
      return
    }
    if (gitPhase === 'unknown') {
      void refreshGit()
      const list = elements.scmList
      if (list) {
        if (!list.childElementCount) {
          const rowEl = document.createElement('div')
          rowEl.className = 'scm-empty'
          rowEl.textContent = 'Reading git status…'
          list.replaceChildren(rowEl)
        }
      }
      return
    }
    renderLocalScm()
  }

  function syncScmBadge(count: number): void {
    const buttonEl = document.getElementById('btn-view-scm')
    if (!buttonEl) return
    buttonEl.classList.toggle('has-badge', count > 0)
    buttonEl.dataset.badge = String(count)
    buttonEl.title = count
      ? `Source Control \u2014 ${count} change${count === 1 ? '' : 's'}`
      : 'Source Control'
  }

  function syncCommitBox(staged: number, changed: number): void {
    const buttonEl = elements.scmCommit
    const note = elements.scmCommitNote
    if (!buttonEl) return
    const hasMessage = (elements.scmMessage?.value ?? '').trim().length > 0
    buttonEl.disabled = staged === 0 || !hasMessage
    buttonEl.title = staged === 0
      ? 'Stage a change first'
      : hasMessage
        ? `Commit ${staged} staged file${staged === 1 ? '' : 's'}`
        : 'A commit needs a message'
    if (note) {
      note.textContent = staged
        ? `${staged} of ${changed} change${changed === 1 ? '' : 's'} staged`
        : changed
          ? 'Nothing staged yet'
          : 'Nothing to commit'
    }
  }

  /* ── actions ──────────────────────────────────────────────── */

  async function saveScmFile(path: string): Promise<void> {
    try {
      const where = await savePath(path)
      renderTabs()
      renderTree()
      renderScm()
      toast(where === 'disk' ? `Saved ${path} to disk` : `Saved ${path} (in-memory workspace)`, 'ok')
    } catch (err) {
      toast(`Save failed: ${(err as Error).message}`, 'err')
    }
  }

  function discardScmFile(path: string): void {
    const file = workspace.get(path)
    if (!file) return
    scmWriteBuffer(path, file.original, 'scm-discard')
    renderTabs()
    renderTree()
    renderScm()
    toast(`Discarded changes in ${path}`, 'ok')
  }

  async function commitScm(): Promise<void> {
    if (gitPhase === 'ready' && gitState) {
      const message = elements.scmMessage?.value ?? ''
      if (gitState.staged.length === 0) {
        toast('Stage a change before committing', 'err')
        return
      }
      if (!message.trim()) {
        toast('A commit needs a message', 'err')
        elements.scmMessage?.focus()
        return
      }
      try {
        const result = await gitCommit(gitDir()!, message.trim())
        if (elements.scmMessage) elements.scmMessage.value = ''
        const firstLine = (result.output || '').split('\\n')[0]
        const commitMatch = firstLine.match(/^\\[[^\\]]+\\]\\s*(.+)$/)
        toast(`Committed — ${commitMatch?.[1] ?? firstLine ?? 'done'}`, 'ok')
        await refreshGit()
        refreshActiveDiffSoon()
        renderTabs()
        renderTree()
      } catch (err) {
        toast(`git commit: ${(err as Error).message.split('\\n')[0]}`, 'err')
      }
      return
    }

    const message = elements.scmMessage?.value ?? ''
    const staged = scmChangedFiles().filter((scmChange) => repo.isStaged(scmChange.path))

    if (!staged.length) {
      toast('Stage a change before committing', 'err')
      return
    }
    if (!message.trim()) {
      toast('A commit needs a message', 'err')
      elements.scmMessage?.focus()
      return
    }

    const applied: CommitFile[] = []
    const failed: string[] = []
    for (const file of staged) {
      try {
        await savePath(file.path)
        const saved = workspace.get(file.path)
        if (saved) applied.push({ path: file.path, content: saved.content })
      } catch {
        failed.push(file.path)
      }
    }

    const commit = repo.commit(message, applied)
    if (!commit) {
      toast('Nothing to commit', 'err')
      return
    }

    if (elements.scmMessage) elements.scmMessage.value = ''
    renderTabs()
    renderTree()
    renderScm()
    toast(`Committed ${commit.id} \u2014 ${applied.length} file${applied.length === 1 ? '' : 's'}`, 'ok')
    if (failed.length) toast(`Could not commit ${failed.join(', ')}`, 'err')
  }

  function restoreFromCommit(commitId: string, path: string): void {
    const commit = repo.find(commitId)
    const content = commit ? repo.contentIn(commit, path) : undefined
    if (content === undefined) return
    scmWriteBuffer(path, content, 'scm-restore')
    if (!tabState.openTabs.includes(path)) openFile(path)
    renderTabs()
    renderTree()
    renderScm()
    toast(`Restored ${path} from ${commitId}`, 'ok')
  }

  elements.scmList?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    const rowEl = (e.target as HTMLElement).closest<HTMLElement>('[data-git-path]')
    if (!rowEl) return
    e.preventDefault()
    void openGitDiffTab(rowEl.dataset.gitPath!, rowEl.dataset.gitKind === 'staged', false, rowEl.dataset.gitOrig)
  })

  elements.scmList?.addEventListener('click', (e) => {
    const target = e.target as HTMLElement

    // Git mode actions ─────────────────────────────────────────
    const gitAction = target.closest<HTMLElement>('[data-git-action]')?.dataset.gitAction
    if (gitAction) {
      const rowEl = target.closest<HTMLElement>('[data-git-path]')
      const path = rowEl?.dataset.gitPath
      if (!path) return
      const repoDir = gitDir()
      if (!repoDir) return
      if (gitAction === 'open') {
        const wsPath = repoToWs(path)
        if (wsPath && workspace.get(wsPath)) openFile(wsPath)
        else toast('Not in the open folder', 'err')
        return
      }
      if (gitAction === 'stage') void gitOp(() => gitStage(repoDir, path))
      else if (gitAction === 'unstage') void gitOp(() => gitUnstage(repoDir, path))
      else if (gitAction === 'discard') {
        const label = path.split('/').pop() ?? path
        void confirmAction(
          `Discard changes in ${label}?`,
          'The working tree changes are restored from the index. This cannot be undone.',
          'Discard',
        ).then((userConfirmed) => {
          if (!userConfirmed) return
          void gitOp(() => gitDiscard(repoDir, path)).then((done) => {
            if (done) void reloadFromDisk(path)
          })
        })
      }
      return
    }
    const gitRow = target.closest<HTMLElement>('[data-git-path]')
    if (gitRow) {
      void openGitDiffTab(gitRow.dataset.gitPath!, gitRow.dataset.gitKind === 'staged', false, gitRow.dataset.gitOrig)
      return
    }

    const bulk = target.closest<HTMLElement>('[data-scm-bulk]')?.dataset.scmBulk
    if (bulk === 'git-stage-all') {
      const repoDir = gitDir()
      if (repoDir) void gitOp(() => gitStage(repoDir))
      return
    }
    if (bulk === 'git-unstage-all') {
      const repoDir = gitDir()
      if (repoDir) void gitOp(() => gitUnstage(repoDir))
      return
    }
    if (bulk) {
      const changed = scmChangedFiles().map((scmChange) => scmChange.path)
      if (bulk === 'stage-all') repo.stage(changed)
      else repo.unstage(changed)
      renderScm()
      return
    }

    const toggle = target.closest<HTMLElement>('[data-commit-toggle]')?.dataset.commitToggle
    if (toggle) {
      if (expandedCommits.has(toggle)) expandedCommits.delete(toggle)
      else expandedCommits.add(toggle)
      renderScm()
      return
    }

    const restore = target.closest<HTMLElement>('[data-restore]')
    if (restore?.dataset.restore && restore.dataset.commitId) {
      e.stopPropagation()
      restoreFromCommit(restore.dataset.commitId, restore.dataset.restore)
      return
    }

    const rowEl = target.closest<HTMLElement>('.scm-file')
    if (!rowEl) return
    const path = rowEl.dataset.path!
    const actionKind = target.closest<HTMLElement>('[data-scm]')?.dataset.scm
    if (actionKind === 'open') {
      openFile(path)
    } else if (actionKind === 'stage') {
      repo.stage([path])
      renderScm()
    } else if (actionKind === 'unstage') {
      repo.unstage([path])
      renderScm()
    } else if (actionKind === 'save') {
      void saveScmFile(path)
    } else if (actionKind === 'discard') {
      discardScmFile(path)
    } else {
      openFile(path)
    }
  })

  elements.scmMessage?.addEventListener('input', () => {
    if (gitPhase === 'ready') syncCommitBoxGit()
    else syncCommitBox(repoStagedCount(), scmChangedFiles().length)
  })
  elements.scmMessage?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      void commitScm()
    }
  })
  elements.scmCommit?.addEventListener('click', () => void commitScm())

  elements.diffClose?.addEventListener('click', () => {
    if (tabState.activePath && isDiffId(tabState.activePath)) closeTab(tabState.activePath)
  })
  elements.diffOpenFile?.addEventListener('click', () => {
    if (!tabState.activePath || !isDiffId(tabState.activePath)) return
    const wsPath = repoToWs(diffTabInfo(tabState.activePath).path)
    if (wsPath && workspace.get(wsPath)) openFile(wsPath)
    else toast('That file is outside the open folder', 'err')
  })

  function repoStagedCount(): number {
    return scmChangedFiles().filter((scmChange) => repo.isStaged(scmChange.path)).length
  }

  document.getElementById('btn-scm-save-all')?.addEventListener('click', () => {
    const files = scmChangedFiles()
    if (!files.length) {
      toast('Nothing to save', 'ok')
      return
    }
    void (async () => {
      const failed: string[] = []
      for (const file of files) {
        try {
          await savePath(file.path)
        } catch {
          failed.push(file.path)
        }
      }
      renderTabs()
      renderTree()
      renderScm()
      const savedCount = files.length - failed.length
      if (failed.length) toast(`Saved ${savedCount}, could not save ${failed.join(', ')}`, 'err')
      else toast(`Saved ${savedCount} file${savedCount === 1 ? '' : 's'}`, 'ok')
    })()
  })

  function resetForNewFolder(): void {
    gitState = null
    gitPhase = 'unknown'
    gitSerialized = ''
    gitHistory = []
    setIgnoredPaths(new Set())
  }

  return {
    renderScm,
    refreshGit,
    refreshGitSoon,
    refreshActiveDiffSoon,
    scmChangedFiles,
    syncBranchLabel,
    openGitDiffTab,
    hideDiffView,
    resetForNewFolder,
  }
}
