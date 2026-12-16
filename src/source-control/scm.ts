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
import type { GitFileEntry } from '../host/bridge/types'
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
} from '../host/bridge/host-fs'
import { setIgnoredPaths } from '../explorer/ignored'
import {
  OPEN_FILE_ICON,
  GIT_REFRESH_DEBOUNCE_MS,
  DIFF_REFRESH_DEBOUNCE_MS,
  GIT_STATUS_TITLE,
} from './constants'
import type { WsFile, WorkspaceRoot } from '../workspace'
import type { Workspace } from '../tabs/types'
import type { monaco as monacoType } from '../monaco'

export interface ScmElements {
  scmList: HTMLElement
  scmBranchRows: HTMLElement | null
  scmEmpty: HTMLElement
  scmMessage: HTMLTextAreaElement | null
  scmCommit: HTMLButtonElement | null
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

interface RootGitState {
  root: WorkspaceRoot
  repoDir: string
  gitState: GitState | null
  history: GitHistoryEntry[]
  serialized: string
}

export interface SourceControl {
  renderScm: () => void
  refreshGit: () => Promise<void>
  refreshGitSoon: () => void
  refreshActiveDiffSoon: () => void
  scmChangedFiles: () => WsFile[]
  syncBranchLabel: () => void
  openGitDiffTab: (repoPath: string, staged: boolean, keepFocus?: boolean, origPath?: string, rootName?: string) => Promise<void>
  hideDiffView: () => void
  resetForNewFolder: () => void
}

export function createSourceControl(deps: SourceControlDeps): SourceControl {
  const { elements, workspace, models, editor, renderTree, savePath } = deps

  const repo = createRepo()
  const expandedCommits = new Set<string>()
  let rootStates = new Map<string, RootGitState>()
  let historyCollapsed = true
  const sectionCollapsed: Record<string, boolean> = {}
  let gitPhase: GitPhase = 'unknown'
  let gitRefreshing = false
  let gitSerialized = ''
  let gitRefreshTimer: number | null = null
  let diffRefreshTimer: number | null = null
  let diffEditor: monacoType.editor.IStandaloneDiffEditor | null = null
  let diffModels: { original: monacoType.editor.ITextModel; modified: monacoType.editor.ITextModel } | null = null
  let activeDiffArgs: DiffArgs | null = null

  /* ── git roots ────────────────────────────────────────────── */

  function hostPathForRoot(root: WorkspaceRoot): string | null {
    return root.hostPath ?? hostRootOf(root.handle ?? null) ?? null
  }

  function gitRootEntries(): { root: WorkspaceRoot; repoDir: string }[] {
    if (!import.meta.env.DEV) return []
    const out: { root: WorkspaceRoot; repoDir: string }[] = []
    for (const root of workspace.roots) {
      const repoDir = hostPathForRoot(root)
      if (repoDir) out.push({ root, repoDir })
    }
    return out
  }

  function wsPathFor(root: WorkspaceRoot, gitRoot: string, repoRelPath: string): string | null {
    const repoPath = hostPathForRoot(root)
    if (!repoPath) return null
    const rootClean = gitRoot.replace(/\/+$/, '')
    if (repoPath !== rootClean && !repoPath.startsWith(rootClean + '/')) return null
    const prefix = repoPath === rootClean ? '' : repoPath.slice(rootClean.length + 1) + '/'
    const relativePath = prefix ? (repoRelPath.startsWith(prefix) ? repoRelPath.slice(prefix.length) : null) : repoRelPath
    if (relativePath === null) return null
    return root.name ? `${root.name}/${relativePath}` : relativePath
  }

  function wsPathForEntry(entry: RootGitState, repoRelPath: string): string | null {
    if (!entry.gitState) return null
    return wsPathFor(entry.root, entry.gitState.root, repoRelPath)
  }

  function pickDiffEntry(rootName?: string): RootGitState | undefined {
    if (rootName) return rootStates.get(rootName)
    const entries = [...rootStates.values()].filter((e) => e.gitState)
    return entries.length === 1 ? entries[0] : undefined
  }

  function countsForState(state: GitState | null): { staged: number; unstaged: number; total: number } {
    if (!state) return { staged: 0, unstaged: 0, total: 0 }
    const conflicts = state.staged.filter((e) => e.status === 'U').length
    const staged = state.staged.length - conflicts
    const unstaged = state.unstaged.length + conflicts + state.untracked.length
    return { staged, unstaged, total: staged + unstaged }
  }

  function totalGitCounts(): { staged: number; unstaged: number; total: number } {
    let staged = 0
    let unstaged = 0
    for (const entry of rootStates.values()) {
      const c = countsForState(entry.gitState)
      staged += c.staged
      unstaged += c.unstaged
    }
    return { staged, unstaged, total: staged + unstaged }
  }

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

  function scmCollapsibleSection(
    key: string,
    title: string,
    count: number,
    actionLabel?: string,
    actionTitle?: string,
    actionKind?: string,
  ): { head: HTMLElement; body: HTMLElement } {
    const collapsed = sectionCollapsed[key]
    const head = document.createElement('div')
    head.className = 'scm-section scm-section-head'
    if (collapsed) head.classList.add('is-collapsed')

    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'scm-section-toggle'
    toggle.setAttribute('aria-expanded', String(!collapsed))
    toggle.title = collapsed ? `Show ${title.toLowerCase()}` : `Hide ${title.toLowerCase()}`

    const chev = document.createElement('span')
    chev.className = 'scm-section-chev' + (collapsed ? '' : ' is-open')
    chev.setAttribute('aria-hidden', 'true')
    chev.innerHTML =
      '<svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3l5 5-5 5"/></svg>'

    const label = document.createElement('span')
    label.className = 'scm-section-title'
    label.textContent = title

    const badge = document.createElement('span')
    badge.className = 'scm-section-count'
    badge.textContent = String(count)

    toggle.append(chev, label, badge)

    const body = document.createElement('div')
    body.className = 'scm-section-body'
    if (collapsed) body.classList.add('is-hidden')

    if (collapsed) toggle.classList.add('is-collapsed')

    toggle.addEventListener('click', () => {
      sectionCollapsed[key] = !sectionCollapsed[key]
      const isCollapsed = sectionCollapsed[key]
      toggle.setAttribute('aria-expanded', String(!isCollapsed))
      toggle.title = isCollapsed ? `Show ${title.toLowerCase()}` : `Hide ${title.toLowerCase()}`
      chev.classList.toggle('is-open', !isCollapsed)
      body.classList.toggle('is-hidden', isCollapsed)
      toggle.classList.toggle('is-collapsed', isCollapsed)
      head.classList.toggle('is-collapsed', isCollapsed)
    })

    head.appendChild(toggle)
    if (actionKind && actionLabel && actionTitle) {
      scmSectionAction(head, actionLabel, actionTitle, actionKind)
    }
    return { head, body }
  }

  function scmHistorySection(count: number): { head: HTMLElement; body: HTMLElement } {
    const head = document.createElement('button')
    head.type = 'button'
    head.className = 'scm-section scm-section-toggle scm-history-head' + (historyCollapsed ? ' is-collapsed' : '')
    head.setAttribute('aria-expanded', String(!historyCollapsed))
    head.title = historyCollapsed ? 'Show commit history' : 'Hide commit history'

    const chev = document.createElement('span')
    chev.className = 'scm-section-chev' + (historyCollapsed ? '' : ' is-open')
    chev.setAttribute('aria-hidden', 'true')
    chev.innerHTML =
      '<svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3l5 5-5 5"/></svg>'

    const label = document.createElement('span')
    label.className = 'scm-section-title'
    label.textContent = 'Commit History'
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
      head.classList.toggle('is-collapsed', historyCollapsed)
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

  async function refreshGit(): Promise<void> {
    const roots = gitRootEntries()
    if (!roots.length) {
      gitPhase = 'local'
      rootStates.clear()
      setIgnoredPaths(new Set())
      renderScm()
      renderTree()
      return
    }
    if (gitRefreshing) return
    gitRefreshing = true
    try {
      const next = new Map<string, RootGitState>()
      for (const { root, repoDir } of roots) {
        let nextState: GitState | null = null
        let history: GitHistoryEntry[] = []
        try {
          const status = await gitStatus(repoDir)
          if (status.repo && status.root) {
            nextState = {
              root: status.root,
              branch: status.branch ?? '',
              upstream: status.upstream ?? '',
              ahead: status.ahead ?? 0,
              behind: status.behind ?? 0,
              staged: status.staged ?? [],
              unstaged: status.unstaged ?? [],
              untracked: status.untracked ?? [],
            }
            try {
              history = (await gitLog(repoDir, 30)).commits
            } catch {
              history = []
            }
          }
        } catch {
          nextState = null
        }
        next.set(root.name, { root, repoDir, gitState: nextState, history, serialized: '' })
      }
      rootStates = next
      const withGit = [...next.values()].filter((e) => e.gitState)
      if (!withGit.length) {
        gitPhase = 'local'
        setIgnoredPaths(new Set())
        renderScm()
        renderTree()
        return
      }
      const serialized = JSON.stringify([...next.values()].map((e) => [e.gitState, e.history]))
      const changed = serialized !== gitSerialized || gitPhase !== 'ready'
      gitSerialized = serialized
      gitPhase = 'ready'
      if (changed) renderScm()
      else syncScmBadge(totalGitCounts().total)
      void refreshIgnored()
    } catch {
      gitPhase = 'local'
      rootStates.clear()
      setIgnoredPaths(new Set())
      renderScm()
      renderTree()
    } finally {
      gitRefreshing = false
      syncBranchLabel()
    }
  }

  async function refreshIgnored(): Promise<void> {
    const workspaceRelative = new Set<string>()
    for (const entry of rootStates.values()) {
      if (!entry.gitState) continue
      try {
        const { ignored } = await gitIgnored(entry.repoDir)
        for (const repoRelativePath of ignored ?? []) {
          const wsPath = wsPathFor(entry.root, entry.gitState.root, repoRelativePath)
          if (wsPath) workspaceRelative.add(wsPath)
        }
      } catch {
        // Bridge unreachable — leave the entry out.
      }
    }
    setIgnoredPaths(workspaceRelative)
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

  function gitDisplayName(path: string): { base: string; dir: string } {
    const slashIndex = path.lastIndexOf('/')
    return slashIndex >= 0 ? { base: path.slice(slashIndex + 1), dir: path.slice(0, slashIndex + 1) } : { base: path, dir: '' }
  }

  function gitRow(entry: GitFileEntry, kind: 'staged' | 'worktree', wsRoot: WorkspaceRoot, gitRoot: string): HTMLElement {
    const wsPath = wsPathFor(wsRoot, gitRoot, entry.path)
    const display = wsPath ?? entry.path
    const isDir = display.endsWith('/')
    const { base, dir: dirPart } = gitDisplayName(isDir ? display.slice(0, -1) : display)
    const letter = kind === 'worktree' && entry.status === 'U' ? 'U' : entry.status

    const rowEl = document.createElement('div')
    rowEl.className = 'scm-file'
    rowEl.dataset.gitPath = entry.path
    if (entry.origPath) rowEl.dataset.gitOrig = entry.origPath
    rowEl.dataset.gitKind = kind
    rowEl.dataset.gitRoot = wsRoot.name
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

  function gitBranchRow(gitStatusState: GitState, folderName: string): HTMLElement {
    const rowEl = document.createElement('div')
    rowEl.className = 'scm-branch'
    rowEl.innerHTML =
      '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">' +
      '<circle cx="4.5" cy="3.5" r="1.8"/><circle cx="4.5" cy="12.5" r="1.8"/><circle cx="11.5" cy="8" r="1.8"/>' +
      '<path d="M4.5 5.3v5.4M6.3 8h3.4"/></svg>'
    if (folderName) {
      const folderEl = document.createElement('span')
      folderEl.className = 'scm-folder'
      folderEl.textContent = folderName
      folderEl.title = folderName
      rowEl.appendChild(folderEl)
    }
    if (gitStatusState.ahead || gitStatusState.behind) {
      const aheadBehindEl = document.createElement('span')
      aheadBehindEl.className = 'scm-aheadbehind'
      aheadBehindEl.textContent = `${gitStatusState.ahead ? `↑${gitStatusState.ahead}` : ''}${gitStatusState.ahead && gitStatusState.behind ? ' ' : ''}${gitStatusState.behind ? `↓${gitStatusState.behind}` : ''}`
      aheadBehindEl.title = `${gitStatusState.ahead} ahead, ${gitStatusState.behind} behind ${gitStatusState.upstream || 'upstream'}`
      rowEl.appendChild(aheadBehindEl)
    }
    const name = document.createElement('span')
    name.className = 'scm-branch-name'
    name.textContent = gitStatusState.branch || 'HEAD'
    name.title = gitStatusState.upstream || 'No upstream configured'
    rowEl.appendChild(name)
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

  function renderRootSection(entry: RootGitState): HTMLElement {
    const state = entry.gitState
    if (!state) return document.createElement('div')
    const section = document.createElement('div')
    section.className = 'scm-root'
    section.dataset.root = entry.root.name

    const conflicts = state.staged.filter((e) => e.status === 'U')
    const staged = state.staged.filter((e) => e.status !== 'U')
    const worktree = [...conflicts.map((e) => ({ ...e, status: '!' })), ...state.unstaged, ...state.untracked]
      .sort((fileA, fileB) => fileA.path.localeCompare(fileB.path))

    if (staged.length) {
      const { head, body } = scmCollapsibleSection(`staged-${entry.root.name}`, 'Staged Changes', staged.length, 'Unstage all', 'Unstage everything in this folder', 'git-unstage-all')
      section.appendChild(head)
      for (const e of staged) body.appendChild(gitRow(e, 'staged', entry.root, state.root))
      section.appendChild(body)
    }

    if (worktree.length) {
      const { head, body } = scmCollapsibleSection(`changes-${entry.root.name}`, 'Changes', worktree.length, 'Stage all', 'Stage everything in this folder', 'git-stage-all')
      section.appendChild(head)
      for (const e of worktree) body.appendChild(gitRow(e, 'worktree', entry.root, state.root))
      section.appendChild(body)
    }

    if (!staged.length && !worktree.length) {
      const line = document.createElement('div')
      line.className = 'scm-root-clean'
      line.textContent = 'Working tree clean'
      section.appendChild(line)
    }

    if (entry.history.length) {
      const { head, body } = scmHistorySection(entry.history.length)
      section.appendChild(head)
      for (const commit of entry.history) body.appendChild(gitHistoryRow(commit))
      section.appendChild(body)
    }

    return section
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
    if (!buttonEl) return
    const entries = [...rootStates.values()].filter((e) => e.gitState)
    if (!entries.length) return
    const counts = totalGitCounts()
    const hasMessage = (elements.scmMessage?.value ?? '').trim().length > 0
    buttonEl.disabled = counts.staged === 0 || !hasMessage
    const branches = entries.map((e) => e.gitState!.branch || 'HEAD').join(', ')
    buttonEl.title = counts.staged === 0
      ? 'Stage a change first'
      : hasMessage
        ? `Commit ${counts.staged} staged file${counts.staged === 1 ? '' : 's'} to ${branches}`
        : 'A commit needs a message'
  }

  function renderGitScm(): void {
    const list = elements.scmList
    const empty = elements.scmEmpty
    if (!list || !empty) return
    const entries = [...rootStates.values()].filter((e) => e.gitState)
    const counts = totalGitCounts()

    if (elements.scmLegal) elements.scmLegal.classList.add('is-hidden')

    empty.classList.toggle('is-hidden', counts.total > 0)
    if (counts.total === 0) {
      if (elements.scmEmptyTitle) {
        elements.scmEmptyTitle.textContent = entries.length > 1
          ? `No changes across ${entries.length} folders`
          : `No changes on ${entries[0]?.gitState?.branch || 'this branch'}`
      }
      if (elements.scmEmptyHint) {
        elements.scmEmptyHint.textContent = entries.length > 1
          ? 'Working tree clean in every open folder'
          : entries[0]?.gitState?.upstream
            ? `Working tree clean · ${entries[0].gitState!.ahead} ahead, ${entries[0].gitState!.behind} behind ${entries[0].gitState!.upstream}`
            : 'Working tree clean'
      }
    }

    list.replaceChildren()
    if (elements.scmBranchRows) {
      elements.scmBranchRows.replaceChildren()
      for (const entry of entries) {
        if (entry.gitState) elements.scmBranchRows.appendChild(gitBranchRow(entry.gitState, entry.root.name))
      }
    }
    for (const entry of entries) list.appendChild(renderRootSection(entry))

    syncScmBadge(counts.total)
    syncCommitBoxGit()
  }

  async function reloadFromDisk(rootName: string, repoRelPath: string): Promise<void> {
    const entry = rootStates.get(rootName)
    if (!entry?.gitState) return
    const wsPath = wsPathForEntry(entry, repoRelPath)
    if (!wsPath) return
    const file = workspace.get(wsPath)
    if (!file) return
    try {
      const text = await hostReadFile(`${entry.gitState.root.replace(/\/+$/, '')}/${repoRelPath}`)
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

  async function openGitDiffTab(repoPath: string, staged: boolean, keepFocus = false, origPath?: string, rootName?: string): Promise<void> {
    activeDiffArgs = { path: repoPath, staged, origPath, rootName }
    const entry = pickDiffEntry(rootName)
    if (!entry) {
      toast('Git diff is only available in a host-folder workspace', 'err')
      return
    }
    const repoDir = entry.repoDir
    const diffTabId = `${DIFF_PREFIX}${staged ? 's' : 'u'}:${repoPath}`
    deps.closeSettings()
    deps.closeSettingsJson()
    closeDrawers()
    hideMarkdownPreview()
    hideHtmlPreview()
    const wsPath = wsPathForEntry(entry, repoPath)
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
        const { path, staged, origPath, rootName } = activeDiffArgs ?? { ...diffTabInfo(tabState.activePath), origPath: undefined, rootName: undefined }
        void openGitDiffTab(path, staged, true, origPath, rootName)
      }
    }, DIFF_REFRESH_DEBOUNCE_MS)
  }

  function syncBranchLabel(): void {
    if (!elements.sbBranchName) return
    const states = [...rootStates.values()].filter((e) => e.gitState)
    if (states.length > 1) {
      elements.sbBranchName.textContent = `${states.length} folders`
      elements.sbBranchName.title = states.map((e) => `${e.root.name}: ${e.gitState!.branch || 'HEAD'}`).join('\n')
      return
    }
    const state = states[0]?.gitState
    elements.sbBranchName.textContent = state?.branch
      ? state.branch
      : workspace.isRealDirectory
        ? workspace.displayName
        : 'browser'
  }

  /* ── render ───────────────────────────────────────────────── */

  function renderLocalScm(): void {
    if (elements.scmLegal) {
      elements.scmLegal.classList.remove('is-hidden')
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
    const multiRoot = workspace.roots.length > 1

    empty.classList.toggle('is-hidden', changes.length > 0 || repo.commits.length > 0)
    list.replaceChildren()

    if (multiRoot) {
      const byRoot = new Map<string, { staged: ScmChange[]; unstaged: ScmChange[] }>()
      for (const change of changes) {
        const root = workspace.rootFor(change.file.path)?.root
        const key = root?.name ?? 'local'
        const bucket = byRoot.get(key) ?? { staged: [], unstaged: [] }
        if (repo.isStaged(change.file.path)) bucket.staged.push(change)
        else bucket.unstaged.push(change)
        byRoot.set(key, bucket)
      }
      for (const root of workspace.roots) {
        const bucket = byRoot.get(root.name)
        const wrapper = document.createElement('div')
        wrapper.className = 'scm-root'
        wrapper.dataset.root = root.name
        const header = document.createElement('div')
        header.className = 'scm-root-header'
        const folderEl = document.createElement('span')
        folderEl.className = 'scm-folder'
        folderEl.textContent = root.name
        folderEl.title = root.name
        header.appendChild(folderEl)
        const countEl = document.createElement('span')
        countEl.className = 'scm-root-count'
        countEl.textContent = bucket ? String(bucket.staged.length + bucket.unstaged.length) : '0'
        header.appendChild(countEl)
        wrapper.appendChild(header)
        if (bucket?.staged.length) {
          const { head, body } = scmCollapsibleSection(`staged-${root.name}`, 'Staged Changes', bucket.staged.length, 'Unstage all', 'Unstage everything in this folder', 'unstage-all')
          wrapper.appendChild(head)
          for (const change of bucket.staged) body.appendChild(scmRow(change, true))
          wrapper.appendChild(body)
        }
        if (bucket?.unstaged.length) {
          const { head, body } = scmCollapsibleSection(`changes-${root.name}`, 'Changes', bucket.unstaged.length, 'Stage all', 'Stage everything in this folder', 'stage-all')
          wrapper.appendChild(head)
          for (const change of bucket.unstaged) body.appendChild(scmRow(change, false))
          wrapper.appendChild(body)
        }
        if (!bucket || (!bucket.staged.length && !bucket.unstaged.length)) {
          const line = document.createElement('div')
          line.className = 'scm-root-clean'
          line.textContent = 'Working tree clean'
          wrapper.appendChild(line)
        }
        list.appendChild(wrapper)
      }
      const orphan = byRoot.get('local')
      if (orphan?.staged.length || orphan?.unstaged.length) {
        const wrapper = document.createElement('div')
        wrapper.className = 'scm-root'
        wrapper.dataset.root = 'local'
        const header = document.createElement('div')
        header.className = 'scm-root-header'
        const folderEl = document.createElement('span')
        folderEl.className = 'scm-folder'
        folderEl.textContent = 'local'
        header.appendChild(folderEl)
        wrapper.appendChild(header)
        for (const change of orphan.staged) wrapper.appendChild(scmRow(change, true))
        for (const change of orphan.unstaged) wrapper.appendChild(scmRow(change, false))
        list.appendChild(wrapper)
      }
    } else {
      if (staged.length) {
        const { head, body } = scmCollapsibleSection('staged', 'Staged Changes', staged.length, 'Unstage all', 'Unstage every change', 'unstage-all')
        list.appendChild(head)
        for (const change of staged) body.appendChild(scmRow(change, true))
        list.appendChild(body)
      }

      if (unstaged.length) {
        const { head, body } = scmCollapsibleSection('changes', 'Changes', unstaged.length, 'Stage all', 'Stage every change for the next commit', 'stage-all')
        list.appendChild(head)
        for (const change of unstaged) body.appendChild(scmRow(change, false))
        list.appendChild(body)
      }
    }

    if (repo.commits.length) {
      const { head, body } = scmHistorySection(repo.commits.length)
      list.appendChild(head)
      for (const commit of repo.commits) body.appendChild(scmCommitRow(commit))
      list.appendChild(body)
    }

    syncScmBadge(changes.length)
    syncCommitBox(staged.length)
  }

  function renderScm(): void {
    if (gitPhase === 'ready' && [...rootStates.values()].some((e) => e.gitState)) {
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

  function syncCommitBox(staged: number): void {
    const buttonEl = elements.scmCommit
    if (!buttonEl) return
    const hasMessage = (elements.scmMessage?.value ?? '').trim().length > 0
    buttonEl.disabled = staged === 0 || !hasMessage
    buttonEl.title = staged === 0
      ? 'Stage a change first'
      : hasMessage
        ? `Commit ${staged} staged file${staged === 1 ? '' : 's'}`
        : 'A commit needs a message'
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
    if (gitPhase === 'ready') {
      const entries = [...rootStates.values()].filter((e) => e.gitState)
      const stagedTotal = totalGitCounts().staged
      const message = elements.scmMessage?.value ?? ''
      if (stagedTotal === 0) {
        toast('Stage a change before committing', 'err')
        return
      }
      if (!message.trim()) {
        toast('A commit needs a message', 'err')
        elements.scmMessage?.focus()
        return
      }
      const succeeded: string[] = []
      const failed: string[] = []
      for (const entry of entries) {
        if (countsForState(entry.gitState).staged === 0) continue
        try {
          const result = await gitCommit(entry.repoDir, message.trim())
          const firstLine = (result.output || '').split('\\n')[0]
          const commitMatch = firstLine.match(/^\\[[^\\]]+\\]\\s*(.+)$/)
          succeeded.push(`${entry.root.name}: ${commitMatch?.[1] ?? firstLine ?? 'done'}`)
        } catch (err) {
          failed.push(`${entry.root.name}: ${(err as Error).message.split('\\n')[0]}`)
        }
      }
      if (succeeded.length) {
        if (elements.scmMessage) elements.scmMessage.value = ''
        toast(succeeded.length === 1 ? `Committed — ${succeeded[0]}` : `Committed — ${succeeded.length} folders`, 'ok')
        await refreshGit()
        refreshActiveDiffSoon()
        renderTabs()
        renderTree()
      }
      for (const failure of failed) toast(`git commit: ${failure}`, 'err')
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
    void openGitDiffTab(rowEl.dataset.gitPath!, rowEl.dataset.gitKind === 'staged', false, rowEl.dataset.gitOrig, rowEl.dataset.gitRoot)
  })

  elements.scmList?.addEventListener('click', (e) => {
    const target = e.target as HTMLElement

    // Git mode actions ─────────────────────────────────────────
    const gitAction = target.closest<HTMLElement>('[data-git-action]')?.dataset.gitAction
    if (gitAction) {
      const rowEl = target.closest<HTMLElement>('[data-git-path]')
      const path = rowEl?.dataset.gitPath
      if (!path) return
      const entry = rowEl?.dataset.gitRoot ? rootStates.get(rowEl.dataset.gitRoot) : pickDiffEntry()
      if (!entry?.repoDir) return
      const repoDir = entry.repoDir
      if (gitAction === 'open') {
        const wsPath = wsPathForEntry(entry, path)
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
            if (done && entry.root) void reloadFromDisk(entry.root.name, path)
          })
        })
      }
      return
    }
    const gitRow = target.closest<HTMLElement>('[data-git-path]')
    if (gitRow) {
      void openGitDiffTab(gitRow.dataset.gitPath!, gitRow.dataset.gitKind === 'staged', false, gitRow.dataset.gitOrig, gitRow.dataset.gitRoot)
      return
    }

    const bulk = target.closest<HTMLElement>('[data-scm-bulk]')?.dataset.scmBulk
    if (bulk === 'git-stage-all' || bulk === 'git-unstage-all') {
      const rootEl = target.closest<HTMLElement>('[data-root]')
      const rootName = rootEl?.dataset.root
      const entry = rootName ? rootStates.get(rootName) : pickDiffEntry()
      if (entry?.repoDir) {
        if (bulk === 'git-stage-all') void gitOp(() => gitStage(entry.repoDir))
        else void gitOp(() => gitUnstage(entry.repoDir))
      }
      return
    }
    if (bulk) {
      const rootEl = target.closest<HTMLElement>('[data-root]')
      const rootName = rootEl?.dataset.root
      const changed = scmChangedFiles()
        .filter((f) => !rootName || rootName === 'local' || workspace.rootFor(f.path)?.root.name === rootName)
        .map((f) => f.path)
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
    else syncCommitBox(repoStagedCount())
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
    const rootName = activeDiffArgs?.rootName
    const entry = pickDiffEntry(rootName)
    const wsPath = entry ? wsPathForEntry(entry, diffTabInfo(tabState.activePath).path) : null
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
    rootStates.clear()
    gitPhase = 'unknown'
    gitSerialized = ''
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
