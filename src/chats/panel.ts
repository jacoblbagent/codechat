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
  type UiEl,
} from './types'

import {
  SYSTEM_PROMPT,
  AGENT_SYSTEM_PROMPT,
  COMMANDS,
  MAX_TOOL_ROUNDS,
  REPEAT_LIMIT,
  TOOL_CALL_LIMITS,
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

export function createChatPanel(deps: ChatDeps) {
  let sessions: ChatSession[] = []
  let activeId = ''
  let sessionSeq = 0
  let persistence!: ReturnType<typeof createSessionPersistence>
  let images!: ReturnType<typeof createImageStager>
  let tabStrip!: ReturnType<typeof createTabStrip>
  let attachBtn: HTMLButtonElement | null = null
  let insights: ReturnType<typeof createContextInsights> | null = null
  let sessionIdPopover: ReturnType<typeof createSessionIdPopover> | null = null
  let mentionPicker!: ReturnType<typeof createMentionPicker>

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
    activate: (sessionId) => activate(sessionId),
    close: (sessionId) => closeSession(sessionId),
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

  restore()
  if (!sessions.length) {
    createSession()
  }
  if (!sessions.some((session) => session.id === activeId)) {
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
    renderPin()
    images.renderStrip(activeSession())
    syncComposer()
    tabStrip.render()
    tabStrip.revealTab(session.id)
    insights?.refresh()
    persistence.persist()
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
          (image): image is ImageAttachment =>
            !!image && typeof image.dataUrl === 'string' && typeof image.name === 'string',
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
                    (image): image is ImageAttachment =>
                      !!image && typeof image.dataUrl === 'string' && typeof image.name === 'string',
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
    document.getElementById('ctx-pin-clear')?.addEventListener('click', () => clearPin())

    el.scroll.addEventListener('click', (e) => onMessageClick(e))

    wireAttachButton()
  }

  function wireAttachButton(): void {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'chat-attach-btn'
    button.hidden = true
    button.innerHTML =
      '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6 4 12l5 6M15 6l5 6-5 6"/></svg><span>Attach</span>'
    button.addEventListener('mousedown', (e) => e.preventDefault())
    button.addEventListener('click', () => attachChatSelection())
    document.body.appendChild(button)
    attachBtn = button

    const hide = () => { button.hidden = true }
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
      if (rect.bottom < 0 || rect.top > window.innerHeight) {
        hide(); return
      }
      button.hidden = false
      const buttonWidth = button.offsetWidth
      const left = Math.min(Math.max(8, rect.left + rect.width / 2 - buttonWidth / 2), window.innerWidth - buttonWidth - 8)
      const rawTop = rect.top >= 40 ? rect.top - 34 : rect.bottom + 6
      const buttonTop = Math.min(Math.max(8, rawTop), window.innerHeight - 40)
      button.style.left = `${left}px`
      button.style.top = `${buttonTop}px`
    })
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
    activeSession().pinned = { code, language, where: 'chat reply' }
    renderPin()
    if (attachBtn) {
      attachBtn.hidden = true
    }
    el.input.focus()
    return true
  }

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
  async function buildUserContent(session: ChatSession, rawText: string): Promise<{ wire: string; contextChars: number; truncated: boolean }> {
    const text = rawText.trim()
    const matchedCommand = Object.entries(COMMANDS).find(([command]) => text === command || text.startsWith(`${command} `))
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

  async function contextPayload(session: ChatSession, rawText: string): Promise<{ blocks: string[]; segs: CtxSegment[]; truncated: boolean }> {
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

    for (const path of mentionedPaths(rawText, (candidate) => deps.fileExists(candidate))) {
      if (context.path && normRef(context.path) === path) {
        continue
      }
      const toolResult = await deps.runAgentTool('read_file', JSON.stringify({ path }))
      if (!toolResult.ok) {
        blocks.push('', '---', `Referenced file: \`${path}\` — could not be read: ${toolResult.output}`)
        continue
      }
      blocks.push('', '---', `Referenced file: \`${path}\``, '```' + langFromPath(path), toolResult.output, '```')
      segs.push({ kind: 'file', label: path.split('/').pop()!, chars: toolResult.output.length })
    }

    const pinned = session.pinned
    const code = pinned ? pinned.code : context.selection.trim()
    if (code) {
      const label = pinned ? `Selected code from \`${pinned.where}\`` : 'Selected text'
      blocks.push('', `${label}:`, '```' + (pinned?.language || language), code, '```')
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
    const sentAttachment = session.pinned ?? undefined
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
    const callCounts = new Map<string, number>()
    const toolCallCounts = new Map<string, number>()
    let loopGuardToastShown = false
    let searchLimitToastShown = false
    let forceAnswerReason: string | null = null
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

    const forceAnswer = async (): Promise<void> => {
      tools = undefined
      try {
        await streamRound()
      } catch {
        // The turn still ends cleanly with the tool results already collected.
      }
    }

    try {
      for (;;) {
        if (toolRounds >= MAX_TOOL_ROUNDS) {
          deps.toast('Tool round limit reached — forcing an answer', 'err')
          await forceAnswer()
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
          if (forceAnswerReason) {
            const skipMessage = `error: ${forceAnswerReason} limit reached — this call was not run. Answer with the results you already have.`
            callRecord.running = false
            callRecord.ok = false
            callRecord.output = skipMessage
            renderTurn(assistant)
            messages.push({ role: 'tool', tool_call_id: call.id, content: skipMessage })
            continue
          }
          const callKey = stableArgsKey(call.name, call.arguments)
          const seen = (callCounts.get(callKey) ?? 0) + 1
          callCounts.set(callKey, seen)
          toolCallCounts.set(call.name, (toolCallCounts.get(call.name) ?? 0) + 1)
          const toolLimit = TOOL_CALL_LIMITS[call.name]
          if (toolLimit !== undefined && (toolCallCounts.get(call.name) ?? 0) > toolLimit) {
            const limitMessage = `error: ${call.name} already called ${toolLimit} times this turn. The limit has been reached — answer with the results you already have.`
            callRecord.running = false
            callRecord.ok = false
            callRecord.output = limitMessage
            forceAnswerReason = call.name
            if (!searchLimitToastShown) {
              searchLimitToastShown = true
              deps.toast(`${call.name} limit reached — forcing an answer`, 'err')
            }
            renderTurn(assistant)
            messages.push({ role: 'tool', tool_call_id: call.id, content: limitMessage })
            continue
          }
          if (seen > REPEAT_LIMIT) {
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
        if (forceAnswerReason) {
          if (!session.controller.signal.aborted) await forceAnswer()
          break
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
      syncComposer()
      refreshModelBadge()
      insights?.refresh()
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
      if (turn.attachment) {
        turn.bodyEl.appendChild(buildAttachmentChip(turn.attachment))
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
  }
}
