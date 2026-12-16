import {
  isApiError,
  DEFAULT_MODEL,
  streamChat,
  type ChatMessage,
  type TokenUsage,
  type ToolCall,
} from '../ollama'
import { AGENT_TOOL_DEFS } from '../agent'
import { shortModelName, cachedModels } from '../ollama'
import { createContextInsights, type ContextInsightsData } from '../ollama'
import { createSessionIdPopover } from './session-id'
import { createSessionSearch } from './session-search'
import { copyText } from '../lib/clipboard'
import { renderMarkdown } from '../lib/markdown'
import {
  type ChatStatus,
  type ChatDeps,
  type ImageAttachment,
  type Turn,
  type AssistantSegment,
  type ToolCallRecord,
  type StoredState,
  type ChatSession,
  type ChatAttachment,
  type UiEl,
} from './types'

import {
  SYSTEM_PROMPT,
  AGENT_SYSTEM_PROMPT,
  SESSION_LIMIT,
  STICK_TOLERANCE_PX,
  INPUT_PLACEHOLDER,
} from './constants'

import { dataUrlToBase64, createImageStager, sanitizeAttachments } from './helpers'
import { createToolGuard } from './tool-guard'
import { turnText, turnHasTools, sanitizeSegments, thinkLabel, titleFrom, escapeText, normRef, toolArgsSummary } from './helpers'
import { storedOf, readLocalState } from './persistence'
import { createMentionPicker } from './helpers'
import { createAttachButton, type AttachButton } from './attach-button'
import { createContextPayload } from './context-payload'
import { createTabStrip } from './tabs'
import { createSessionPersistence } from './persistence'
import { diffStat } from '../source-control'
import { fileIcon } from '../monaco'

