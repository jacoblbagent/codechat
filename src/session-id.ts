/**
 * A popover hung off a session tab reporting the session's identifier — the
 * one thing you hand to a bug report, a script or a search. One fixed,
 * body-appended card per chat panel, re-anchored per open instead of living
 * inside the tab: tabs are rebuilt on every re-render (activate, close, title
 * change, streaming flaps), so a card inside the tab would die with it.
 * Outside-click and Escape dismiss it, and any tab re-render closes it with
 * the anchor it was placed against.
 */
import { copyText } from './clipboard'

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

export function createSessionIdPopover() {
  const pop = document.createElement('div')
  let anchor: HTMLElement | null = null
  let open = false

  pop.className = 'sid-pop is-hidden'
  pop.setAttribute('role', 'dialog')
  pop.setAttribute('aria-label', 'Session ID')
  document.body.appendChild(pop)
  pop.addEventListener('click', (e) => e.stopPropagation())
  document.addEventListener('click', (e) => {
    if (!open) return
    const t = e.target as Node
    if (pop.contains(t) || (anchor && anchor.contains(t))) return
    close()
  })
  document.addEventListener('keydown', (e) => {
    if (open && e.key === 'Escape') {
      e.stopPropagation()
      close()
    }
  })
  window.addEventListener('resize', () => open && position())
  document.getElementById('chat-tabs')?.addEventListener('scroll', () => open && position(), { passive: true })

  /** Place under the anchor, flipped above near the bottom, clamped to the viewport. */
  function position(): void {
    if (!anchor) return
    const r = anchor.getBoundingClientRect()
    const width = 250
    pop.style.width = `${width}px`
    const h = pop.offsetHeight
    const left = Math.min(Math.max(8, r.left), window.innerWidth - width - 8)
    const spaceBelow = window.innerHeight - r.bottom - 12
    const spaceAbove = r.top - 12
    pop.style.left = `${left}px`
    if (spaceBelow >= h + 8 || spaceBelow > spaceAbove) {
      pop.style.top = `${r.bottom + 6}px`
      pop.style.bottom = 'auto'
    } else {
      pop.style.top = 'auto'
      pop.style.bottom = `${window.innerHeight - r.top + 6}px`
    }
  }

  function show(id: string, a: HTMLElement): void {
    close()
    anchor = a
    anchor.setAttribute('aria-expanded', 'true')
    open = true
    pop.innerHTML = `
      <div class="sid-head">
        <span class="sid-label">Session ID</span>
        <button type="button" class="sid-copy" aria-label="Copy session ID" title="Copy session ID">Copy</button>
      </div>
      <div class="sid-id">${escapeHtml(id)}</div>`
    const copy = pop.querySelector<HTMLButtonElement>('.sid-copy')!
    copy.addEventListener('click', (e) => {
      e.stopPropagation()
      void copyText(id).then(() => {
        copy.textContent = 'Copied'
        window.setTimeout(() => { if (copy.isConnected) copy.textContent = 'Copy' }, 1200)
      })
    })
    pop.classList.remove('is-hidden')
    position()
  }

  function close(): void {
    if (anchor) anchor.setAttribute('aria-expanded', 'false')
    open = false
    anchor = null
    pop.classList.add('is-hidden')
    pop.innerHTML = ''
  }

  return {
    get isOpen() {
      return open
    },
    /** Click on a tab's ⓘ: toggles the card for this session's id. */
    toggle(id: string, a: HTMLElement): void {
      if (open && anchor === a) { close(); return }
      show(id, a)
    },
    show,
    close,
  }
}
