import { copyText } from './clipboard'

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
}

export function createSessionIdPopover() {
  const popover = document.createElement('div')
  let anchor: HTMLElement | null = null
  let open = false

  popover.className = 'sid-pop is-hidden'
  popover.setAttribute('role', 'dialog')
  popover.setAttribute('aria-label', 'Session ID')
  document.body.appendChild(popover)
  popover.addEventListener('click', (e) => e.stopPropagation())
  document.addEventListener('click', (e) => {
    if (!open) return
    const target = e.target as Node
    if (popover.contains(target) || (anchor && anchor.contains(target))) return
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

  function position(): void {
    if (!anchor) return
    const rect = anchor.getBoundingClientRect()
    const width = 250
    popover.style.width = `${width}px`
    const height = popover.offsetHeight
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8)
    const spaceBelow = window.innerHeight - rect.bottom - 12
    const spaceAbove = rect.top - 12
    popover.style.left = `${left}px`
    if (spaceBelow >= height + 8 || spaceBelow > spaceAbove) {
      popover.style.top = `${rect.bottom + 6}px`
      popover.style.bottom = 'auto'
    } else {
      popover.style.top = 'auto'
      popover.style.bottom = `${window.innerHeight - rect.top + 6}px`
    }
  }

  function show(sessionId: string, anchorElement: HTMLElement): void {
    close()
    anchor = anchorElement
    anchor.setAttribute('aria-expanded', 'true')
    open = true
    popover.innerHTML = `
      <div class="sid-head">
        <span class="sid-label">Session ID</span>
        <button type="button" class="sid-copy" aria-label="Copy session ID" title="Copy session ID">Copy</button>
      </div>
      <div class="sid-id">${escapeHtml(sessionId)}</div>`
    const copy = popover.querySelector<HTMLButtonElement>('.sid-copy')!
    copy.addEventListener('click', (e) => {
      e.stopPropagation()
      void copyText(sessionId).then(() => {
        copy.textContent = 'Copied'
        window.setTimeout(() => { if (copy.isConnected) copy.textContent = 'Copy' }, 1200)
      })
    })
    popover.classList.remove('is-hidden')
    position()
  }

  function close(): void {
    if (anchor) anchor.setAttribute('aria-expanded', 'false')
    open = false
    anchor = null
    popover.classList.add('is-hidden')
    popover.innerHTML = ''
  }

  return {
    get isOpen() {
      return open
    },
    toggle(sessionId: string, anchorElement: HTMLElement): void {
      if (open && anchor === anchorElement) { close(); return }
      show(sessionId, anchorElement)
    },
    show,
    close,
  }
}
