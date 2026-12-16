import type { ChatSession, TabStripDeps } from './types'

export function createTabStrip(deps: TabStripDeps) {
  let drag: {
    id: string
    tab: HTMLElement
    section: HTMLElement
    x0: number
    y0: number
    moved: boolean
    pointerId: number
  } | null = null
  let suppressTabClick = false

  function pinSeg(): HTMLElement | null {
    return deps.el.querySelector<HTMLElement>('.chat-tabs-pinned')
  }

  function track(): HTMLElement | null {
    return deps.el.querySelector<HTMLElement>('.chat-tabs-track')
  }

  function buildTab(session: ChatSession): HTMLElement {
    const active = session.id === deps.activeId()

    const sessionTab = document.createElement('div')
    sessionTab.className = 'chat-tab'
    if (active) sessionTab.classList.add('is-active')
    if (session.streaming) sessionTab.classList.add('is-busy')
    if (session.tabPinned) sessionTab.classList.add('is-pinned')
    sessionTab.dataset.session = session.id
    sessionTab.title = session.title
    sessionTab.setAttribute('role', 'tab')
    sessionTab.setAttribute('aria-selected', String(active))
    sessionTab.tabIndex = active ? 0 : -1

    const name = document.createElement('span')
    name.className = 'chat-tab-name'
    name.textContent = session.title

    const pin = document.createElement('button')
    pin.type = 'button'
    pin.className = 'chat-tab-pin'
    pin.dataset.pin = session.id
    pin.title = session.tabPinned ? `Unpin ${session.title}` : `Pin ${session.title}`
    pin.setAttribute('aria-label', pin.title)
    pin.setAttribute('aria-pressed', String(session.tabPinned))
    pin.innerHTML = PIN_SVG
    pin.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      deps.togglePin(session.id)
    })
    pin.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
    })
    pin.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      e.stopPropagation()
    })

    const info = document.createElement('button')
    info.type = 'button'
    info.className = 'chat-tab-i'
    info.dataset.info = session.id
    info.setAttribute('aria-label', `Show session ID for ${session.title}`)
    info.setAttribute('aria-haspopup', 'dialog')
    info.setAttribute('aria-expanded', 'false')
    info.textContent = 'i'
    info.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      deps.popover()?.toggle(session.id, info)
    })
    info.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
    })
    info.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      e.stopPropagation()
    })

    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'chat-tab-x'
    close.dataset.close = session.id
    close.title = `Close ${session.title}`
    close.setAttribute('aria-label', `Close ${session.title}`)
    close.textContent = '×'

    sessionTab.append(name, pin, info, close)
    return sessionTab
  }

  function render(): void {
    cancelDrag()
    deps.popover()?.close()
    const el = deps.el
    el.replaceChildren()
    const pinned = deps.list().filter((session) => session.tabPinned)
    const rest = deps.list().filter((session) => !session.tabPinned)

    if (pinned.length) {
      const seg = document.createElement('div')
      seg.className = 'chat-tabs-pinned'
      for (const session of pinned) seg.appendChild(buildTab(session))
      el.appendChild(seg)
    }

    const trackEl = document.createElement('div')
    trackEl.className = 'chat-tabs-track'
    for (const session of rest) trackEl.appendChild(buildTab(session))
    el.appendChild(trackEl)
    updateScrollEdges()
  }

  function updateScrollEdges(): void {
    for (const section of deps.el.querySelectorAll<HTMLElement>('.chat-tabs-track, .chat-tabs-pinned')) {
      const max = section.scrollWidth - section.clientWidth
      section.classList.toggle('is-scroll-start', max > 1 && section.scrollLeft <= 1)
      section.classList.toggle('is-scroll-end', max > 1 && section.scrollLeft >= max - 1)
    }
  }

  function wire(): void {
    const el = deps.el
    el.addEventListener('click', (e) => {
      if (suppressTabClick) {
        suppressTabClick = false
        return
      }
      const target = e.target as HTMLElement
      const close = target.closest<HTMLElement>('[data-close]')
      if (close?.dataset.close) {
        e.stopPropagation()
        deps.close(close.dataset.close)
        return
      }
      const sessionTab = target.closest<HTMLElement>('[data-session]')
      if (sessionTab?.dataset.session) deps.activate(sessionTab.dataset.session)
    })

    el.addEventListener('keydown', (e) => {
      const sessionTab = (e.target as HTMLElement).closest<HTMLElement>('[data-session]')
      if (!sessionTab) return
      const sessions = deps.list()
      const index = sessions.findIndex((session) => session.id === sessionTab.dataset.session)
      if (index < 0) return

      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault()
        const next = sessions[index + (e.key === 'ArrowRight' ? 1 : -1)]
        if (!next) return
        deps.activate(next.id)
        focusTab(next.id)
        return
      } else {
        return
      }
      deps.activate(sessions[index].id)
      focusTab(sessions[index].id)
    })

    el.addEventListener('pointerdown', (e) => onPointerDown(e))
    el.addEventListener('pointermove', (e) => onPointerMove(e))
    el.addEventListener('pointerup', (e) => onPointerUp(e))
    el.addEventListener('pointercancel', (e) => onPointerUp(e))

    el.addEventListener('wheel', (e) => {
      const target = e.target as HTMLElement
      const section = target.closest<HTMLElement>('.chat-tabs-track, .chat-tabs-pinned')
      if (!section) return
      const delta = e.deltaX !== 0 ? e.deltaX : e.deltaY
      if (delta === 0) return
      e.preventDefault()
      section.scrollLeft -= delta
      updateScrollEdges()
    }, { passive: false })

    el.addEventListener('scroll', updateScrollEdges, { capture: true, passive: true })
    window.addEventListener('resize', updateScrollEdges)
  }

  function sectionOf(sessionId: string): HTMLElement | null {
    const tab = deps.el.querySelector<HTMLElement>(`[data-session="${sessionId}"]`)
    return tab ? tab.parentElement : null
  }

  function focusTab(sessionId: string): void {
    deps.el.querySelector<HTMLElement>(`[data-session="${sessionId}"]`)?.focus()
  }

  function revealTab(sessionId: string): void {
    const el = deps.el
    const sessionTab = el.querySelector<HTMLElement>(`[data-session="${sessionId}"]`)
    if (!sessionTab) return
    const section = sessionTab.parentElement
    if (!section) return
    const strip = section.getBoundingClientRect()
    const rect = sessionTab.getBoundingClientRect()
    if (rect.left < strip.left) section.scrollLeft -= strip.left - rect.left
    else if (rect.right > strip.right) section.scrollLeft += rect.right - strip.right
  }

  function onPointerDown(e: PointerEvent): void {
    suppressTabClick = false
    if (e.button !== 0 || e.pointerType === 'touch') return
    const target = e.target as HTMLElement
    if (target.closest('[data-close], [data-info], [data-pin]')) return
    const sessionTab = target.closest<HTMLElement>('[data-session]')
    if (!sessionTab?.dataset.session) return
    drag = {
      id: sessionTab.dataset.session,
      tab: sessionTab,
      section: sessionTab.parentElement as HTMLElement,
      x0: e.clientX,
      y0: e.clientY,
      moved: false,
      pointerId: e.pointerId,
    }
  }

  function onPointerMove(e: PointerEvent): void {
    const current = drag
    if (!current || e.pointerId !== current.pointerId) return

    if (!current.moved) {
      if (Math.abs(e.clientX - current.x0) < 5 && Math.abs(e.clientY - current.y0) < 5) return
      current.moved = true
      current.tab.classList.add('is-dragging')
      document.body.classList.add('is-tab-dragging')
      try {
        current.section.setPointerCapture(e.pointerId)
      } catch {
      }
    }

    let before: HTMLElement | null = null
    for (const other of current.section.querySelectorAll<HTMLElement>('[data-session]')) {
      if (other === current.tab) continue
      const rect = other.getBoundingClientRect()
      if (e.clientX < rect.left + rect.width / 2) {
        before = other
        break
      }
    }
    if (before) {
      if (current.tab.nextElementSibling !== before) current.section.insertBefore(current.tab, before)
    } else if (current.section.lastElementChild !== current.tab) {
      current.section.appendChild(current.tab)
    }

    const strip = current.section.getBoundingClientRect()
    if (e.clientX < strip.left + 24) current.section.scrollLeft -= 9
    else if (e.clientX > strip.right - 24) current.section.scrollLeft += 9
  }

  function onPointerUp(e: PointerEvent): void {
    const current = drag
    if (!current || e.pointerId !== current.pointerId) return
    const { moved, id: sessionId } = current
    cancelDrag()
    if (!moved) return
    suppressTabClick = true
    window.setTimeout(() => {
      suppressTabClick = false
    }, 250)
    commitTabOrder(sessionId)
  }

  function cancelDrag(): void {
    const current = drag
    if (!current) return
    drag = null
    try {
      current.section.releasePointerCapture(current.pointerId)
    } catch {
    }
    current.tab.classList.remove('is-dragging')
    document.body.classList.remove('is-tab-dragging')
  }

  function commitTabOrder(sessionId: string): void {
    const sessions = deps.list()
    const pinnedIds = [...deps.el.querySelectorAll<HTMLElement>('.chat-tabs-pinned [data-session]')].map(
      (tab) => tab.dataset.session ?? '',
    )
    const restIds = [...deps.el.querySelectorAll<HTMLElement>('.chat-tabs-track [data-session]')].map(
      (tab) => tab.dataset.session ?? '',
    )
    const ids = [...pinnedIds, ...restIds]
    const ordered = ids
      .map((id) => sessions.find((session) => session.id === id))
      .filter((session): session is ChatSession => Boolean(session))
    if (ordered.length !== sessions.length) return
    deps.reorder(ordered)
    render()
    revealTab(sessionId)
    focusTab(sessionId)
    updateScrollEdges()
  }

  return { render, wire, focusTab, revealTab, updateScrollEdges }
}

const PIN_SVG = `<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
  <path fill="currentColor" d="M6.6 1.4h2.8l-.3 4.4 2.9 2.2v1.2H4v-1.2l2.9-2.2-.3-4.4zM8 9.2v3.4l-1.7 2.2h3.4L8 9.2z"/>
</svg>`