export function createChatPanel(deps: ChatDeps) {
  let sessions: ChatSession[] = []
  let activeId = ''
  let sessionSeq = 0
  let persistence!: ReturnType<typeof createSessionPersistence>
  let images!: ReturnType<typeof createImageStager>
  let tabStrip!: ReturnType<typeof createTabStrip>
  let sessionSearch: ReturnType<typeof createSessionSearch> | null = null
  let attachButton: AttachButton | null = null
  let insights: ReturnType<typeof createContextInsights> | null = null
  let sessionIdPopover: ReturnType<typeof createSessionIdPopover> | null = null
  let mentionPicker!: ReturnType<typeof createMentionPicker>
  let contextPayload!: ReturnType<typeof createContextPayload>

  function activeSession(): ChatSession {
    return sessions.find((session) => session.id === activeId) ?? sessions[0]
  }

  function maxContextChars(): number {
    const configuredChars = deps.getConfig().maxContextChars
    return Number.isFinite(configuredChars) && configuredChars > 0 ? configuredChars : 24000
  }

  const elById = <TElement extends HTMLElement>(domId: string): TElement => document.getElementById(domId) as TElement
  const el: UiEl = {
    panel: elById('chat'),
    scroll: elById('chat-scroll'),
    tabs: elById('chat-tabs'),
    empty: elById('chat-empty'),
    input: elById('chat-input') as HTMLTextAreaElement,
    send: elById('btn-send') as HTMLButtonElement,
    stop: elById('btn-stop') as HTMLButtonElement,
    model: elById('chat-model'),
    pins: elById('ctx-pins'),
    imageStrip: elById('image-strip'),
    imagePicker: elById('image-picker') as HTMLInputElement,
    filesChanged: elById('files-changed'),
    filesChangedToggle: elById('files-changed-toggle') as HTMLButtonElement,
    filesChangedCount: elById('files-changed-count'),
    filesChangedStat: elById('files-changed-stat'),
  }

  /* ── Files changed (this chat) ──────────────────────────────
     Collapsed row above the input; opening it accordions the list open
     under the row, inside the composer. */
  const filesChangedList = elById('files-changed-list')
  let filesChangedOpen = false

  function splitPath(path: string): { base: string; dir: string } {
    const slashIndex = path.lastIndexOf('/')
    return slashIndex >= 0 ? { base: path.slice(slashIndex + 1), dir: path.slice(0, slashIndex + 1) } : { base: path, dir: '' }
  }

  function statSpans(stat: { added: number; removed: number }): HTMLElement {
    const statEl = document.createElement('span')
    statEl.className = 'scm-stat'
    if (stat.added) {
      const addedSpan = document.createElement('b')
      addedSpan.textContent = `+${stat.added}`
      statEl.appendChild(addedSpan)
    }
    if (stat.removed) {
      const removedSpan = document.createElement('i')
      removedSpan.textContent = `−${stat.removed}`
      statEl.appendChild(removedSpan)
    }
    statEl.title = `${stat.added} added, ${stat.removed} removed`
    return statEl
  }

  function trackedChangedFiles(session: ChatSession): Array<[string, { added: number; removed: number }]> {
    return [...session.changedFiles.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }

  let gitStatsCache: Map<string, { added: number; removed: number }> | null = null
  let gitStatsLoading = false

  function ensureGitStats(): void {
    if (gitStatsCache || gitStatsLoading || !deps.gitStats) return
    const paths = [...activeSession().changedFiles.keys()]
    if (!paths.length) {
      gitStatsCache = new Map()
      return
    }
    gitStatsLoading = true
    deps.gitStats(paths).then((map) => {
      gitStatsCache = new Map(Object.entries(map ?? {}))
      gitStatsLoading = false
      if (filesChangedOpen) renderFilesChangedList()
      renderFilesChanged()
    }).catch(() => {
      gitStatsLoading = false
      gitStatsCache = new Map()
    })
  }

  // Session stats win; fall back to git's uncommitted diff (dev host only),
  // then to the live workspace diff (entries recorded as zero, e.g. from
  // builds that never tracked counts).
  function displayStat(path: string, stat: { added: number; removed: number }): { added: number; removed: number } {
    if (stat.added > 0 || stat.removed > 0) return stat
    const git = gitStatsCache?.get(path)
    if (git && (git.added > 0 || git.removed > 0)) return git
    const live = deps.fileStat(path)
    return live && (live.added > 0 || live.removed > 0) ? live : stat
  }

  function renderFilesChangedList(): void {
    ensureGitStats()
    const session = activeSession()
    filesChangedList.replaceChildren()
    const entries = trackedChangedFiles(session)
    for (const [path, stat] of entries) {
      const shown = displayStat(path, stat)
      const { base, dir } = splitPath(path)
      const row = document.createElement('div')
      row.className = 'fc-row'
      row.title = path
      const icon = document.createElement('span')
      icon.className = 'row-icon'
      icon.innerHTML = fileIcon(base)
      const name = document.createElement('span')
      name.className = 'fc-name'
      name.textContent = base
      const dirEl = document.createElement('span')
      dirEl.className = 'fc-dir'
      dirEl.textContent = dir
      row.append(icon, name, dirEl, statSpans(shown))
      row.addEventListener('click', () => {
        deps.openFile(path)
      })
      filesChangedList.appendChild(row)
    }
  }

  function setFilesChangedOpen(open: boolean): void {
    filesChangedOpen = open
    filesChangedList.hidden = !open
    el.filesChangedToggle.setAttribute('aria-expanded', String(open))
    el.filesChangedToggle.classList.toggle('is-open', open)
    if (open) renderFilesChangedList()
  }

  function renderFilesChanged(): void {
    ensureGitStats()
    const session = activeSession()
    let added = 0
    let removed = 0
    const entries = trackedChangedFiles(session)
    for (const [path, stat] of entries) {
      const shown = displayStat(path, stat)
      added += shown.added
      removed += shown.removed
    }
    const count = entries.length
    el.filesChanged.hidden = count === 0
    el.filesChangedCount.textContent = String(count)
    el.filesChangedStat.replaceChildren()
    if (added) {
      const addedSpan = document.createElement('b')
      addedSpan.textContent = `+${added}`
      el.filesChangedStat.appendChild(addedSpan)
    }
    if (removed) {
      const removedSpan = document.createElement('i')
      removedSpan.textContent = `−${removed}`
      el.filesChangedStat.appendChild(removedSpan)
    }
    if (count === 0) setFilesChangedOpen(false)
    else if (filesChangedOpen) renderFilesChangedList()
  }

  function noteFileChanged(path: string, before: string, after: string): void {
    const session = activeSession()
    gitStatsCache = null
    const stat = diffStat(before, after)
    if (stat.added === 0 && stat.removed === 0) return
    const prev = session.changedFiles.get(path) ?? { added: 0, removed: 0 }
    session.changedFiles.set(path, { added: prev.added + stat.added, removed: prev.removed + stat.removed })
    renderFilesChanged()
  }

  el.filesChangedToggle.addEventListener('click', (event) => {
    event.preventDefault()
    setFilesChangedOpen(!filesChangedOpen)
  })

  mentionPicker = createMentionPicker({
    input: el.input,
    listPaths: () => deps.listPaths(),
    fileExists: (path) => deps.fileExists(path),
    onAccept: () => autoGrow(),
  })

  tabStrip = createTabStrip({
    el: el.tabs,
    list: () => sessions,
    activeId: () => activeId,
    popover: () => sessionIdPopover,
    activate: (sessionId) => activate(sessionId),
    close: (sessionId) => closeSession(sessionId),
    togglePin: (sessionId) => toggleSessionPin(sessionId),
    reorder: (ordered) => {
      sessions = ordered
      persistence.persist()
    },
  })

  persistence = createSessionPersistence({
    list: () => sessions,
    activeId: () => activeId,
    seq: () => sessionSeq,
    streaming: () => sessions.some((session) => session.streaming),
    adopt: (merged) => {
      loadSessions(merged)
      if (!sessions.length) {
        createSession()
      }
      if (!sessions.some((session) => session.id === activeId)) {
        activeId = sessions[0].id
      }
      if (el.scroll.isConnected) {
        showSession()
      }
    },
  })

  images = createImageStager({
    session: () => activeSession(),
    toast: (message, kind) => deps.toast(message, kind),
    persist: () => persistence.persist(),
    imageStrip: el.imageStrip,
  })

  contextPayload = createContextPayload({
    getContext: deps.getContext,
    fileExists: deps.fileExists,
    runAgentTool: deps.runAgentTool,
    maxContextChars,
  })

  restore()
  if (!sessions.length) {
    createSession()
  }
  if (!sessions.some((session) => session.id === activeId)) {
    activeId = sessions[0].id
  }

  wire()
  tabStrip.wire()
  sessionSearch = createSessionSearch(
    document.getElementById('btn-session-search') as HTMLElement,
    {
      list: () => sessions,
      activeId: () => activeId,
      activate: (id) => activate(id),
      focusComposer: () => el.input.focus(),
      closeOthers: () => insights?.close(),
    },
  )

  insights = createContextInsights(
    document.getElementById('btn-context-insights') as HTMLElement,
    () => insightsData(),
    () => sessionSearch?.close(),
  )
  sessionIdPopover = createSessionIdPopover()
  refreshModelBadge()
  showSession()

  function insightsData(): ContextInsightsData {
    const config = deps.getConfig()
    const session = activeSession()
    const requestedContext = config.numCtx > 0 ? config.numCtx : 0
    const matchedModel = cachedModels()?.find((model) => model.id === config.model)
    const modelContext = matchedModel?.context ?? 0
    const lastAssistantTurn = [...session.turns].reverse().find((turn) => turn.role === 'assistant' && turn.usage)
    return {
      model: config.model,
      requestedCtx: requestedContext,
      modelContext,
      effectiveCtx: requestedContext || modelContext,
      usage: lastAssistantTurn?.usage,
      toolRounds: lastAssistantTurn?.toolRounds ?? 0,
      turns: session.turns.length,
      truncated: session.lastContext?.truncated ?? false,
      contextChars: session.lastContext?.chars ?? 0,
      maxContextChars: maxContextChars(),
    }
  }

  /* ── sessions ─────────────────────────────────────────────── */
  function makeSession(init: { id: string; title: string } & Partial<ChatSession>): ChatSession {
    const root = document.createElement('div')
    root.className = 'chat-session is-hidden'
    root.dataset.session = init.id
    el.scroll.appendChild(root)

    const session: ChatSession = {
      turns: [],
      rendered: true,
      pinned: [],
      draft: '',
      images: [],
      streaming: false,
      controller: null,
      rafPending: false,
      status: 'idle',
      stick: true,
      tabPinned: false,
      changedFiles: new Map(),
      ...init,
      root,
    }
    root.addEventListener('scroll', () => {
      const distanceFromBottom = root.scrollHeight - root.scrollTop - root.clientHeight
      session.stick = distanceFromBottom < STICK_TOLERANCE_PX
    }, { passive: true })
    root.addEventListener('wheel', (e) => {
      if (e.deltaY < 0) {
        session.stick = false
      }
    }, { passive: true })
    sessions.push(session)
    return session
  }

  function newChat(): ChatSession {
    const session = createSession()
    activate(session.id)
    el.input.focus()
    return session
  }

  function createSession(): ChatSession {
    sessionSeq += 1
    return makeSession({
      id: `s${sessionSeq}-${Math.random().toString(36).slice(2, 7)}`,
      title: `New chat ${sessionSeq}`,
    })
  }

  function activate(sessionId: string): void {
    const next = sessions.find((session) => session.id === sessionId)
    if (!next || next.id === activeId) {
      return
    }
    stashDraft()
    activeId = next.id
    showSession()
  }

  function stashDraft(): void {
    const current = sessions.find((session) => session.id === activeId)
    if (current) {
      current.draft = el.input.value
    }
  }

  function showSession(): void {
    mentionPicker.close()
    const session = activeSession()
    for (const other of sessions) {
      other.root.classList.toggle('is-hidden', other.id !== session.id)
    }
    renderSession(session)

    el.empty.classList.toggle('is-hidden', session.turns.length > 0)
    el.input.value = session.draft
    autoGrow()
    renderPins()
    setFilesChangedOpen(false)
    renderFilesChanged()
    images.renderStrip(activeSession())
    syncComposer()
    tabStrip.render()
    tabStrip.revealTab(session.id)
    insights?.refresh()
    sessionSearch?.refresh()
    persistence.persist()
  }

  function toggleSessionPin(sessionId: string): void {
    const session = sessions.find((s) => s.id === sessionId)
    if (!session) return
    session.tabPinned = !session.tabPinned
    persistence.persist()
    tabStrip.render()
  }

  function closeSession(sessionId: string): void {
    const index = sessions.findIndex((session) => session.id === sessionId)
    if (index < 0) {
      return
    }
    stashDraft()

    const [session] = sessions.splice(index, 1)
    session.controller?.abort()
    session.root.remove()

    if (session.id === activeId) {
      if (!sessions.length) {
        createSession()
      }
      activeId = sessions[Math.min(index, sessions.length - 1)].id
      showSession()
      el.input.focus()
    } else {
      tabStrip.render()
    }
    persistence.persist()
  }

  /* ── persistence ──────────────────────────────────────────── */

  function restore(): void {
    const localState = readLocalState()
    if (localState) {
      loadSessions(localState)
    }
    if (import.meta.env.DEV) {
      void persistence.syncFromBridge()
    }
  }

  function restoreChangedFiles(stored: Record<string, { added: number; removed: number }> | undefined): Map<string, { added: number; removed: number }> {
    const result = new Map<string, { added: number; removed: number }>()
    if (!stored || typeof stored !== 'object') {
      return result
    }
    for (const [path, stat] of Object.entries(stored)) {
      if (!path || !stat || (typeof stat.added !== 'number' && typeof stat.removed !== 'number')) {
        continue
      }
      const added = typeof stat.added === 'number' && Number.isFinite(stat.added) ? Math.max(0, stat.added) : 0
      const removed = typeof stat.removed === 'number' && Number.isFinite(stat.removed) ? Math.max(0, stat.removed) : 0
      // Keep zero-count entries from before stats existed; the live workspace
      // and git fallbacks at render time fill them in when possible.
      result.set(path, { added, removed })
    }
    return result
  }

  function loadSessions(parsed: StoredState): void {
    for (const session of sessions) session.root.remove()
    sessions = []
    for (const stored of parsed.sessions.slice(0, SESSION_LIMIT)) {
      if (!stored || typeof stored.id !== 'string' || !stored.id) {
        continue
      }
      const session = makeSession({
        id: stored.id,
        title: typeof stored.title === 'string' && stored.title ? stored.title : 'New chat',
        draft: typeof stored.draft === 'string' ? stored.draft : '',
        pinned: sanitizeAttachments(stored.pinned),
        tabPinned: stored.tabPinned === true,
        changedFiles: restoreChangedFiles(stored.changedFiles),
        images: (Array.isArray(stored.images) ? stored.images : []).filter(
          (image): image is ImageAttachment =>
            !!image && typeof image.dataUrl === 'string' && typeof image.name === 'string',
        ),
      })
      session.turns = (Array.isArray(stored.turns) ? stored.turns : [])
        .filter((storedTurn) => storedTurn && (storedTurn.role === 'user' || storedTurn.role === 'assistant'))
        .map((storedTurn) => {
          const attachments = storedTurn.role === 'user'
            ? sanitizeAttachments([
                ...(Array.isArray(storedTurn.attachments) ? storedTurn.attachments : []),
                ...(storedTurn.attachment ? [storedTurn.attachment] : []),
              ])
            : []
          const base = {
            role: storedTurn.role,
            ...(storedTurn.role === 'user' && Array.isArray(storedTurn.images) && storedTurn.images.length
              ? {
                  images: storedTurn.images.filter(
                    (image): image is ImageAttachment =>
                      !!image && typeof image.dataUrl === 'string' && typeof image.name === 'string',
                  ),
                }
              : {}),
            ...(attachments.length ? { attachments } : {}),
            reasoning: typeof storedTurn.reasoning === 'string' ? storedTurn.reasoning : undefined,
            ...(typeof storedTurn.thinkStart === 'number' ? { thinkStart: storedTurn.thinkStart } : {}),
            ...(typeof storedTurn.thinkEnd === 'number' ? { thinkEnd: storedTurn.thinkEnd } : {}),
            ...(typeof storedTurn.thinkOpen === 'boolean' ? { thinkOpen: storedTurn.thinkOpen } : {}),
            done: true,
            session,
          }
          if (storedTurn.role === 'user') {
            return { ...base, content: typeof storedTurn.content === 'string' ? storedTurn.content : '' }
          }
          return { ...base, segments: sanitizeSegments(storedTurn) }
        })
      session.rendered = false
      session.updatedAt = typeof stored.updatedAt === 'number' ? stored.updatedAt : 0
      session.sig = JSON.stringify(storedOf(session))
    }

    const storedSeq = Number(parsed.seq)
    sessionSeq = Number.isFinite(storedSeq) ? storedSeq : sessions.length
    activeId = typeof parsed.activeId === 'string' ? parsed.activeId : ''
  }

  /* ── wiring ───────────────────────────────────────────────── */
  function wire(): void {
    el.send.addEventListener('click', () => void send())
    el.stop.addEventListener('click', () => stop())

    el.input.addEventListener('keydown', (e) => {
      if (mentionPicker.handleKey(e)) {
        return
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        void send()
      }
    })
    el.input.addEventListener('input', () => {
      autoGrow()
      el.input.placeholder = el.input.value.trimStart().startsWith('/')
        ? 'Slash command — Enter to run'
        : INPUT_PLACEHOLDER
      mentionPicker.update()
    })
    el.input.addEventListener('click', () => mentionPicker.update())
    window.addEventListener('resize', () => mentionPicker.close())

    const imageAttachBtn = document.getElementById('btn-attach-image')
    imageAttachBtn?.addEventListener('click', () => el.imagePicker.click())
    el.imagePicker.addEventListener('change', async () => {
      const files = el.imagePicker.files
      if (files?.length) {
        await images.attachFiles([...files])
      }
      el.imagePicker.value = ''
    })
    el.input.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files ?? [])].filter((file) => file.type.startsWith('image/'))
      if (!files.length) {
        return
      }
      e.preventDefault()
      void images.attachFiles(files)
    })
    const composer = document.getElementById('composer')
    if (composer) {
      composer.addEventListener('dragover', (e) => {
        if (![...(e.dataTransfer?.types ?? [])].includes('Files')) {
          return
        }
        e.preventDefault()
        composer.classList.add('is-drop')
      })
      composer.addEventListener('dragleave', (e) => {
        if (!composer.contains(e.relatedTarget as Node)) {
          composer.classList.remove('is-drop')
        }
      })
      composer.addEventListener('drop', (e) => {
        e.preventDefault()
        composer.classList.remove('is-drop')
        const files = [...(e.dataTransfer?.files ?? [])].filter((file) => file.type.startsWith('image/'))
        if (files.length) {
          void images.attachFiles(files)
        }
      })
    }

    document.getElementById('btn-new-chat')?.addEventListener('click', () => newChat())
    document.getElementById('btn-add-selection')?.addEventListener('click', () => addSelectionToChat())

    el.scroll.addEventListener('click', (e) => onMessageClick(e))

    attachButton = createAttachButton({
      scroll: el.scroll,
      onAttach: () => attachChatSelection(),
    })
  }

  function onMessageClick(e: Event): void {
    const origin = e.target as HTMLElement
    const fileRef = origin.closest<HTMLElement>('.file-ref')
    if (fileRef) {
      e.preventDefault()
      const line = Number(fileRef.dataset.line || 0)
      deps.openFile(normRef(fileRef.dataset.path ?? ''), line || undefined)
      return
    }
    const session = sessionOf(origin) ?? activeSession()

    const thinkBtn = origin.closest<HTMLElement>('[data-think]')
    if (thinkBtn) {
      const thinkingTurn = session.turns[Number(thinkBtn.dataset.think)]
      if (thinkingTurn) {
        thinkingTurn.thinkOpen = !thinkBtn.closest('.think')?.classList.contains('is-open')
        renderTurn(thinkingTurn)
      }
      return
    }

    const editBtn = origin.closest<HTMLElement>('[data-edit-user]')
    if (editBtn) {
      const msgEl = editBtn.closest<HTMLElement>('.msg')
      const turn = session.turns.find((candidateTurn) => candidateTurn.el === msgEl)
      if (turn) {
        startEditTurn(session, turn)
      }
      return
    }

    const actionButton = origin.closest<HTMLElement>('[data-act]')
    if (!actionButton) {
      const retry = origin.closest<HTMLElement>('[data-retry]')
      if (retry) {
        void regenerate()
      }
      const copyMsg = origin.closest<HTMLElement>('[data-copy-msg]')
      if (copyMsg) {
        const idx = Number(copyMsg.dataset.copyMsg)
        const copiedTurn = session.turns[idx]
        void copyText(copiedTurn ? turnText(copiedTurn) : '').then((ok) =>
          deps.toast(ok ? 'Message copied' : 'Clipboard unavailable', ok ? 'ok' : 'err'),
        )
      }
      return
    }

    const action = actionButton.dataset.act!
    const wrapper = actionButton.closest<HTMLElement>('.codeblock')
    if (!wrapper) {
      return
    }
    const codeEl = wrapper.querySelector('code')
    const code = codeEl?.textContent ?? ''

    if (action === 'copy') {
      void copyText(code).then((ok) =>
        deps.toast(ok ? 'Code copied' : 'Clipboard unavailable', ok ? 'ok' : 'err'),
      )
    }
  }

  function sessionOf(node: Element): ChatSession | undefined {
    const root = node.closest<HTMLElement>('.chat-session')
    return sessions.find((session) => session.id === root?.dataset.session)
  }

  /* ── public api ───────────────────────────────────────────── */
  function focus(): void {
    el.input.focus()
  }

  function refreshModelBadge(): void {
    const { model } = deps.getConfig()
    const modelId = model || DEFAULT_MODEL
    el.model.textContent = shortModelName(modelId)
    el.model.title = modelId
    insights?.refresh()
    sessionSearch?.refresh()
  }

  function setActiveFile(): void {
    syncHeaderFileLinks()
  }

  function syncHeaderFileLinks(root?: HTMLElement): void {
    const scopedSessions = root ? sessions.filter((session) => session.root.contains(root)) : sessions
    const codeBlocks: HTMLElement[] = root
      ? Array.from((root as HTMLElement).querySelectorAll<HTMLElement>('.codeblock'))
      : scopedSessions.flatMap((session) => Array.from(session.root.querySelectorAll<HTMLElement>('.codeblock')))
    for (const block of codeBlocks) {
      block.querySelector('.cb-file')?.remove()
      const bodyEl = block.closest('.msg-body') as HTMLElement | null
      const blockRef = bodyEl ? fileLinkForBlock(bodyEl, block) : null
      const path = blockRef?.path ?? deps.getContext().path
      if (!path || !deps.fileExists(normRef(path))) {
        continue
      }
      const header = block.querySelector('.codeblock-head')
      const languageTag = block.querySelector('.codeblock-lang')
      if (!header || !languageTag) {
        continue
      }
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'file-ref cb-file'
      button.dataset.path = normRef(path)
      if (blockRef?.line) {
        button.dataset.line = String(blockRef.line)
      }
      button.textContent = path.split('/').pop()!
      button.title = blockRef?.line ? `Open ${normRef(path)}:${blockRef.line}` : `Open ${normRef(path)}`
      header.insertBefore(button, languageTag)
    }
  }

  function fileLinkForBlock(bodyEl: HTMLElement, block: HTMLElement): { path: string; line: number } | null {
    const refs = Array.from(bodyEl.querySelectorAll<HTMLElement>('.file-ref')).filter(
      (candidate) => !block.contains(candidate) && !!(candidate.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING),
    )
    if (!refs.length) {
      return null
    }
    const lastFileRef = refs[refs.length - 1]
    const path = normRef(lastFileRef.dataset.path ?? '')
    if (!path) {
      return null
    }
    let line = 0
    const range = document.createRange()
    range.setStartAfter(lastFileRef)
    range.setEndBefore(block)
    const textAfterRef = range.toString()
    const lineMatch = /line[s]?\s*(\d+)/i.exec(textAfterRef)
    if (lineMatch) {
      line = Number(lineMatch[1])
    }
    else {
      const rangeBeforeRef = document.createRange()
      rangeBeforeRef.setStartBefore(bodyEl)
      rangeBeforeRef.setEndBefore(lastFileRef)
      const textBeforeRef = rangeBeforeRef.toString().slice(-300)
      const earlierLineMatch = /line[s]?\s*(\d+)/i.exec(textBeforeRef)
      if (earlierLineMatch) {
        line = Number(earlierLineMatch[1])
      }
    }
    return { path, line }
  }

  function addAttachment(session: ChatSession, attachment: ChatAttachment): void {
    const alreadyAttached = session.pinned.some(
      (existing) => existing.where === attachment.where && existing.code === attachment.code,
    )
    if (alreadyAttached) return
    session.pinned.push(attachment)
    if (session === activeSession()) renderPins()
    persistence.persist()
  }

  function addSelectionToChat(): boolean {
    const context = deps.getContext()
    const code = context.selection.trim()
    if (!code) {
      deps.toast('Select some code in the editor first', 'err')
      return false
    }
    const selLines = context.selectionLines
    const where = `${context.path ?? 'editor'}${
      selLines ? `:${selLines.start}${selLines.end !== selLines.start ? `-${selLines.end}` : ''}` : ''
    }`
    addAttachment(activeSession(), { code, language: context.language || 'plaintext', where })
    el.input.focus()
    return true
  }

  function attachChatSelection(): boolean {
    const selection = window.getSelection()
    const anchorNode = selection?.anchorNode
    const anchorElement = anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement
    if (!selection || selection.isCollapsed || !anchorElement?.closest?.('.msg-body') || !el.scroll.contains(anchorElement)) {
      return false
    }
    const code = selection.toString().trim()
    if (!code) {
      return false
    }
    const codeLanguageTag = anchorElement.closest('.codeblock')?.querySelector('.codeblock-lang')
    const inCode = !!anchorElement.closest('code') || !!anchorElement.closest('pre')
    const language = inCode && codeLanguageTag?.textContent?.trim() ? codeLanguageTag.textContent.trim() : 'markdown'
    addAttachment(activeSession(), { code, language, where: 'chat reply' })
    attachButton?.hide()
    el.input.focus()
    return true
  }

  function buildAttachmentChip(attachment: ChatAttachment): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'msg-attachment'
    const lineCount = attachment.code.split('\n').length
    wrap.innerHTML =
      `<button class="msg-attachment-btn" type="button" aria-expanded="false" title="Toggle the attached code">` +
      `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6 4 12l5 6M15 6l5 6-5 6"/></svg>` +
      `<span class="msg-attachment-label">${escapeText(attachment.where)} · ${lineCount} line${lineCount === 1 ? '' : 's'}</span>` +
      `</button>`
    const codePre = document.createElement('pre')
    codePre.className = 'msg-attachment-code'
    codePre.hidden = true
    codePre.textContent = attachment.code
    const toggleButton = wrap.querySelector('.msg-attachment-btn')!
    const toggle = () => {
      codePre.hidden = !codePre.hidden
      toggleButton.setAttribute('aria-expanded', String(!codePre.hidden))
      wrap.classList.toggle('is-open', !codePre.hidden)
    }
    toggleButton.addEventListener('click', toggle)
    wrap.appendChild(codePre)
    return wrap
  }

  function renderPins(): void {
    const pinned = activeSession().pinned
    el.pins.replaceChildren()
    for (const [index, attachment] of pinned.entries()) {
      const lineCount = attachment.code.split('\n').length
      const chip = document.createElement('div')
      chip.className = 'ctx-pin'
      chip.innerHTML =
        '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6 4 12l5 6M15 6l5 6-5 6"/></svg>' +
        '<span class="ctx-pin-label"></span>' +
        '<button class="ctx-pin-x" type="button" title="Remove attached code" aria-label="Remove attached code">×</button>'
      const label = chip.querySelector<HTMLElement>('.ctx-pin-label')!
      label.textContent = `${attachment.where} · ${lineCount} line${lineCount === 1 ? '' : 's'}`
      label.title = attachment.code
      chip.querySelector('button')!.addEventListener('click', () => removePin(index))
      el.pins.appendChild(chip)
    }
  }

  function removePin(index: number): void {
    const session = activeSession()
    if (index < 0 || index >= session.pinned.length) return
    session.pinned.splice(index, 1)
    renderPins()
    persistence.persist()
  }

  function startEditTurn(session: ChatSession, turn: Turn): void {
    if (session !== activeSession()) {
      return
    }
    if (session.streaming) {
      deps.toast('Wait for the reply to finish first', 'err')
      return
    }
    if (!turn.bodyEl) {
      return
    }

    const editArea = document.createElement('textarea')
    editArea.className = 'edit-area'
    editArea.value = turn.content ?? ''

    const growEdit = (): void => {
      editArea.style.height = 'auto'
      editArea.style.height = `${Math.min(editArea.scrollHeight, 180)}px`
    }
    editArea.addEventListener('input', growEdit)

    const actionRow = document.createElement('div')
    actionRow.className = 'edit-actions'
    const saveButton = document.createElement('button')
    saveButton.className = 'btn btn-primary edit-save'
    saveButton.textContent = 'Save & resend'
    const cancelButton = document.createElement('button')
    cancelButton.className = 'cb-btn edit-cancel'
    cancelButton.textContent = 'Cancel'

    const restore = () => renderTurn(turn)
    cancelButton.addEventListener('click', restore)
    saveButton.addEventListener('click', () => {
      const editedText = editArea.value.trim()
      if (!editedText) {
        deps.toast('Message is empty', 'err')
        return
      }
      void commitEditTurn(session, turn, editedText)
    })
    editArea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        saveButton.click()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        restore()
      }
    })

    actionRow.append(saveButton, cancelButton)
    turn.bodyEl.replaceChildren(editArea, actionRow)
    growEdit()
    editArea.focus()
    editArea.setSelectionRange(editArea.value.length, editArea.value.length)
  }

  async function commitEditTurn(session: ChatSession, turn: Turn, messageText: string): Promise<void> {
    const idx = session.turns.indexOf(turn)
    if (idx < 0) {
      return
    }
    if (turn.images?.length) {
      session.images = [...turn.images]
    }
    if (turn.attachments?.length) {
      session.pinned = turn.attachments.map((attachment) => ({ ...attachment }))
      renderPins()
    }
    session.turns = session.turns.slice(0, idx)
    session.root.replaceChildren()
    session.rendered = true
    for (const restoredTurn of session.turns) {
      restoredTurn.done = true
      attachTurn(session, restoredTurn)
      renderTurn(restoredTurn)
    }
    await send(messageText)
  }

  /* ── sending ──────────────────────────────────────────────── */
  async function send(preset?: string): Promise<void> {
    const session = activeSession()
    if (session.streaming) {
      return
    }
    const messageText = (preset ?? el.input.value).trim()
    const turnImages = session.images.slice()
    if (!messageText && !turnImages.length && !session.pinned.length) {
      return
    }
    mentionPicker.close()

    const { wire: wireContent, contextChars, truncated: contextTruncated } = await contextPayload.buildUserContent(session, messageText)
    session.lastContext = { chars: contextChars, truncated: contextTruncated }
    const sentAttachments = session.pinned.slice()
    session.pinned = []
    renderPins()
    session.images = []
    if (session === activeSession()) {
      images.renderStrip(session)
    }
    el.input.value = ''
    session.draft = ''
    autoGrow()
    el.empty.classList.add('is-hidden')

    addTurn(session, 'user', messageText, turnImages, sentAttachments)
    const assistant = addTurn(session, 'assistant', '')
    session.stick = true
    session.streaming = true
    setStatus(session, 'busy')
    syncComposer()
    persistence.persist()

    const agent = deps.getConfig().agent
    const messages: ChatMessage[] = [
      { role: 'system', content: agent ? AGENT_SYSTEM_PROMPT : SYSTEM_PROMPT },
      ...session.turns
        .slice(0, -1)
        .filter((turn) => turnText(turn).trim() || (turn.images?.length ?? 0) > 0 || (turn.attachments?.length ?? 0) > 0)
        .slice(-14)
        .map((turn) => ({
          role: turn.role,
          content: turnText(turn),
          ...(turn.role === 'user' && turn.images?.length
            ? { images: turn.images.map((image) => dataUrlToBase64(image.dataUrl)) }
            : {}),
        }) as ChatMessage),
    ]
    const lastUser = messages.map((message, index) => ({ message, index })).filter(({ message }) => message.role === 'user').pop()
    const carriedImages = turnImages.map((image) => dataUrlToBase64(image.dataUrl))
    if (lastUser) {
      messages[lastUser.index] = { role: 'user', content: wireContent, ...(carriedImages.length ? { images: carriedImages } : {}) }
    }
    else {
      messages.push({ role: 'user', content: wireContent, ...(carriedImages.length ? { images: carriedImages } : {}) })
    }

    session.controller = new AbortController()
    let tools: typeof AGENT_TOOL_DEFS[number][] | undefined = agent ? [...AGENT_TOOL_DEFS] : undefined
    let turnUsage: TokenUsage = {}
    const guard = createToolGuard()
    let repeatToastShown = false
    let invalidArgsRetries = 0

    const currentTextSegment = (): { type: 'text'; text: string } => {
      const segments = assistant.segments!
      const lastSegment = segments[segments.length - 1]
      if (lastSegment && lastSegment.type === 'text') {
        return lastSegment
      }
      const textSegment = { type: 'text' as const, text: '' }
      segments.push(textSegment)
      return textSegment
    }
    const resetText = () => {
      assistant.segments = [{ type: 'text', text: '' }]
      renderTurn(assistant)
    }

    const streamRound = async (): Promise<ToolCall[]> => {
      let roundText = ''
      const response = await streamChat(messages, {
        model: deps.getConfig().model,
        reasoning: deps.getConfig().reasoning,
        numCtx: deps.getConfig().numCtx,
        signal: session.controller!.signal,
        tools,
        onDelta: (chunk) => {
          if (assistant.thinkStart && !assistant.thinkEnd) {
            assistant.thinkEnd = Date.now()
          }
          currentTextSegment().text += chunk
          roundText += chunk
          scheduleRender(session, assistant)
        },
          onReasoning: (chunk) => {
          if (!assistant.thinkStart) {
            assistant.thinkStart = Date.now()
          }
          assistant.reasoning = (assistant.reasoning ?? '') + chunk
          scheduleRender(session, assistant)
        },
      })
      if (response.usage) {
        turnUsage = {
          promptTokens: response.usage.promptTokens,
          cachedPromptTokens: response.usage.cachedPromptTokens,
          completionTokens: (turnUsage.completionTokens ?? 0) + (response.usage.completionTokens ?? 0),
        }
      }
      messages.push(
        response.toolCalls.length
          ? { role: 'assistant', content: roundText, tool_calls: response.toolCalls }
          : { role: 'assistant', content: roundText },
      )
      return response.toolCalls
    }

    // Ends tool use: one last round with tools removed and an explicit
    // instruction, so the model writes its answer instead of a stray call.
    const forceAnswer = async (reason: string): Promise<void> => {
      deps.toast(`Tool use stopped: ${reason} — asking for an answer`, 'err')
      tools = undefined
      messages.push({
        role: 'user',
        content: `Tool use has ended for this turn (${reason}). Do not call any tools. Using only the tool results above, write your final answer now: what you found, what you changed (with file paths), and anything left undone.`,
      })
      const before = turnText(assistant).length
      try {
        await streamRound()
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') throw err
        // Any other failure: the turn still ends with the results collected.
      }
      if (turnText(assistant).length === before) {
        currentTextSegment().text += `(Stopped calling tools: ${reason}. The model gave no final answer.)`
        renderTurn(assistant)
      }
    }

    try {
      for (;;) {
        let toolCalls: ToolCall[]
        try {
          toolCalls = await streamRound()
        } catch (err) {
          if (
            tools &&
            isApiError(err) &&
            err.status === 400 &&
            /invalid tool call arguments/i.test(err.message) &&
            invalidArgsRetries < 2
          ) {
            invalidArgsRetries += 1
            resetText()
            deps.toast('Model emitted a malformed tool call — retrying', 'err')
            continue
          }
          if (tools && isApiError(err) && /tool|function/i.test(`${err.status} ${err.message}`)) {
            tools = undefined
            resetText()
            deps.toast("This model doesn't support tools — sent as a plain message", 'err')
            continue
          }
          throw err
        }
        invalidArgsRetries = 0 // the retry budget is per round, not per turn
        if (!toolCalls.length || !tools) {
          break
        }
        const toolCallsSegment: Extract<AssistantSegment, { type: 'toolCalls' }> = { type: 'toolCalls', calls: [] }
        assistant.segments!.push(toolCallsSegment)
        renderTurn(assistant)
        let lastToolMessage: ChatMessage | null = null
        for (const call of toolCalls) {
          if (session.controller.signal.aborted) {
            break
          }
          const callRecord: ToolCallRecord = { name: call.name, args: call.arguments, running: true }
          toolCallsSegment.calls.push(callRecord)
          renderTurn(assistant)
          scrollIfNearBottom(session)
          const blocked = guard.before(call.name, call.arguments) // repeat / budget / already stopped
          let output: string
          if (blocked !== null) {
            callRecord.ok = false
            output = blocked
            if (!guard.stopReason && !repeatToastShown) {
              repeatToastShown = true
              deps.toast('Repeated tool call blocked', 'err')
            }
          } else {
            const toolResult = await deps.runAgentTool(call.name, call.arguments)
            callRecord.ok = toolResult.ok
            output = toolResult.output + guard.after(call.name, toolResult.ok, toolResult.output)
          }
          callRecord.running = false
          callRecord.output = output
          renderTurn(assistant)
          lastToolMessage = { role: 'tool', tool_call_id: call.id, content: output }
          messages.push(lastToolMessage)
        }
        session.controller.signal.throwIfAborted() // stop mid-batch → the AbortError path below
        const outcome = guard.endRound()
        if (outcome.stop) {
          await forceAnswer(outcome.stop)
          break
        }
        if (outcome.note && lastToolMessage) {
          lastToolMessage.content = `${lastToolMessage.content}\n\n${outcome.note}` // steer without a fake turn
        }
      }
      assistant.segments = assistant.segments!.filter((segment) => (segment.type === 'toolCalls' ? segment.calls.length > 0 : true))
      const segments = assistant.segments!
      const lastSegment = segments[segments.length - 1]
      if (lastSegment?.type === 'text' && !lastSegment.text.trim()) {
        segments.pop()
      }
      if (!turnText(assistant).trim() && !turnHasTools(assistant)) {
        assistant.segments!.push({ type: 'text', text: '(The model returned an empty response.)' })
      }
      assistant.usage = turnUsage
      assistant.toolRounds = guard.rounds
      finalize(session, assistant)
      setStatus(session, 'ready')
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        const partialText = turnText(assistant)
        assistant.segments = assistant.segments!.filter((segment) => (segment.type === 'toolCalls' ? segment.calls.length > 0 : true))
        const lastSegment = assistant.segments![assistant.segments!.length - 1]
        if (lastSegment?.type === 'text' && !lastSegment.text.trim()) {
          assistant.segments!.pop()
        }
        if (!turnText(assistant).trim()) {
          assistant.segments!.push({ type: 'text', text: '(stopped)' })
        }
        finalize(session, assistant)
        deps.toast('Generation stopped', 'ok')
        setStatus(session, partialText.trim() ? 'ready' : 'idle')
      } else {
        const errorMessage = isApiError(err) ? err.message : (err as Error).message
        assistant.done = true
        if (turnText(assistant).trim()) {
          renderTurn(assistant)
        }
        else {
          assistant.el?.remove()
          session.turns.pop()
        }
        pushSystem(session, errorMessage)
        if (isApiError(err) && err.status === 0) {
          pushAction(session, 'Open settings', () => deps.openSettings())
        }
        setStatus(session, 'error')
      }
    } finally {
      session.streaming = false
      session.controller = null
      syncComposer()
      refreshModelBadge()
      insights?.refresh()
      sessionSearch?.refresh()
      persistence.persist()
      tabStrip.render()
      if (session === activeSession()) {
        el.input.focus()
        syncHeaderFileLinks()
      }
    }
  }

  function setStatus(session: ChatSession, status: ChatStatus): void {
    session.status = status
    tabStrip.render()
  }

  async function regenerate(): Promise<void> {
    const session = activeSession()
    const lastUserIdx = [...session.turns].reverse().findIndex((turn) => turn.role === 'user')
    if (lastUserIdx < 0) {
      return
    }
    const idx = session.turns.length - 1 - lastUserIdx
    const lastUserText = session.turns[idx].content ?? ''
    if (session.turns[idx].images?.length) {
      session.images = [...session.turns[idx].images!]
    }
    if (session.turns[idx].attachments?.length) {
      session.pinned = session.turns[idx].attachments!.map((attachment) => ({ ...attachment }))
      renderPins()
    }
    session.turns = session.turns.slice(0, idx)
    session.root.replaceChildren()
    session.rendered = true
    for (const restoredTurn of session.turns) {
      restoredTurn.done = true
      attachTurn(session, restoredTurn)
      renderTurn(restoredTurn)
    }
    await send(lastUserText)
  }

  function stop(): void {
    activeSession().controller?.abort()
  }

  function syncComposer(): void {
    const session = activeSession()
    if (!session) {
      return
    }
    el.stop.hidden = !session.streaming
    el.send.hidden = session.streaming
    el.send.disabled = session.streaming
    el.input.placeholder = el.input.value.trimStart().startsWith('/')
      ? 'Slash command — Enter to run'
      : INPUT_PLACEHOLDER
  }

  /* ── rendering ────────────────────────────────────────────── */
  function renderSession(session: ChatSession): void {
    if (session.rendered) {
      return
    }
    session.root.replaceChildren()
    for (const turn of session.turns) {
      attachTurn(session, turn)
      renderTurn(turn)
    }
    session.rendered = true
  }

  function attachTurn(session: ChatSession, turn: Turn): void {
    const turnEl = document.createElement('div')
    turnEl.className = `msg msg-${turn.role}`

    const roleEl = document.createElement('div')
    roleEl.className = 'msg-role'
    roleEl.innerHTML =
      turn.role === 'user'
        ? '<span class="who-user">You</span>'
        : '<span class="who-ai">✦ Ollama</span>'

    const actions = document.createElement('span')
    actions.className = 'msg-actions'
    actions.innerHTML =
      (turn.role === 'user' ? '<button class="cb-btn" data-edit-user="1">Edit</button>' : '') +
      `<button class="cb-btn" data-copy-msg="${session.turns.indexOf(turn)}">Copy</button>`
    roleEl.appendChild(actions)

    const bodyEl = document.createElement('div')
    bodyEl.className = 'msg-body'

    turnEl.append(roleEl, bodyEl)
    session.root.appendChild(turnEl)

    turn.session = session
    turn.el = turnEl
    turn.bodyEl = bodyEl
  }

  function addTurn(session: ChatSession, role: 'user' | 'assistant', content: string, images?: ImageAttachment[], attachments?: ChatAttachment[]): Turn {
    const turn: Turn = {
      role,
      session,
      content: role === 'assistant' ? undefined : content,
      ...(images?.length ? { images } : {}),
      ...(attachments?.length ? { attachments } : {}),
    }
    if (role === 'assistant') {
      turn.segments = [{ type: 'text', text: '' }]
    }
    session.turns.push(turn)
    attachTurn(session, turn)

    if (role === 'user') {
      turn.done = true
      renderTurn(turn)
      if (session.turns.filter((userTurn) => userTurn.role === 'user').length === 1) {
        const fallbackTitle = images?.length ? 'Image' : attachments?.length ? 'Code' : 'New chat'
        session.title = content.trim() ? titleFrom(content) : fallbackTitle
        tabStrip.render()
      }
    } else {
      turn.bodyEl!.classList.add('cursor-blink')
    }

    return turn
  }

  function renderTurn(turn: Turn): void {
    if (!turn.bodyEl) {
      return
    }
    if (turn.role === 'user') {
      turn.bodyEl.textContent = ''
      if (turn.images?.length) {
        const imagesRow = document.createElement('div')
        imagesRow.className = 'msg-images'
        for (const image of turn.images) {
          const imageEl = document.createElement('img')
          imageEl.src = image.dataUrl
          imageEl.alt = image.name
          imageEl.title = image.name
          imagesRow.appendChild(imageEl)
        }
        turn.bodyEl.appendChild(imagesRow)
      }
      if (turn.attachments?.length) {
        for (const attachment of turn.attachments) {
          turn.bodyEl.appendChild(buildAttachmentChip(attachment))
        }
      }
      const bodyEl = turn.bodyEl
      for (const part of (turn.content ?? '').split(/(@[A-Za-z0-9_./-]+)/g)) {
        const refMatch = /^@([A-Za-z0-9_./-]+)$/.exec(part)
        const fileRef = refMatch ? normRef(refMatch[1]) : ''
        const fileRefBtn = fileRef && deps.fileExists(fileRef) ? fileRefButton(fileRef, part) : null
        if (fileRefBtn) {
          bodyEl.appendChild(fileRefBtn)
        }
        else {
          bodyEl.appendChild(document.createTextNode(part))
        }
      }
      return
    }
    const assistantStreaming = !turn.done
    const answerText = turnText(turn)
    turn.bodyEl.classList.toggle('cursor-blink', assistantStreaming && !answerText.trim())
    turn.bodyEl.innerHTML = ''

    const reasoning = (turn.reasoning ?? '').trim()
    if (reasoning) {
      const open = turn.thinkOpen ?? (assistantStreaming && !answerText.trim())
      turn.bodyEl.appendChild(buildThinkBlock(turn, reasoning, open))
    }

    for (const segment of turn.segments ?? []) {
      if (segment.type === 'toolCalls') {
        if (segment.calls.length) {
          turn.bodyEl.appendChild(buildToolCalls(segment.calls))
        }
        continue
      }
      if (!segment.text.trim()) {
        continue
      }
      const { html } = renderMarkdown(segment.text, { isFileRef: (candidate) => deps.fileExists(normRef(candidate)) })
      const markdownFragment = document.createElement('div')
      markdownFragment.innerHTML = html
      while (markdownFragment.firstChild) turn.bodyEl.appendChild(markdownFragment.firstChild)
    }
    syncHeaderFileLinks(turn.bodyEl)

    if (!assistantStreaming && answerText.trim()) {
      const footer = document.createElement('div')
      footer.className = 'msg-actions'
      footer.innerHTML = '<button class="cb-btn" data-retry="1">Regenerate</button>'
      turn.bodyEl.appendChild(footer)
    }
  }

  function buildToolInputs(argsJson: string): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'tool-call-inputs'
    const label = document.createElement('div')
    label.className = 'tool-call-inputs-label'
    label.textContent = 'Inputs'
    const pre = document.createElement('pre')
    pre.className = 'tool-call-inputs-body'
    pre.textContent = formatToolArgs(argsJson)
    wrap.append(label, pre)
    return wrap
  }

  function formatToolArgs(argsJson: string): string {
    if (!argsJson) return '(no arguments)'
    try {
      const parsed = JSON.parse(argsJson)
      return JSON.stringify(parsed, null, 2)
    } catch {
      return argsJson
    }
  }

  function buildThinkBlock(turn: Turn, reasoning: string, open: boolean): HTMLElement {
    const thinkBox = document.createElement('div')
    thinkBox.className = `think${open ? ' is-open' : ''}`

    const headerButton = document.createElement('button')
    headerButton.type = 'button'
    headerButton.className = 'think-head'
    headerButton.dataset.think = String(turn.session.turns.indexOf(turn))
    headerButton.setAttribute('aria-expanded', String(open))
    headerButton.innerHTML =
      '<svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 3l5 5-5 5"/></svg>'
    const headerLabel = document.createElement('span')
    headerLabel.textContent = thinkLabel(turn, reasoning.length, !turn.done)
    headerButton.appendChild(headerLabel)

    const bodyEl = document.createElement('div')
    bodyEl.className = 'think-body'
    bodyEl.textContent = reasoning

    thinkBox.append(headerButton, bodyEl)
    return thinkBox
  }

  function buildToolCalls(calls: ToolCallRecord[]): HTMLElement {
    const toolCallsBox = document.createElement('div')
    toolCallsBox.className = 'tool-calls'
    for (const call of calls) {
      const callRow = document.createElement('details')
      callRow.className = `tool-call${call.running ? ' is-running' : call.ok === false ? ' is-err' : ' is-ok'}`
      if (call.running) {
        callRow.open = false
      }
      const summary = document.createElement('summary')
      const icon = document.createElement('span')
      icon.className = 'tool-call-icon'
      icon.textContent = call.running ? '…' : call.ok === false ? '✕' : '✓'
      const nameEl = document.createElement('span')
      nameEl.className = 'tool-call-name'
      nameEl.textContent = call.name
      const argsEl = document.createElement('span')
      argsEl.className = 'tool-call-args'
      renderToolArgs(argsEl, call.args)
      summary.append(icon, nameEl, argsEl)
      callRow.appendChild(summary)
      callRow.appendChild(buildToolInputs(call.args))
      if (call.output !== undefined) {
        const outputPre = document.createElement('pre')
        outputPre.className = 'tool-call-out'
        renderToolOutput(outputPre, call.name, call.output)
        callRow.appendChild(outputPre)
      }
      toolCallsBox.appendChild(callRow)
    }
    return toolCallsBox
  }

  function fileRefButton(rawRef: string, label?: string): HTMLButtonElement | null {
    const normalizedRef = normRef(rawRef)
    if (!normalizedRef || !deps.fileExists(normalizedRef)) {
      return null
    }
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'file-ref'
    button.dataset.path = normalizedRef
    button.textContent = label ?? rawRef
    button.title = `Open ${normalizedRef}`
    return button
  }

  function renderToolArgs(container: HTMLElement, argsJson: string): void {
    let parsed: unknown = null
    try {
      parsed = JSON.parse(argsJson || '{}')
    } catch {
      parsed = null
    }
    const entries =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? Object.entries(parsed as Record<string, unknown>)
        : []
    if (!entries.length) {
      container.textContent = toolArgsSummary(argsJson)
      return
    }
    const flat = entries
      .map(([propertyKey, value]) => `${propertyKey}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
      .join(', ')
    if (flat.length > 160) {
      container.textContent = `${flat.slice(0, 160)}…`
      return
    }
    entries.forEach(([propertyKey, value], index) => {
      if (index) {
        container.append(', ')
      }
      if (typeof value === 'string') {
        const button = fileRefButton(value)
        if (button) {
          container.append(`${propertyKey}: `, button)
          return
        }
      }
      container.append(`${propertyKey}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    })
  }

  function renderToolOutput(outputPre: HTMLElement, name: string, output: string): void {
    const shouldLinkRows = name === 'search_files' || name === 'list_files'
    if (!shouldLinkRows) {
      outputPre.textContent = output
      return
    }
    const lineRe = name === 'search_files' ? /^(.+?):(\d+):(.*)$/ : /^(.+?)\s*$/
    for (const lineText of output.split('\n')) {
      const match = lineRe.exec(lineText)
      const button = match ? fileRefButton(match[1], name === 'search_files' ? `${match[1]}:${match[2]}` : match[1]) : null
      if (match && button) {
        outputPre.append(button)
        if (name === 'search_files') {
          outputPre.append(document.createTextNode(`:${match[3]}`))
        }
        outputPre.append(document.createTextNode('\n'))
      } else {
        outputPre.append(document.createTextNode(`${lineText}\n`))
      }
    }
  }

  function scheduleRender(session: ChatSession, turn: Turn): void {
    if (session.rafPending || turn.done) {
      return
    }
    session.rafPending = true
    requestAnimationFrame(() => {
      session.rafPending = false
      if (!turn.done) {
        renderTurn(turn)
      }
      scrollIfNearBottom(session)
    })
  }

  function finalize(session: ChatSession, turn: Turn): void {
    turn.done = true
    renderTurn(turn)
    scrollIfNearBottom(session)
    syncHeaderFileLinks()
  }

  function pushSystem(session: ChatSession, text: string): void {
    const msgEl = document.createElement('div')
    msgEl.className = 'msg'
    msgEl.innerHTML = `<div class="msg-err">${escapeText(text)}</div>`
    session.root.appendChild(msgEl)
    scrollIfNearBottom(session, true)
  }

  function pushAction(session: ChatSession, label: string, onClick: () => void): void {
    const msgEl = document.createElement('div')
    msgEl.className = 'msg'
    const button = document.createElement('button')
    button.className = 'btn btn-primary'
    button.textContent = label
    button.style.width = 'fit-content'
    button.addEventListener('click', onClick)
    msgEl.appendChild(button)
    session.root.appendChild(msgEl)
    scrollIfNearBottom(session, true)
  }

  function scrollIfNearBottom(session: ChatSession, force = false): void {
    if (session !== activeSession()) {
      return
    }
    if (force) {
      session.stick = true
    }
    const root = session.root
    if (session.stick) {
      root.scrollTop = root.scrollHeight
    }
  }

  function autoGrow(): void {
    const input = el.input
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight, 180)}px`
  }

  return {
    send,
    stop,
    focus,
    newChat,
    refreshModelBadge,
    setActiveFile,
    addSelectionToChat,
    attachChatSelection,
    noteFileChanged,
  }
}

export type ChatPanel = ReturnType<typeof createChatPanel>
