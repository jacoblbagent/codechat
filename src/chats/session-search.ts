import { turnText } from './helpers'
import { escapeHtml } from '../lib/escape'
import type { ChatSession } from './types'

export interface SessionSearchDeps {
  list(): ChatSession[]
  activeId(): string
  activate(id: string): void
  focusComposer(): void
  closeOthers?(): void
}

const MAX_RESULTS = 20
const WIDTH = 300

interface SearchResult {
  session: ChatSession
  snippet: string
}

export function createSessionSearch(anchor: HTMLElement, deps: SessionSearchDeps) {
  const popover = document.createElement('div')
  let open = false
  let query = ''
  let selected = 0
  let results: SearchResult[] = []

  popover.className = 'ss-pop is-hidden'
  popover.setAttribute('role', 'dialog')
  popover.setAttribute('aria-label', 'Search sessions')
  document.body.appendChild(popover)
  popover.addEventListener('click', (event) => event.stopPropagation())

  const head = document.createElement('div')
  head.className = 'ss-head'
  head.innerHTML = '<span class="ss-label">Search sessions</span>'

  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'ss-input'
  input.placeholder = 'Search sessions…'
  input.setAttribute('aria-label', 'Search sessions')
  input.autocomplete = 'off'
  input.spellcheck = false

  const list = document.createElement('div')
  list.className = 'ss-list'
  list.setAttribute('role', 'listbox')
  list.setAttribute('aria-label', 'Sessions')

  popover.append(head, input, list)

  anchor.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    toggle()
  })
  anchor.setAttribute('aria-haspopup', 'dialog')
  anchor.setAttribute('aria-expanded', 'false')

  document.addEventListener('click', (event) => {
    if (!open) return
    const target = event.target as Node
    if (popover.contains(target) || anchor.contains(target)) return
    close()
  })
  document.addEventListener('keydown', (event) => {
    if (!open) return
    if (event.key === 'Escape') {
      event.stopPropagation()
      close()
      anchor.focus()
    }
  })
  window.addEventListener('resize', () => open && position())
  document.getElementById('chat-scroll')?.addEventListener('scroll', () => open && position())

  input.addEventListener('input', () => {
    query = input.value
    selected = 0
    renderList()
  })
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      move(event.key === 'ArrowDown' ? 1 : -1)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      activateAt(selected)
    }
  })

  function matches(): SearchResult[] {
    const q = query.trim().toLowerCase()
    const sessions = deps.list()
    if (!q) {
      return sessions.slice(0, MAX_RESULTS).map((session) => ({
        session,
        snippet: recentSnippet(session),
      }))
    }

    const out: SearchResult[] = []
    for (const session of sessions) {
      const title = session.title.toLowerCase()
      const text = session.turns.map((turn) => turnText(turn)).join('\n').toLowerCase()
      const titleHit = title.includes(q)
      const textHit = text.includes(q) || session.id.toLowerCase().includes(q)
      if (!titleHit && !textHit) continue
      out.push({
        session,
        snippet: titleHit ? recentSnippet(session) : firstMatchSnippet(session, q),
      })
    }
    out.sort((a, b) => {
      const aTitle = a.session.title.toLowerCase().includes(q) ? 0 : 1
      const bTitle = b.session.title.toLowerCase().includes(q) ? 0 : 1
      return aTitle - bTitle
    })
    return out.slice(0, MAX_RESULTS)
  }

  function firstMatchSnippet(session: ChatSession, q: string): string {
    for (const turn of session.turns) {
      const text = turnText(turn)
      const index = text.toLowerCase().indexOf(q)
      if (index < 0) continue
      const start = Math.max(0, index - 30)
      const end = Math.min(text.length, index + q.length + 60)
      return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`
    }
    return ''
  }

  function recentSnippet(session: ChatSession): string {
    for (let index = session.turns.length - 1; index >= 0; index -= 1) {
      const text = turnText(session.turns[index]).replace(/\s+/g, ' ').trim()
      if (!text) continue
      return text.length > 90 ? `${text.slice(0, 89)}…` : text
    }
    return ''
  }

  function renderList(): void {
    results = matches()
    if (selected >= results.length) selected = 0

    list.replaceChildren()
    if (!results.length) {
      const empty = document.createElement('div')
      empty.className = 'ss-empty'
      empty.textContent = query.trim() ? 'No sessions match the query.' : 'No sessions yet.'
      list.appendChild(empty)
      return
    }

    results.forEach((result, index) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'ss-item'
      button.dataset.id = result.session.id
      button.tabIndex = -1
      button.setAttribute('role', 'option')
      button.setAttribute('aria-selected', String(index === selected))
      if (index === selected) button.classList.add('is-selected')
      if (result.session.id === deps.activeId()) button.classList.add('is-active')

      const title = document.createElement('span')
      title.className = 'ss-title'
      title.textContent = result.session.title
      if (result.session.tabPinned) title.classList.add('is-pinned')

      const snippet = document.createElement('span')
      snippet.className = 'ss-snippet'
      snippet.textContent = result.snippet || `${result.session.turns.length} turn${result.session.turns.length === 1 ? '' : 's'}`

      const meta = document.createElement('span')
      meta.className = 'ss-meta'
      const turnCount = result.session.turns.length
      meta.textContent = `${result.session.tabPinned ? 'pinned · ' : ''}${turnCount} turn${turnCount === 1 ? '' : 's'}${result.session.id === deps.activeId() ? ' · active' : ''}`

      button.append(title, snippet, meta)
      button.addEventListener('click', () => activateAt(index))
      list.appendChild(button)
    })
  }

  function move(delta: number): void {
    if (!results.length) return
    selected = (selected + delta + results.length) % results.length
    paintSelection()
  }

  function paintSelection(): void {
    const rows = [...list.querySelectorAll<HTMLButtonElement>('.ss-item')]
    rows.forEach((row, index) => {
      row.classList.toggle('is-selected', index === selected)
      row.setAttribute('aria-selected', String(index === selected))
    })
    rows[selected]?.scrollIntoView({ block: 'nearest' })
  }

  function activateAt(index: number): void {
    const result = results[index]
    if (!result) return
    close()
    deps.activate(result.session.id)
    deps.focusComposer()
  }

  function position(): void {
    if (!anchor.isConnected) return
    const rect = anchor.getBoundingClientRect()
    popover.style.width = `${WIDTH}px`
    popover.style.left = `${Math.min(Math.max(8, rect.right - WIDTH), window.innerWidth - WIDTH - 8)}px`
    popover.style.maxHeight = `${Math.min(420, window.innerHeight - 16)}px`
    const spaceBelow = window.innerHeight - rect.bottom - 12
    if (spaceBelow >= 220 || spaceBelow > rect.top - 12) {
      popover.style.top = `${rect.bottom + 6}px`
      popover.style.bottom = 'auto'
    } else {
      popover.style.top = 'auto'
      popover.style.bottom = `${window.innerHeight - rect.top + 6}px`
    }
  }

  function render(): void {
    position()
    renderList()
  }

  function show(): void {
    open = true
    deps.closeOthers?.()
    query = ''
    input.value = ''
    selected = 0
    popover.classList.remove('is-hidden')
    anchor.setAttribute('aria-expanded', 'true')
    render()
    input.focus({ preventScroll: true })
  }

  function close(): void {
    open = false
    popover.classList.add('is-hidden')
    anchor.setAttribute('aria-expanded', 'false')
  }

  function toggle(): void {
    if (open) close()
    else show()
  }

  return {
    get isOpen() {
      return open
    },
    toggle,
    show,
    close,
    refresh(): void {
      if (open) renderList()
    },
  }
}
