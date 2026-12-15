import type { ToastAction, ToastKind } from './types'
import { DEFAULT_TOAST_DURATION_MS, TOAST_FADE_MS } from './constants'

let toastsEl: HTMLElement | null = null

export function initToasts(el: HTMLElement): void {
  toastsEl = el
}

function dismissToast(el: HTMLElement): void {
  if (el.dataset.closing) return
  el.dataset.closing = '1'
  el.style.opacity = '0'
  el.style.transition = 'opacity .2s'
  setTimeout(() => el.remove(), TOAST_FADE_MS)
}

export function toast(
  message: string,
  kind: ToastKind = 'info',
  durationMs = DEFAULT_TOAST_DURATION_MS,
  action?: ToastAction,
): void {
  if (!toastsEl) return
  const el = document.createElement('div')
  el.className = `toast${kind === 'err' ? ' is-err' : kind === 'ok' ? ' is-ok' : ''}`

  const text = document.createElement('span')
  text.className = 'toast-msg'
  text.textContent = message

  const close = document.createElement('button')
  close.className = 'toast-x'
  close.type = 'button'
  close.title = 'Dismiss'
  close.setAttribute('aria-label', 'Dismiss notification')
  close.textContent = '×'
  close.addEventListener('click', () => dismissToast(el))

  el.append(text)

  if (action) {
    const button = document.createElement('button')
    button.className = 'toast-action'
    button.type = 'button'
    button.textContent = action.label
    button.addEventListener('click', () => {
      dismissToast(el)
      action.onClick()
    })
    el.append(button)
  }

  el.append(close)
  toastsEl.appendChild(el)
  setTimeout(() => dismissToast(el), durationMs)
}

export function showPrompt(title: string, pathText: string, initial: string, confirmLabel: string): Promise<string | null> {
  return new Promise((resolve) => {
    const returnFocus = document.activeElement as HTMLElement | null
    const overlay = document.createElement('div')
    overlay.className = 'overlay'
    overlay.innerHTML =
      '<div class="palette confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="prompt-title">' +
      '<div class="confirm-head" id="prompt-title"></div>' +
      '<div class="confirm-body">' +
      '<code class="confirm-path"></code>' +
      '<input class="confirm-input" type="text" spellcheck="false" autocomplete="off" />' +
      '</div>' +
      '<div class="confirm-foot">' +
      '<button class="mini-btn" type="button" data-answer="no">Cancel</button>' +
      `<button class="mini-btn" type="button" data-answer="yes">${confirmLabel}</button>` +
      '</div>' +
      '</div>'
    overlay.querySelector('.confirm-head')!.textContent = title
    overlay.querySelector('.confirm-path')!.textContent = pathText
    const input = overlay.querySelector<HTMLInputElement>('.confirm-input')!
    input.value = initial
    input.setAttribute('aria-label', title)

    let settled = false
    const finish = (answer: string | null): void => {
      if (settled) return
      settled = true
      overlay.remove()
      returnFocus?.focus()
      resolve(answer)
    }
    const submit = (): void => {
      const value = input.value.trim()
      if (!value) return
      finish(value)
    }

    overlay.addEventListener('click', (e) => {
      const button = (e.target as HTMLElement).closest<HTMLElement>('[data-answer]')
      if (button) {
        if (button.dataset.answer === 'yes') submit()
        else finish(null)
      } else if (e.target === overlay) finish(null)
    })
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        submit()
      }
    })
    overlay.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      finish(null)
    })

    document.body.appendChild(overlay)
    input.focus()
    const dotIndex = initial.lastIndexOf('.')
    input.setSelectionRange(0, dotIndex > 0 ? dotIndex : initial.length)
  })
}

export function confirmAction(title: string, note: string, confirmLabel: string): Promise<boolean> {
  return showConfirm(title, title, note, confirmLabel)
}

export function confirmDelete(path: string, onDisk: boolean): Promise<boolean> {
  return showConfirm(
    'Delete this file?',
    path,
    onDisk
      ? 'The file is removed from disk. This cannot be undone.'
      : 'The file leaves this session only — nothing is written to disk.',
    'Delete',
  )
}

export function showConfirm(title: string, pathText: string, note: string, confirmLabel: string): Promise<boolean> {
  return new Promise((resolve) => {
    const returnFocus = document.activeElement as HTMLElement | null
    const overlay = document.createElement('div')
    overlay.className = 'overlay'
    overlay.innerHTML =
      '<div class="palette confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title">' +
      '<div class="confirm-head" id="confirm-title"></div>' +
      '<div class="confirm-body">' +
      '<code class="confirm-path"></code>' +
      '<p class="confirm-note"></p>' +
      '</div>' +
      '<div class="confirm-foot">' +
      '<button class="mini-btn" type="button" data-answer="no">Cancel</button>' +
      `<button class="mini-btn is-danger" type="button" data-answer="yes">${confirmLabel}</button>` +
      '</div>' +
      '</div>'
    overlay.querySelector('.confirm-head')!.textContent = title
    overlay.querySelector('.confirm-path')!.textContent = pathText
    overlay.querySelector('.confirm-note')!.textContent = note

    let settled = false
    const finish = (answer: boolean): void => {
      if (settled) return
      settled = true
      overlay.remove()
      returnFocus?.focus()
      resolve(answer)
    }

    overlay.addEventListener('click', (e) => {
      const button = (e.target as HTMLElement).closest<HTMLElement>('[data-answer]')
      if (button) finish(button.dataset.answer === 'yes')
      else if (e.target === overlay) finish(false)
    })
    overlay.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      finish(false)
    })

    document.body.appendChild(overlay)
    overlay.querySelector<HTMLButtonElement>('[data-answer="no"]')?.focus()
  })
}

export * from './constants'
export * from './types'
