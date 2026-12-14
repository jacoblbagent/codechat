import type { ChatSession, TabStripDeps } from './types'

export function createTabStrip(deps: TabStripDeps) {
  let drag: {
    id: string
    tab: HTMLElement
    x0: number
    y0: number
    moved: boolean
    pointerId: number
  } | null = null
  let suppressTabClick = false


  function render(): void {
    cancelDrag()
    deps.popover()?.close()
    const el = deps.el
    el.replaceChildren()
    for (const session of deps.list()) {
      const active = session.id === deps.activeId()

      const sessionTab = document.createElement('div')
      sessionTab.className = 'chat-tab'
      if (active) sessionTab.classList.add('is-active')
      if (session.streaming) sessionTab.classList.add('is-busy')
      sessionTab.dataset.session = session.id
      sessionTab.title = session.title
      sessionTab.setAttribute('role', 'tab')
      sessionTab.setAttribute('aria-selected', String(active))
      sessionTab.tabIndex = active ? 0 : -1

      const name = document.createElement('span')
      name.className = 'chat-tab-name'
      name.textContent = session.title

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

      sessionTab.append(name, info, close)
      el.appendChild(sessionTab)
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
      const delta = e.deltaX !== 0 ? e.deltaX : e.deltaY
      if (delta === 0) return
      e.preventDefault()
      el.scrollLeft -= delta
    }, { passive: false })
  }

  function focusTab(sessionId: string): void {
    deps.el.querySelector<HTMLElement>(`[data-session="${sessionId}"]`)?.focus()
  }

  function revealTab(sessionId: string): void {
    const el = deps.el
    const sessionTab = el.querySelector<HTMLElement>(`[data-session="${sessionId}"]`)
    if (!sessionTab) return
    const strip = el.getBoundingClientRect()
    const rect = sessionTab.getBoundingClientRect()
    if (rect.left < strip.left) el.scrollLeft -= strip.left - rect.left
    else if (rect.right > strip.right) el.scrollLeft += rect.right - strip.right
  }

  function onPointerDown(e: PointerEvent): void {
    suppressTabClick = false
    if (e.button !== 0 || e.pointerType === 'touch') return
    const target = e.target as HTMLElement
    if (target.closest('[data-close], [data-info]')) return
    const sessionTab = target.closest<HTMLElement>('[data-session]')
    if (!sessionTab?.dataset.session) return
    drag = {
      id: sessionTab.dataset.session,
      tab: sessionTab,
      x0: e.clientX,
      y0: e.clientY,
      moved: false,
      pointerId: e.pointerId,
    }
  }

  function onPointerMove(e: PointerEvent): void {
    const current = drag
    if (!current || e.pointerId !== current.pointerId) return
    const el = deps.el

    if (!current.moved) {
      if (Math.abs(e.clientX - current.x0) < 5 && Math.abs(e.clientY - current.y0) < 5) return
      current.moved = true
      current.tab.classList.add('is-dragging')
      document.body.classList.add('is-tab-dragging')
      try {
        el.setPointerCapture(e.pointerId)
      } catch {
      }
    }

    let before: HTMLElement | null = null
    for (const other of el.querySelectorAll<HTMLElement>('[data-session]')) {
      if (other === current.tab) continue
      const rect = other.getBoundingClientRect()
      if (e.clientX < rect.left + rect.width / 2) {
        before = other
        break
      }
    }
    if (before) {
      if (current.tab.nextElementSibling !== before) el.insertBefore(current.tab, before)
    } else if (el.lastElementChild !== current.tab) {
      el.appendChild(current.tab)
    }

    const strip = el.getBoundingClientRect()
    if (e.clientX < strip.left + 24) el.scrollLeft -= 9
    else if (e.clientX > strip.right - 24) el.scrollLeft += 9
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
      deps.el.releasePointerCapture(current.pointerId)
    } catch {
    }
    current.tab.classList.remove('is-dragging')
    document.body.classList.remove('is-tab-dragging')
  }

  function commitTabOrder(sessionId: string): void {
    const sessions = deps.list()
    const sessionIds = [...deps.el.querySelectorAll<HTMLElement>('[data-session]')].map(
      (sessionTab) => sessionTab.dataset.session ?? '',
    )
    const ordered = sessionIds
      .map((sessionIdValue) => sessions.find((session) => session.id === sessionIdValue))
      .filter((session): session is ChatSession => Boolean(session))
    if (ordered.length !== sessions.length) return
    deps.reorder(ordered)
    render()
    revealTab(sessionId)
    focusTab(sessionId)
  }

  return { render, wire, focusTab, revealTab }
}
