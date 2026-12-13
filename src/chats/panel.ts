import {
  isApiError,
  DEFAULT_MODEL,
  streamChat,
  type ChatMessage,
  type TokenUsage,
  type ToolCall,
} from '../ollama'
import { AGENT_TOOL_DEFS } from '../agents'
import { shortModelName, cachedModels } from '../ollama'
import { createContextInsights, type ContextInsightsData } from '../ollama'
import { createSessionIdPopover } from '../session-id'
import { copyText } from '../clipboard'
import { renderMarkdown } from '../markdown'
import {
  type ChatStatus,
  type ChatDeps,
  type ImageAttachment,
  type Turn,
  type AssistantSegment,
  type ToolCallRecord,
  type StoredState,
  type ChatSession,
  type CtxSegment,
} from './types'

import {
  SYSTEM_PROMPT,
  AGENT_SYSTEM_PROMPT,
  COMMANDS,
  MAX_TOOL_ROUNDS,
  REPEAT_LIMIT,
  SESSION_LIMIT,
  STICK_TOLERANCE_PX,
  INPUT_PLACEHOLDER,
} from './constants'

import { dataUrlToBase64, createImageStager } from './images'
import { stableArgsKey, turnText, turnHasTools, sanitizeSegments, thinkLabel, titleFrom, escapeText, normRef, langFromPath, toolArgsSummary } from './helpers'
import { storedOf, readLocalState } from './persistence'
import { createMentionPicker, mentionedPaths } from './mentions'
import { createTabStrip } from './tabs'
import { createSessionPersistence } from './persistence'

/** DOM nodes the panel reads and writes; every id is looked up once at boot. */
type UiEl = {
  panel: HTMLElement
  scroll: HTMLElement
  tabs: HTMLElement
  empty: HTMLElement
  input: HTMLTextAreaElement
  send: HTMLButtonElement
  stop: HTMLButtonElement
  model: HTMLElement
  pin: HTMLElement
  pinLabel: HTMLElement
  imageStrip: HTMLElement
  imagePicker: HTMLInputElement
}

