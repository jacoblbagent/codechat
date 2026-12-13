import type { createSessionIdPopover } from '../session-id'
import type { ChatSession } from './types'

export interface TabStripDeps {
  /** The strip element itself; never rebuilt, so listeners live here. */
  el: HTMLElement
  list(): ChatSession[]
  activeId(): string
  popover(): ReturnType<typeof createSessionIdPopover> | null
  activate(id: string): void
  close(id: string): void
  /** Panel stores the new order and persists it. */
  reorder(ordered: ChatSession[]): void
}

/** The chat tab strip: rendering, roving-tabindex keyboard nav, wheel scroll
 *  and drag-to-reorder. Owns the drag state and the strip DOM. */
export function createTabStrip(deps: TabStripDeps) {
  /** The tab currently in hand on the strip, or null when nothing is dragged. */
  let drag: {
    id: string
    tab: HTMLElement
    x0: number
    y0: number
    moved: boolean
    pointerId: number
  } | null = null
  /** Set by the release that ends a real drag, so the click it still produces
   *  does not also activate whichever tab the drop landed on. */
  let suppressTabClick = false

  
  function render(): void {
    // A re-render replaces the strip's children, which would leave a live drag
    // holding a detached tab and committing an order built from it.
    cancelDrag()
    // The ⓘ popover anchors to a tab that is about to be replaced.
    deps.popover()?.close()
    const el = deps.el
    el.replaceChildren()
    for (const session of deps.list()) {
      const active = session.id === deps.activeId()

      const tab = document.createElement('div')
      tab.className = 'chat-tab'
      if (active) tab.classList.add('is-active')
      if (session.streaming) tab.classList.add('is-busy')
      tab.dataset.session = session.id
      tab.title = session.title
      tab.setAttribute('role', 'tab')
      tab.setAttribute('aria-selected', String(active))
      // Roving tabindex, the usual tablist pattern.
      tab.tabIndex = active ? 0 : -1

      const name = document.createElement('span')
      name.className = 'chat-tab-name'
      name.textContent = session.title

      // The ⓘ: one per session, a sibling of the close button, opening a card
      // with the session's identifier — held, not opened, so the tab still
      // identifies its chat. It is a real button that swallows its own events:
      // clicking it must not activate the tab, and keying on it must not walk
      // the tab list.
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
        // Keying the ⓘ must not also activate the tab — the strip's key
        // handler would swallow the button's own Enter/Space click. Escape
        // and arrows bubble: Escape closes the card, arrows walk the strip.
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

      tab.append(name, info, close)
      el.appendChild(tab)
    }
  }

  function wire(): void {
    const el = deps.el
    el.addEventListener('click', (e) => {
      // The release that ends a drag still produces a click; swallow it rather
      // than let it activate the tab the drop landed on.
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
      const tab = target.closest<HTMLElement>('[data-session]')
      if (tab?.dataset.session) deps.activate(tab.dataset.session)
    })

    el.addEventListener('keydown', (e) => {
      const tab = (e.target as HTMLElement).closest<HTMLElement>('[data-session]')
      if (!tab) return
      const sessions = deps.list()
      const index = sessions.findIndex((s) => s.id === tab.dataset.session)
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

    // Reorder: the pointer loop lives on the strip (never rebuilt), so the tabs
    // themselves can be replaced by a render without losing the wiring.
    el.addEventListener('pointerdown', (e) => onPointerDown(e))
    el.addEventListener('pointermove', (e) => onPointerMove(e))
    el.addEventListener('pointerup', (e) => onPointerUp(e))
    el.addEventListener('pointercancel', (e) => onPointerUp(e))

    // Wheel translates to horizontal scroll: the strip is a horizontal
    // scroller with no visible scrollbar, so a wheel would otherwise do nothing.
    el.addEventListener('wheel', (e) => {
      const delta = e.deltaX !== 0 ? e.deltaX : e.deltaY
      if (delta === 0) return
      e.preventDefault()
      el.scrollLeft -= delta
    }, { passive: false })
  }

  function focusTab(id: string): void {
    deps.el.querySelector<HTMLElement>(`[data-session="${id}"]`)?.focus()
  }

  /** Bring a tab into view when the strip is wider than the panel. */
  function revealTab(id: string): void {
    const el = deps.el
    const tab = el.querySelector<HTMLElement>(`[data-session="${id}"]`)
    if (!tab) return
    // Rects, not offsetLeft: the strip is not a positioned ancestor, so
    // offsetLeft would be measured against whatever else is.
    const strip = el.getBoundingClientRect()
    const box = tab.getBoundingClientRect()
    if (box.left < strip.left) el.scrollLeft -= strip.left - box.left
    else if (box.right > strip.right) el.scrollLeft += box.right - strip.right
  }

  /**
   * Tabs are moved by dragging them along the strip, the way browser tabs are.
   * A press arms a drag but nothing happens until the pointer has travelled
   * far enough that the gesture cannot have been a click, so activating a tab
   * and closing one still work. Touch is deliberately left out: the strip
   * scrolls sideways under a finger, and a drag that claimed the gesture at
   * once would fight that pan.
   */
  function onPointerDown(e: PointerEvent): void {
    suppressTabClick = false
    if (e.button !== 0 || e.pointerType === 'touch') return
    const target = e.target as HTMLElement
    if (target.closest('[data-close], [data-info]')) return
    const tab = target.closest<HTMLElement>('[data-session]')
    if (!tab?.dataset.session) return
    drag = {
      id: tab.dataset.session,
      tab,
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
      // Slack, so a press that was meant as a click never reorders anything.
      if (Math.abs(e.clientX - current.x0) < 5 && Math.abs(e.clientY - current.y0) < 5) return
      current.moved = true
      current.tab.classList.add('is-dragging')
      document.body.classList.add('is-tab-dragging')
      // Capture only once the drag is real: a press that turns out to be a
      // click must keep its own event target, or the click lands on the strip.
      try {
        el.setPointerCapture(e.pointerId)
      } catch {
        /* the pointer is already gone */
      }
    }

    // Land before the first other tab whose midpoint is right of the pointer;
    // past every midpoint, the tab goes to the end of the strip.
    let before: HTMLElement | null = null
    for (const other of el.querySelectorAll<HTMLElement>('[data-session]')) {
      if (other === current.tab) continue
      const box = other.getBoundingClientRect()
      if (e.clientX < box.left + box.width / 2) {
        before = other
        break
      }
    }
    if (before) {
      if (current.tab.nextElementSibling !== before) el.insertBefore(current.tab, before)
    } else if (el.lastElementChild !== current.tab) {
      el.appendChild(current.tab)
    }

    // Carry the tab past the ones off screen: nudge the strip at either edge.
    const strip = el.getBoundingClientRect()
    if (e.clientX < strip.left + 24) el.scrollLeft -= 9
    else if (e.clientX > strip.right - 24) el.scrollLeft += 9
  }

  function onPointerUp(e: PointerEvent): void {
    const current = drag
    if (!current || e.pointerId !== current.pointerId) return
    const { moved, id } = current
    cancelDrag()
    if (!moved) return
    suppressTabClick = true
    // Belt and braces: if no click follows (the release landed off the strip),
    // the flag must not swallow an unrelated one later.
    window.setTimeout(() => {
      suppressTabClick = false
    }, 250)
    commitTabOrder(id)
  }

  /** Let go of the tab in hand without touching the order — a re-render needs
   *  the drag state gone before it rebuilds the strip. */
  function cancelDrag(): void {
    const current = drag
    if (!current) return
    drag = null
    try {
      deps.el.releasePointerCapture(current.pointerId)
    } catch {
      /* never captured */
    }
    current.tab.classList.remove('is-dragging')
    document.body.classList.remove('is-tab-dragging')
  }

  /** The strip's DOM order is the order; fold it back into the session list. */
  function commitTabOrder(id: string): void {
    const sessions = deps.list()
    const ids = [...deps.el.querySelectorAll<HTMLElement>('[data-session]')].map(
      (tab) => tab.dataset.session ?? '',
    )
    const ordered = ids
      .map((sid) => sessions.find((s) => s.id === sid))
      .filter((s): s is ChatSession => Boolean(s))
    // A session opened or closed mid-drag makes the strip a stale view of the
    // list; leave the order alone rather than drop one on the way back.
    if (ordered.length !== sessions.length) return
    deps.reorder(ordered)
    render()
    revealTab(id)
    // Keep the tab that was just moved focused, so a second drag or an arrow
    // key carries on from where the user left it.
    focusTab(id)
  }

  return { render, wire, focusTab, revealTab }
}
