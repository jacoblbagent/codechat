/* ── Attach button ────────────────────────────────────────────
   Floating "Attach" button that appears when the user selects text in a
   chat transcript. It is a small context-menu-style popup: it tracks the
   selection, positions itself near it, and hides on scroll/escape/resize. */

export interface AttachButtonDeps {
  /** The chat scroll container the selection must live inside. */
  scroll: HTMLElement
  /** Called when the user clicks the button; return true to hide it. */
  onAttach: () => boolean
}

export function createAttachButton(deps: AttachButtonDeps) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'chat-attach-btn'
  button.hidden = true
  button.innerHTML =
    '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6 4 12l5 6M15 6l5 6-5 6"/></svg><span>Attach</span>'
  button.addEventListener('mousedown', (e) => e.preventDefault())
  button.addEventListener('click', () => {
    if (deps.onAttach()) {
      hide()
    }
  })
  document.body.appendChild(button)

  function hide(): void {
    button.hidden = true
  }

  document.addEventListener('selectionchange', () => {
    const selection = window.getSelection()
    const anchorNode = selection?.anchorNode
    const anchorElement = anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement
    const inTranscript = !!anchorElement?.closest?.('.msg-body') && deps.scroll.contains(anchorElement)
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
  deps.scroll.addEventListener('scroll', hide, true)
  deps.scroll.addEventListener('wheel', hide, { passive: true })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      hide()
    }
  })
  window.addEventListener('resize', hide)

  return { hide }
}

export type AttachButton = ReturnType<typeof createAttachButton>
