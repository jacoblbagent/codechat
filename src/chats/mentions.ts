import { normRef } from './helpers'
import type { MentionPickerDeps, MentionState } from './types'

export function createMentionPicker(deps: MentionPickerDeps) {
  let state: MentionState | null = null

  function token(): { start: number; query: string } | null {
    const value = deps.input.value
    const caret = deps.input.selectionStart ?? value.length
    const match = /(^|\s)@([A-Za-z0-9_./-]*)$/.exec(value.slice(0, caret))
    if (!match) return null
    return { start: caret - match[2].length - 1, query: match[2] }
  }

  function candidates(query: string): string[] {
    const lowerQuery = query.toLowerCase()
    const score = (path: string): number => {
      const base = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
      if (base.startsWith(lowerQuery)) return 0
      if (base.includes(lowerQuery)) return 1
      if (path.toLowerCase().includes(lowerQuery)) return 2
      return -1
    }
    return deps
      .listPaths()
      .filter((path) => !path.split('/').some((seg) => seg === 'node_modules' || seg === '.git'))
      .map((path) => ({ p: path, s: lowerQuery ? score(path) : 2 }))
      .filter((entry) => entry.s >= 0)
      .sort((left, right) => left.s - right.s || left.p.localeCompare(right.p))
      .slice(0, 12)
      .map((entry) => entry.p)
  }

  function renderPop(): void {
    const pickerState = state
    if (!pickerState) return
    const rect = deps.input.getBoundingClientRect()
    pickerState.el.style.left = `${Math.round(rect.left)}px`
    pickerState.el.style.bottom = `${Math.round(window.innerHeight - rect.top + 6)}px`
    pickerState.el.style.width = `${Math.round(Math.min(rect.width, 520))}px`
    pickerState.el.replaceChildren(
      ...pickerState.matches.map((path, itemIndex) => {
        const item = document.createElement('button')
        item.type = 'button'
        item.className = `mention-item${itemIndex === pickerState.index ? ' is-active' : ''}`
        item.dataset.path = path
        item.setAttribute('role', 'option')
        item.setAttribute('aria-selected', String(itemIndex === pickerState.index))
        const base = path.slice(path.lastIndexOf('/') + 1)
        const directory = path.slice(0, path.length - base.length)
        const name = document.createElement('span')
        name.className = 'mention-name'
        name.textContent = base
        const dirEl = document.createElement('span')
        dirEl.className = 'mention-dir'
        dirEl.textContent = directory
        item.append(name, dirEl)
        return item
      }),
    )
  }

  function accept(path: string): void {
    const pickerState = state
    const input = deps.input
    if (!pickerState) return
    const caret = input.selectionStart ?? input.value.length
    input.value = `${input.value.slice(0, pickerState.start)}@${path} ${input.value.slice(caret)}`
    const caretPos = pickerState.start + path.length + 2
    input.setSelectionRange(caretPos, caretPos)
    close()
    deps.onAccept?.()
    input.focus()
  }

  function close(): void {
    state?.el.remove()
    state = null
  }

  function update(): void {
    const current = token()
    if (!current) {
      close()
      return
    }
    const hits = candidates(current.query)
    if (!hits.length) {
      close()
      return
    }
    if (!state) {
      const el = document.createElement('div')
      el.className = 'mention-pop'
      el.setAttribute('role', 'listbox')
      el.setAttribute('aria-label', 'Reference a file')
      el.addEventListener('mousedown', (e) => e.preventDefault())
      el.addEventListener('click', (e) => {
        const item = (e.target as HTMLElement).closest<HTMLElement>('[data-path]')
        if (item?.dataset.path) accept(item.dataset.path)
      })
      document.body.appendChild(el)
      state = { start: current.start, query: current.query, index: 0, matches: hits, el }
    } else {
      state.start = current.start
      state.query = current.query
      state.matches = hits
      state.index = Math.min(state.index, hits.length - 1)
    }
    renderPop()
  }

  function handleKey(e: KeyboardEvent): boolean {
    const pickerState = state
    if (!pickerState) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const delta = e.key === 'ArrowDown' ? 1 : -1
      pickerState.index = (pickerState.index + delta + pickerState.matches.length) % pickerState.matches.length
      renderPop()
      return true
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      accept(pickerState.matches[pickerState.index])
      return true
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
      return true
    }
    return false
  }

  return { update, handleKey, close }
}

export function mentionedPaths(rawText: string, fileExists: (path: string) => boolean): string[] {
  const paths: string[] = []
  const seen = new Set<string>()
  for (const match of rawText.matchAll(/(?:^|\s)@([A-Za-z0-9_./-]+)/g)) {
    const path = normRef(match[1])
    if (!path || seen.has(path) || !fileExists(path)) continue
    seen.add(path)
    paths.push(path)
    if (paths.length >= 5) break
  }
  return paths
}