export function createChatPanel(deps: ChatDeps) {
  let sessions: ChatSession[] = []
  let activeId = ''
  /** Monotonic, so a session keeps its "New chat N" label for its whole life. */
  let seq = 0
  let persistence!: ReturnType<typeof createSessionPersistence>
  let images!: ReturnType<typeof createImageStager>
  let tabStrip!: ReturnType<typeof createTabStrip>
  /** Floating "Attach" button shown over a transcript selection. */
  let attachBtn: HTMLButtonElement | null = null
  /** The context-insights popover, while it is open. */
  let insights: ReturnType<typeof createContextInsights> | null = null
  /** The session-id popover, while it is open. */
  let sessionIdPopover: ReturnType<typeof createSessionIdPopover> | null = null
  let mentionPicker!: ReturnType<typeof createMentionPicker>

  /** The conversation on screen. */
  function activeSession(): ChatSession {
    return sessions.find((s) => s.id === activeId) ?? sessions[0]
  }

  /** Cap on the whole-file context block — set in the settings page. */
  function maxContextChars(): number {
    const configuredChars = deps.getConfig().maxContextChars
    return Number.isFinite(configuredChars) && configuredChars > 0 ? configuredChars : 24000
  }

  const elById = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T
  const el: UiEl = {
    panel: elById('chat'),
    scroll: elById('chat-scroll'),
    tabs: elById('chat-tabs'),
    empty: elById('chat-empty'),
    input: elById('chat-input') as HTMLTextAreaElement,
    send: elById('btn-send') as HTMLButtonElement,
    stop: elById('btn-stop') as HTMLButtonElement,
    model: elById('chat-model'),
    pin: elById('ctx-pin'),
    pinLabel: elById('ctx-pin-label'),
    imageStrip: elById('image-strip'),
    imagePicker: elById('image-picker') as HTMLInputElement,
  }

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
    activate: (id) => activate(id),
    close: (id) => closeSession(id),
    reorder: (ordered) => {
      sessions = ordered
      persistence.persist()
    },
  })

  persistence = createSessionPersistence({
    list: () => sessions,
    activeId: () => activeId,
    seq: () => seq,
    streaming: () => sessions.some((s) => s.streaming),
    adopt: (merged) => {
      loadSessions(merged)
      if (!sessions.length) {
        createSession()
      }
      if (!sessions.some((s) => s.id === activeId)) {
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

  restore()
  if (!sessions.length) {
    createSession()
  }
  if (!sessions.some((s) => s.id === activeId)) {
    activeId = sessions[0].id
  }

  wire()
  tabStrip.wire()
  insights = createContextInsights(
    document.getElementById('btn-context-insights') as HTMLElement,
    () => insightsData(),
  )
  sessionIdPopover = createSessionIdPopover()
  refreshModelBadge()
  showSession()

  /** What the insights popover reports for the active session. */
  function insightsData(): ContextInsightsData {
    const config = deps.getConfig()
    const session = activeSession()
    const requestedContext = config.numCtx > 0 ? config.numCtx : 0
    const matchedModel = cachedModels()?.find((model) => model.id === config.model)
    const modelContext = matchedModel?.context ?? 0
    const lastAssistantTurn = [...session.turns].reverse().find((t) => t.role === 'assistant' && t.usage)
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
      pinned: null,
      draft: '',
      images: [],
      streaming: false,
      controller: null,
      rafPending: false,
      status: 'idle',
      stick: true,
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

  /** The + button and Ctrl+Shift+K: a new conversation, the current one intact. */
  function newChat(): ChatSession {
    const session = createSession()
    activate(session.id)
    el.input.focus()
    return session
  }

  function createSession(): ChatSession {
    seq += 1
    return makeSession({
      id: `s${seq}-${Math.random().toString(36).slice(2, 7)}`,
      title: `New chat ${seq}`,
    })
  }

  function activate(id: string): void {
    const next = sessions.find((s) => s.id === id)
    if (!next || next.id === activeId) {
      return
    }
    stashDraft()
    activeId = next.id
    showSession()
  }

  /** Remember what is typed before the composer is pointed at another session. */
  function stashDraft(): void {
    const current = sessions.find((s) => s.id === activeId)
    if (current) {
      current.draft = el.input.value
    }
  }

  /** Put the active session on screen: its DOM, its controls, its status. */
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
    renderPin()
    images.renderStrip(activeSession())
    syncComposer()
    tabStrip.render()
    tabStrip.revealTab(session.id)
    insights?.refresh()
    persistence.persist()
  }

  function closeSession(id: string): void {
    const index = sessions.findIndex((s) => s.id === id)
    if (index < 0) {
      return
    }
    stashDraft()

    const [session] = sessions.splice(index, 1)
    // A stream must not outlive its tab: it would hold the request open and
    // keep writing into a detached node.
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
    // Pull the shared file after boot; the dev bridge and the Electron shell
    // both serve it, so chats follow the user across origins.
    if (import.meta.env.DEV) {
      void persistence.syncFromBridge()
    }
  }

  /** Rebuild the session list from a stored state. Existing sessions (and
   *  their DOM) are discarded — callers use this at boot or to adopt a merge. */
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
        pinned: stored.pinned && typeof stored.pinned.code === 'string' ? stored.pinned : null,
        images: (Array.isArray(stored.images) ? stored.images : []).filter(
          (img): img is ImageAttachment =>
            !!img && typeof img.dataUrl === 'string' && typeof img.name === 'string',
        ),
      })
      session.turns = (Array.isArray(stored.turns) ? stored.turns : [])
        .filter((storedTurn) => storedTurn && (storedTurn.role === 'user' || storedTurn.role === 'assistant'))
        .map((storedTurn) => {
          const base = {
            role: storedTurn.role,
            ...(storedTurn.role === 'user' && Array.isArray(storedTurn.images) && storedTurn.images.length
              ? {
                  images: storedTurn.images.filter(
                    (img): img is ImageAttachment =>
                      !!img && typeof img.dataUrl === 'string' && typeof img.name === 'string',
                  ),
                }
              : {}),
            ...(storedTurn.role === 'user' && storedTurn.attachment && typeof storedTurn.attachment.code === 'string' && typeof storedTurn.attachment.where === 'string'
              ? {
                  attachment: {
                    code: storedTurn.attachment.code,
                    language: typeof storedTurn.attachment.language === 'string' && storedTurn.attachment.language ? storedTurn.attachment.language : 'plaintext',
                    where: storedTurn.attachment.where,
                  },
                }
              : {}),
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
    seq = Number.isFinite(storedSeq) ? storedSeq : sessions.length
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

    // Image attachments: picker button, paste, and drag-and-drop onto the composer.
    const attachBtn = document.getElementById('btn-attach-image')
    attachBtn?.addEventListener('click', () => el.imagePicker.click())
    el.imagePicker.addEventListener('change', async () => {
      const files = el.imagePicker.files
      if (files?.length) {
        await images.attachFiles([...files])
      }
      el.imagePicker.value = ''
    })
    el.input.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'))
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
        // Only leave the composer for real — moving over its children must not hide the highlight.
        if (!composer.contains(e.relatedTarget as Node)) {
          composer.classList.remove('is-drop')
        }
      })
      composer.addEventListener('drop', (e) => {
        e.preventDefault()
        composer.classList.remove('is-drop')
        const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'))
        if (files.length) {
          void images.attachFiles(files)
        }
      })
    }

    document.getElementById('btn-new-chat')?.addEventListener('click', () => newChat())
    document.getElementById('btn-add-selection')?.addEventListener('click', () => addSelectionToChat())
    document.getElementById('ctx-pin-clear')?.addEventListener('click', () => clearPin())

    // Delegated from the scroll host, so it covers every session's subtree
    // including ones rebuilt from storage.
    el.scroll.addEventListener('click', (e) => onMessageClick(e))

    wireAttachButton()
  }

  /**
   * The floating "Attach to chat" button over transcript text. Showing it is
   * driven by selectionchange; hiding happens on collapse, on scroll, on
   * Escape, and once it has been used. mousedown is swallowed so pressing the
   * button does not clear the selection it is about to consume.
   */
  function wireAttachButton(): void {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'chat-attach-btn'
    btn.hidden = true
    btn.innerHTML =
      '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6 4 12l5 6M15 6l5 6-5 6"/></svg><span>Attach</span>'
    btn.addEventListener('mousedown', (e) => e.preventDefault())
    btn.addEventListener('click', () => attachChatSelection())
    document.body.appendChild(btn)
    attachBtn = btn

    const hide = () => { btn.hidden = true }
    document.addEventListener('selectionchange', () => {
      const selection = window.getSelection()
      const anchorNode = selection?.anchorNode
      const anchorElement = anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement
      const inTranscript = !!anchorElement?.closest?.('.msg-body') && el.scroll.contains(anchorElement)
      if (!selection || selection.isCollapsed || !inTranscript) {
        hide(); return
      }
      const rect = selection.getRangeAt(0).getBoundingClientRect()
      if (!rect.width && !rect.height) {
        hide(); return
      }
      // Selection scrolled entirely out of view: nothing to anchor to.
      if (rect.bottom < 0 || rect.top > window.innerHeight) {
        hide(); return
      }
      btn.hidden = false
      const buttonWidth = btn.offsetWidth
      const left = Math.min(Math.max(8, rect.left + rect.width / 2 - buttonWidth / 2), window.innerWidth - buttonWidth - 8)
      const rawTop = rect.top >= 40 ? rect.top - 34 : rect.bottom + 6
      const top = Math.min(Math.max(8, rawTop), window.innerHeight - 40)
      btn.style.left = `${left}px`
      btn.style.top = `${top}px`
    })
    // Scrolling any transcript (capture: the scroller is each session root) dismisses it.
    el.scroll.addEventListener('scroll', hide, true)
    el.scroll.addEventListener('wheel', hide, { passive: true })
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        hide()
      }
    })
    window.addEventListener('resize', hide)
  }

  function onMessageClick(e: Event): void {
    const origin = e.target as HTMLElement
    const fileRef = origin.closest<HTMLElement>('.file-ref')
    if (fileRef) {
      // Inside a <summary> a click would also toggle the fold — suppress that.
      e.preventDefault()
      const line = Number(fileRef.dataset.line || 0)
      deps.openFile(normRef(fileRef.dataset.path ?? ''), line || undefined)
      return
    }
    const session = sessionOf(origin) ?? activeSession()

    // Reasoning panel: flip it and re-render. The open state is read back off
    // the DOM, so there is only ever one source of truth for what is expanded.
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
      const turn = session.turns.find((t) => t.el === msgEl)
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

  /** Which conversation a node in the transcript belongs to. */
  function sessionOf(node: Element): ChatSession | undefined {
    const root = node.closest<HTMLElement>('.chat-session')
    return sessions.find((s) => s.id === root?.dataset.session)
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
  }

  function setActiveFile(): void {
    syncHeaderFileLinks()
  }

  /**
   * Show a linked file name next to every code-block's language tag, pointing at
   * the file the message references (and its line, when the message says one).
   * Falls back to the currently open file when the message references none.
   */
  function syncHeaderFileLinks(root?: HTMLElement): void {
    const scopedSessions = root ? sessions.filter((session) => session.root.contains(root)) : sessions
    const codeBlocks: HTMLElement[] = root
      ? Array.from((root as HTMLElement).querySelectorAll<HTMLElement>('.codeblock'))
      : scopedSessions.flatMap((session) => Array.from(session.root.querySelectorAll<HTMLElement>('.codeblock')))
    for (const block of codeBlocks) {
      block.querySelector('.cb-file')?.remove()
      const bodyEl = block.closest('.msg-body') as HTMLElement | null
      const ref = bodyEl ? fileLinkForBlock(bodyEl, block) : null
      const path = ref?.path ?? deps.getContext().path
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
      if (ref?.line) {
        button.dataset.line = String(ref.line)
      }
      button.textContent = path.split('/').pop()!
      button.title = ref?.line ? `Open ${normRef(path)}:${ref.line}` : `Open ${normRef(path)}`
      header.insertBefore(button, languageTag)
    }
  }

  /**
   * The file/line a code block refers to: the last inline file-ref in the
   * message before the block, plus the nearest "line N" mention around it.
   */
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

  /**
   * Attach the editor's current selection to the next message (Ctrl+L).
   * Returns false when nothing is selected, so callers can skip revealing the
   * panel for a no-op. The attachment belongs to one session only.
   */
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
    activeSession().pinned = { code, language: context.language || 'plaintext', where }
    renderPin()
    el.input.focus()
    return true
  }

  /**
   * Attach the current transcript selection (text highlighted in a chat
   * message) to the next message. Returns false when the selection is not
   * inside this panel's transcript, so Ctrl+L can fall back to the editor.
   */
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
    // A selection inside a fenced code block rides along with that block's language.
    const codeLanguageTag = anchorElement.closest('.codeblock')?.querySelector('.codeblock-lang')
    const inCode = !!anchorElement.closest('code') || !!anchorElement.closest('pre')
    const language = inCode && codeLanguageTag?.textContent?.trim() ? codeLanguageTag.textContent.trim() : 'markdown'
    activeSession().pinned = { code, language, where: 'chat reply' }
    renderPin()
    if (attachBtn) {
      attachBtn.hidden = true
    }
    el.input.focus()
    return true
  }

  /** The code chunk this turn carried: a chip showing where it came from, with the code one click away. */
  function buildAttachmentChip(attachment: { code: string; language: string; where: string }): HTMLElement {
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

  function renderPin(): void {
    const pinned = activeSession().pinned
    el.pin.classList.toggle('is-hidden', !pinned)
    if (pinned) {
      const lineCount = pinned.code.split('\n').length
      el.pinLabel.textContent = `${pinned.where} · ${lineCount} line${lineCount === 1 ? '' : 's'}`
      el.pinLabel.title = pinned.code
    }
  }

  function clearPin(): void {
    activeSession().pinned = null
    renderPin()
    persistence.persist()
  }

  /**
   * Edit one of your own earlier turns in place. Saving drops that turn and
   * everything after it (so the model never sees the discarded context) and
   * re-sends the edited text as a fresh message.
   */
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
    editArea.rows = Math.min(12, Math.max(2, (turn.content ?? '').split('\n').length))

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
    editArea.focus()
    editArea.setSelectionRange(editArea.value.length, editArea.value.length)
  }

  /** Truncate the conversation at `turn` and re-send `text` as a fresh user turn. */
  async function commitEditTurn(session: ChatSession, turn: Turn, messageText: string): Promise<void> {
    const idx = session.turns.indexOf(turn)
    if (idx < 0) {
      return
    }
    if (turn.images?.length) {
      session.images = [...turn.images]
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
  async function buildUserContent(session: ChatSession, raw: string): Promise<{ wire: string; contextChars: number; truncated: boolean }> {
    const text = raw.trim()
    const matchedCommand = Object.entries(COMMANDS).find(([cmd]) => text === cmd || text.startsWith(`${cmd} `))
    const instruction = matchedCommand
      ? text.length > matchedCommand[0].length
        ? `${matchedCommand[1]}\n\nAdditional request: ${text.slice(matchedCommand[0].length).trim()}`
        : matchedCommand[1]
      : text

    const payload = await contextPayload(session, text)
    return {
      wire: [instruction, ...payload.blocks].join('\n'),
      contextChars: payload.segs.reduce((total, seg) => total + seg.chars, 0),
      truncated: payload.truncated,
    }
  }

  /**
   * The context blocks that ride along with the next message, plus a description
   * of each. Built in ONE place, so the meter under the chat can never disagree
   * with what actually goes over the wire.
   */
  async function contextPayload(session: ChatSession, raw: string): Promise<{ blocks: string[]; segs: CtxSegment[]; truncated: boolean }> {
    const context = deps.getContext()
    const language = context.language || 'plaintext'
    const blocks: string[] = []
    const segs: CtxSegment[] = []

    if (context.path) {
      const full = context.content
      const truncated = full.length > maxContextChars()
      const content = truncated ? full.slice(0, maxContextChars()) : full
      blocks.push('', '---', `Active file: \`${context.path}\` (${language})`, '```' + language, content, '```')
      if (truncated) {
        blocks.push(`\n(Note: the file was truncated to ${maxContextChars()} characters.)`)
      }
      segs.push({ kind: 'file', label: context.path.split('/').pop()!, chars: content.length, truncated })
    }

    // Files pulled in with @path in the message itself, read fresh at send time.
    for (const path of mentionedPaths(raw, (candidate) => deps.fileExists(candidate))) {
      if (context.path && normRef(context.path) === path) {
        continue
      } // already the active file
      const toolResult = await deps.runAgentTool('read_file', JSON.stringify({ path }))
      if (!toolResult.ok) {
        blocks.push('', '---', `Referenced file: \`${path}\` — could not be read: ${toolResult.output}`)
        continue
      }
      blocks.push('', '---', `Referenced file: \`${path}\``, '```' + langFromPath(path), toolResult.output, '```')
      segs.push({ kind: 'file', label: path.split('/').pop()!, chars: toolResult.output.length })
    }

    // A chunk pinned with Ctrl+L, or the live selection when there is one. A
    // pinned chunk stands in for the selection it was taken from.
    const pinned = session.pinned
    const code = pinned ? pinned.code : context.selection.trim()
    if (code) {
      const label = pinned ? `Selected code from \`${pinned.where}\`` : 'Selected text'
      blocks.push('', `${label}:`, '```' + (pinned?.language || language), code, '```')
      // Count from the *range* when we have one, so this label agrees with the
      // line count shown on the switch next to it. Trimming the text to send
      // eats a trailing newline and would make the two read differently.
      const selLines = context.selectionLines
        ? context.selectionLines.end - context.selectionLines.start + 1
        : code.split('\n').length
      segs.push({
        kind: pinned ? 'pinned' : 'selection',
        label: pinned ? pinned.where : `${selLines} line${selLines === 1 ? '' : 's'}`,
        chars: code.length,
      })
    }

    return { blocks, segs, truncated: segs.some((seg) => seg.truncated) }
  }

  async function send(preset?: string): Promise<void> {
    // Everything below uses this local, never `activeSession()`: the request can
    // outlive the tab it started in, and its deltas must land in its own DOM.
    const session = activeSession()
    if (session.streaming) {
      return
    }
    const messageText = (preset ?? el.input.value).trim()
    const turnImages = session.images.slice()
    if (!messageText && !turnImages.length) {
      return
    }
    mentionPicker.close()

    const { wire: wireContent, contextChars, truncated: contextTruncated } = await buildUserContent(session, messageText)
    session.lastContext = { chars: contextChars, truncated: contextTruncated }
    const sentAttachment = session.pinned ?? undefined // the attachment is consumed by the message it rode along with
    session.pinned = null
    renderPin()
    session.images = []
    if (session === activeSession()) {
      images.renderStrip(session)
    }
    el.input.value = ''
    session.draft = ''
    autoGrow()
    el.empty.classList.add('is-hidden')

    addTurn(session, 'user', messageText, turnImages, sentAttachment)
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
        .filter((turn) => turnText(turn).trim() || (turn.images?.length ?? 0) > 0)
        .slice(-14)
        .map((turn) => ({
          role: turn.role,
          content: turnText(turn),
          ...(turn.role === 'user' && turn.images?.length
            ? { images: turn.images.map((image) => dataUrlToBase64(image.dataUrl)) }
            : {}),
        }) as ChatMessage),
    ]
    // The newest user turn carries the injected context, so swap it in.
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
    let toolRounds = 0
    let turnUsage: TokenUsage = {}
    // Repetition guard: count identical (name, args) calls this turn; past
    // REPEAT_LIMIT they get a synthetic "stop repeating" tool result instead
    // of executing. MAX_TOOL_ROUNDS is the hard backstop.
    const callCounts = new Map<string, number>()
    let loopGuardToastShown = false
    // Ollama 400s the whole round when the model emits malformed tool-call JSON
    // (common on low quants with long old_strings). Transient, not a capability
    // verdict — resample before degrading to plain chat.
    let invalidArgsRetries = 0

    /** The text segment new chunks should append to right now. */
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

    // One streamed round-trip. Pushes the assistant message (with any tool
    // calls) onto `messages` and returns those calls. Text streams into the
    // turn's current text segment via onDelta as usual.
    const streamRound = async (): Promise<ToolCall[]> => {
      let roundText = ''
      const response = await streamChat(messages, {
        model: deps.getConfig().model,
        reasoning: deps.getConfig().reasoning,
        numCtx: deps.getConfig().numCtx,
        signal: session.controller!.signal,
        tools,
        onDelta: (chunk) => {
          // The first answer token closes out the thinking phase.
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

    try {
      for (;;) {
        // Hard backstop: out of tool budget — force one plain-chat round so
        // the model must answer with what it has.
        if (toolRounds >= MAX_TOOL_ROUNDS) {
          tools = undefined
          deps.toast('Tool round limit reached — forcing an answer', 'err')
          try {
            await streamRound()
          } catch {
            // Fall through to the empty-response handling below.
          }
          break
        }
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
          // A model (or proxy) that rejects the tools field gets one retry as
          // a plain chat, so the toggle degrades instead of dead-ending.
          if (tools && isApiError(err) && /tool|function/i.test(`${err.status} ${err.message}`)) {
            tools = undefined
            resetText()
            deps.toast("This model doesn't support tools — sent as a plain message", 'err')
            continue
          }
          throw err
        }
        if (!toolCalls.length) {
          break
        }
        toolRounds += 1
        // All calls in one round render as one group, in model order. A new
        // text segment starts on the next round's first token.
        const toolCallsSegment: Extract<AssistantSegment, { type: 'toolCalls' }> = { type: 'toolCalls', calls: [] }
        assistant.segments!.push(toolCallsSegment)
        renderTurn(assistant)
        for (const call of toolCalls) {
          if (session.controller.signal.aborted) {
            break
          }
          const callRecord: ToolCallRecord = { name: call.name, args: call.arguments, running: true }
          toolCallsSegment.calls.push(callRecord)
          renderTurn(assistant)
          scrollIfNearBottom(session)
          const key = stableArgsKey(call.name, call.arguments)
          const seen = (callCounts.get(key) ?? 0) + 1
          callCounts.set(key, seen)
          if (seen > REPEAT_LIMIT) {
            // Identical call repeated — don't execute; tell the model to move on.
            const loopGuardMessage =
              'error: identical call already made with the same result. Do not repeat it — answer with what you have or try a different approach.'
            callRecord.running = false
            callRecord.ok = false
            callRecord.output = loopGuardMessage
            if (!loopGuardToastShown) {
              loopGuardToastShown = true
              deps.toast('Tool loop detected — short-circuiting repeats', 'err')
            }
            renderTurn(assistant)
            messages.push({ role: 'tool', tool_call_id: call.id, content: loopGuardMessage })
            continue
          }
          const toolResult = await deps.runAgentTool(call.name, call.arguments)
          callRecord.running = false
          callRecord.ok = toolResult.ok
          callRecord.output = toolResult.output
          renderTurn(assistant)
          messages.push({ role: 'tool', tool_call_id: call.id, content: toolResult.output })
        }
      }
      // Drop empty segments left by an abort or a textless final round.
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
      assistant.toolRounds = toolRounds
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
      // Only the active session owns the composer, so this is a no-op for a
      // request that finished while the user was reading another tab.
      syncComposer()
      refreshModelBadge()
      insights?.refresh()
      persistence.persist()
      // Tabs are the one piece of the UI that reflects a session's streaming
      // state, so re-render unconditionally — including for the active session,
      // whose tab has been showing the pulsing dot until now.
      tabStrip.render()
      if (session === activeSession()) {
        el.input.focus()
        syncHeaderFileLinks()
      }
    }
  }

  /** Status lives on the session; the tab renders its own busy/error state. */
  function setStatus(session: ChatSession, status: ChatStatus): void {
    session.status = status
    tabStrip.render()
  }

  async function regenerate(): Promise<void> {
    // Drop the trailing assistant turn, re-send the last user turn.
    const session = activeSession()
    const lastUserIdx = [...session.turns].reverse().findIndex((t) => t.role === 'user')
    if (lastUserIdx < 0) {
      return
    }
    const idx = session.turns.length - 1 - lastUserIdx
    const lastUserText = session.turns[idx].content ?? ''
    if (session.turns[idx].images?.length) {
      session.images = [...session.turns[idx].images!]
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

  /** The composer reflects the active session, so a background stream cannot hijack it. */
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
  /** Build a restored session's transcript, once, on first activation. */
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

  /** Create the DOM for a turn that already exists on the session. */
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

  function addTurn(session: ChatSession, role: 'user' | 'assistant', content: string, images?: ImageAttachment[], attachment?: { code: string; language: string; where: string }): Turn {
    const turn: Turn = { role, session, content: role === 'assistant' ? undefined : content, ...(images?.length ? { images } : {}), ...(attachment ? { attachment } : {}) }
    if (role === 'assistant') {
      turn.segments = [{ type: 'text', text: '' }]
    }
    session.turns.push(turn)
    attachTurn(session, turn)

    if (role === 'user') {
      turn.done = true
      renderTurn(turn)
      // The first thing asked names the tab.
      if (session.turns.filter((userTurn) => userTurn.role === 'user').length === 1) {
        session.title = content.trim() ? titleFrom(content) : 'Image'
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
      // Image attachments render above the text.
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
      // The Ctrl+L code chunk this message carried, if any — a fact, not a control.
      if (turn.attachment) {
        turn.bodyEl.appendChild(buildAttachmentChip(turn.attachment))
      }
      const bodyEl = turn.bodyEl
      // Text with @path tokens swapped for buttons that open the file.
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

    // Reasoning comes first when the model emitted any: expanded while it is the
    // only thing to read, collapsed once the answer takes over.
    const reasoning = (turn.reasoning ?? '').trim()
    if (reasoning) {
      const open = turn.thinkOpen ?? (assistantStreaming && !answerText.trim())
      turn.bodyEl.appendChild(buildThinkBlock(turn, reasoning, open))
    }

    // The turn's segments render in the order the model produced them.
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

/** The collapsible "Thinking…" panel. The text arrives via textContent — it is model output. */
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

  /** The agent's tool calls for one group: one row each, output in a fold. */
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

  /** A path that exists in the workspace, as a link that opens it. Null otherwise. */
  function fileRefButton(raw: string, label?: string): HTMLButtonElement | null {
    const ref = normRef(raw)
    if (!ref || !deps.fileExists(ref)) {
      return null
    }
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'file-ref'
    btn.dataset.path = ref
    btn.textContent = label ?? raw
    btn.title = `Open ${ref}`
    return btn
  }

  /** Tool args as text, with values that resolve to workspace files rendered as links. */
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
      .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
      .join(', ')
    if (flat.length > 160) {
      container.textContent = `${flat.slice(0, 160)}…`
      return
    }
    entries.forEach(([key, value], i) => {
      if (i) {
        container.append(', ')
      }
      if (typeof value === 'string') {
        const btn = fileRefButton(value)
        if (btn) {
          container.append(`${key}: `, btn)
          return
        }
      }
      container.append(`${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    })
  }

  /** Tool output; list_files / search_files rows get their file reference linked. */
  function renderToolOutput(outputPre: HTMLElement, name: string, output: string): void {
    const shouldLinkRows = name === 'search_files' || name === 'list_files'
    if (!shouldLinkRows) {
      outputPre.textContent = output
      return
    }
    const lineRe = name === 'search_files' ? /^(.+?):(\d+):(.*)$/ : /^(.+?)\s*$/
    for (const lineText of output.split('\n')) {
      const match = lineRe.exec(lineText)
      const btn = match ? fileRefButton(match[1], name === 'search_files' ? `${match[1]}:${match[2]}` : match[1]) : null
      if (match && btn) {
        outputPre.append(btn)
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
      // Scroll after the DOM grows, not before — scrolling to the pre-render
      // scrollHeight lags a frame behind the stream and never reaches bottom.
      // Runs even when the turn finished inside this frame.
      scrollIfNearBottom(session)
    })
  }

  /** Mark a turn finished and render its final state exactly once. */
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
    const btn = document.createElement('button')
    btn.className = 'btn btn-primary'
    btn.textContent = label
    btn.style.width = 'fit-content'
    btn.addEventListener('click', onClick)
    msgEl.appendChild(btn)
    session.root.appendChild(msgEl)
    scrollIfNearBottom(session, true)
  }

  function scrollIfNearBottom(session: ChatSession, force = false): void {
    // A hidden container has no meaningful scroll position, and scrolling it
    // would steal the position the visible conversation is holding.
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
  }
}

export type ChatPanel = ReturnType<typeof createChatPanel>
