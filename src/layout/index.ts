import { setMonacoTheme } from '../monaco/monaco'
import { THEME_TITLE } from '../constants'
import type { ViewName } from '../types'
import type { UiState } from '../types'
import type { LayoutDeps } from './types'
import {
  ACTIVITY_BAR_W,
  CHAT_CLOSE_W,
  CHAT_MAX_W,
  CHAT_MIN_W,
  NARROW_QUERY,
  SIDEBAR_CLOSE_W,
  SIDEBAR_MAX_W,
  SIDEBAR_MIN_W,
} from './constants'

let deps: LayoutDeps | null = null

export function initLayout(d: LayoutDeps): void {
  deps = d
}

const els = () => deps!.elements
const uiState = (): UiState => deps!.uiState
const editor = () => deps!.editor
const chat = () => deps!.getChat()

/* ═══ View switching ═══ */

export function setView(view: ViewName): void {
  for (const panel of document.querySelectorAll<HTMLElement>('[data-view-panel]')) {
    panel.classList.toggle('is-hidden', panel.dataset.viewPanel !== view)
  }
  for (const buttonEl of document.querySelectorAll<HTMLElement>('.act-btn[data-view]')) {
    buttonEl.classList.toggle('is-active', buttonEl.dataset.view === view)
  }
  if (view === 'search') focusSearchField()
}

export function focusSearchField(): void {
  const input = els().searchInput
  input.focus()
  let frames = 0
  const retry = (): void => {
    if (document.activeElement === input) return
    input.focus()
    if (document.activeElement !== input && ++frames < 24) requestAnimationFrame(retry)
  }
  requestAnimationFrame(retry)
}

/* ═══ Narrow-screen handling & drawers ═══ */

const narrowMql = window.matchMedia(NARROW_QUERY)

export const isNarrow = (): boolean => narrowMql.matches

export function relayout(): void {
  requestAnimationFrame(() => editor().layout())
}

export function syncScrim(): void {
  const body = els().body
  const open =
    body.classList.contains('sidebar-open') || body.classList.contains('chat-open')
  els().scrim.hidden = !open
}

export function syncChatButton(): void {
  const chatOpen = isNarrow() ? els().body.classList.contains('chat-open') : !uiState().chatCollapsed
  els().btnToggleRight.classList.toggle('is-on', chatOpen)
}

export function setSidebarOpen(open: boolean): void {
  if (!isNarrow()) return
  els().body.classList.toggle('sidebar-open', open)
  if (open) els().body.classList.remove('chat-open')
  syncScrim()
  syncChatButton()
  relayout()
}

export function setChatOpen(open: boolean): void {
  if (!isNarrow()) return
  els().body.classList.toggle('chat-open', open)
  if (open) els().body.classList.remove('sidebar-open')
  syncScrim()
  syncChatButton()
  relayout()
}

export function closeDrawers(): void {
  if (!els().body.classList.contains('sidebar-open') && !els().body.classList.contains('chat-open')) {
    return
  }
  els().body.classList.remove('sidebar-open', 'chat-open')
  syncScrim()
  syncChatButton()
  relayout()
}

export function setChatCollapsed(collapsed: boolean): void {
  uiState().chatCollapsed = collapsed
  els().body.classList.toggle('chat-collapsed', collapsed)
  document.documentElement.toggleAttribute('data-chat-collapsed', collapsed)
  deps!.saveUi()
  syncChatButton()
  relayout()
}

export function setSidebarCollapsed(collapsed: boolean): void {
  uiState().sidebarCollapsed = collapsed
  els().body.classList.toggle('sidebar-collapsed', collapsed && !isNarrow())
  document.documentElement.toggleAttribute(
    'data-sidebar-collapsed',
    els().body.classList.contains('sidebar-collapsed'),
  )
  deps!.saveUi()
  relayout()
}

export const isSidebarCollapsed = (): boolean =>
  !isNarrow() && els().body.classList.contains('sidebar-collapsed')

export function toggleChatPanel(): void {
  if (isNarrow()) {
    const open = !els().body.classList.contains('chat-open')
    setChatOpen(open)
    if (open) chat()?.focus()
    return
  }
  setChatCollapsed(!uiState().chatCollapsed)
}

/* ═══ Theme ═══ */

export function syncThemeButton(): void {
  els().btnTheme.title = THEME_TITLE[uiState().theme]
  els().btnTheme.setAttribute('aria-label', THEME_TITLE[uiState().theme])
}

export function toggleTheme(): void {
  uiState().theme = uiState().theme === 'dark' ? 'light' : 'dark'
  document.documentElement.dataset.theme = uiState().theme
  setMonacoTheme(uiState().theme)
  syncThemeButton()
  deps!.saveUi()
}

/* ═══ Apply persisted UI state ═══ */

export function applyUi(): void {
  document.documentElement.style.setProperty('--chat-w', `${uiState().chatWidth}px`)
  document.documentElement.style.setProperty('--sidebar-w', `${uiState().sidebarWidth}px`)
  document.documentElement.dataset.theme = uiState().theme
  setMonacoTheme(uiState().theme)
  syncThemeButton()
  setChatCollapsed(uiState().chatCollapsed)
  setSidebarCollapsed(uiState().sidebarCollapsed)
  syncScrim()
}

/* ═══ Activity bar ═══
   Clicking a view's button shows that view, switches to it, or — if it is
   already the one showing — closes the side bar, the way VS Code does. The
   active button stays marked while collapsed, so you can see what will come
   back, and pressing it again re-opens the side bar. */

export function installActivityBar(): void {
  for (const buttonEl of document.querySelectorAll<HTMLElement>('.act-btn[data-view]')) {
    buttonEl.addEventListener('click', () => {
      const view = buttonEl.dataset.view as ViewName
      if (isNarrow()) {
        if (els().body.classList.contains('sidebar-open') && buttonEl.classList.contains('is-active')) {
          closeDrawers()
          return
        }
        setView(view)
        setSidebarOpen(true)
        if (view === 'search') focusSearchField()
        return
      }
      if (buttonEl.classList.contains('is-active') && !isSidebarCollapsed()) {
        setSidebarCollapsed(true)
        return
      }
      setView(view)
      setSidebarCollapsed(false)
    })
  }

  els().btnToggleRight.addEventListener('click', toggleChatPanel)
  document.getElementById('btn-chat-close')?.addEventListener('click', () => {
    if (isNarrow()) closeDrawers()
    else setChatCollapsed(true)
  })
  els().sbAi.addEventListener('click', () => {
    if (isNarrow()) {
      const open = !els().body.classList.contains('chat-open')
      setChatOpen(open)
      if (open) chat()?.focus()
      return
    }
    if (uiState().chatCollapsed) setChatCollapsed(false)
    else chat()?.focus()
  })

  els().scrim.addEventListener('click', closeDrawers)

  narrowMql.addEventListener('change', () => {
    closeDrawers()
    setSidebarCollapsed(uiState().sidebarCollapsed)
    relayout()
  })
}

/* ═══ Resizers ═══
   Monaco rebuilds the minimap canvas on every layout, so a drag that re-lays
   the editor many times a second paints the map blank on each step — it
   flashes instead of sliding. Hold a frozen copy of the last map over the
   canvas while the divider is held; it comes off on release and the live
   map takes over. */

function freezeMinimap(): () => void {
  const canvas = els().editorHost.querySelector<HTMLCanvasElement>('.minimap canvas')
  if (!canvas || !canvas.width || !canvas.height || !canvas.parentElement) return () => { }
  const freeze = document.createElement('div')
  freeze.className = 'minimap-freeze'
  freeze.style.backgroundImage = `url(${canvas.toDataURL()})`
  canvas.parentElement.appendChild(freeze)
  return () => freeze.remove()
}

function installResizer(
  el: HTMLElement,
  onResize: (e: PointerEvent) => void,
  onDone: () => void,
  onStart?: () => void,
): void {
  let dragging = false
  let thaw = (): void => { }
  el.addEventListener('pointerdown', (e) => {
    dragging = true
    el.classList.add('is-dragging')
    el.setPointerCapture(e.pointerId)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    thaw = freezeMinimap()
    onStart?.()
  })
  el.addEventListener('pointermove', (e) => {
    if (!dragging) return
    onResize(e)
  })
  const endDrag = (e: PointerEvent) => {
    if (!dragging) return
    dragging = false
    el.classList.remove('is-dragging')
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    try {
      el.releasePointerCapture(e.pointerId)
    } catch {
    }
    onDone()
    thaw()
    thaw = (): void => { }
  }
  el.addEventListener('pointerup', endDrag)
  el.addEventListener('pointercancel', endDrag)
}

let sidebarW0 = 0
let chatW0 = 0

export function installResizers(): void {
  sidebarW0 = uiState().sidebarWidth
  chatW0 = uiState().chatWidth

  installResizer(
    els().chatResizer,
    (e) => {
      const rect = els().body.getBoundingClientRect()
      const dragWidth = rect.right - e.clientX
      if (dragWidth < CHAT_CLOSE_W) {
        if (!uiState().chatCollapsed) setChatCollapsed(true)
        return
      }
      if (uiState().chatCollapsed) setChatCollapsed(false)
      const width = Math.min(Math.max(dragWidth, CHAT_MIN_W), Math.min(CHAT_MAX_W, rect.width - 320))
      document.documentElement.style.setProperty('--chat-w', `${width}px`)
      uiState().chatWidth = width
      editor().layout()
    },
    () => {
      if (uiState().chatCollapsed && chatW0 >= CHAT_MIN_W) {
        uiState().chatWidth = chatW0
        document.documentElement.style.setProperty('--chat-w', `${chatW0}px`)
      }
      deps!.saveUi()
    },
    () => {
      chatW0 = uiState().chatWidth
    },
  )

  installResizer(
    els().sidebarResizer,
    (e) => {
      const rect = els().body.getBoundingClientRect()
      const dragWidth = e.clientX - rect.left - ACTIVITY_BAR_W
      if (dragWidth < SIDEBAR_CLOSE_W) {
        if (!isSidebarCollapsed()) setSidebarCollapsed(true)
        return
      }
      if (isSidebarCollapsed()) setSidebarCollapsed(false)
      const width = Math.min(Math.max(dragWidth, SIDEBAR_MIN_W), Math.min(SIDEBAR_MAX_W, rect.width - 320))
      document.documentElement.style.setProperty('--sidebar-w', `${width}px`)
      uiState().sidebarWidth = width
      editor().layout()
    },
    () => {
      if (uiState().sidebarCollapsed && sidebarW0 >= SIDEBAR_MIN_W) {
        uiState().sidebarWidth = sidebarW0
        document.documentElement.style.setProperty('--sidebar-w', `${sidebarW0}px`)
      }
      deps!.saveUi()
    },
    () => {
      sidebarW0 = uiState().sidebarWidth
    },
  )
}

