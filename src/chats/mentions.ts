import { normRef } from './helpers'

export interface MentionPickerDeps {
  input: HTMLTextAreaElement
  listPaths(): string[]
  fileExists(path: string): boolean
  /** Called after a path is accepted, so the composer can grow. */
  onAccept?(): void
}

interface MentionState {
  /** Index of the '@' in the input value. */
  start: number
  query: string
  index: number
  matches: string[]
  el: HTMLDivElement
}

/** The @-mention picker over the composer. Owns its popup element and state. */
export function createMentionPicker(deps: MentionPickerDeps) {
  let state: MentionState | null = null

  /** The `@token` immediately before the caret, if any. */
  function token(): { start: number; query: string } | null {
    const value = deps.input.value
    const caret = deps.input.selectionStart ?? value.length
    const m = /(^|\s)@([A-Za-z0-9_./-]*)$/.exec(value.slice(0, caret))
    if (!m) return null
    return { start: caret - m[2].length - 1, query: m[2] }
  }

  function candidates(query: string): string[] {
    const q = query.toLowerCase()
    const score = (p: string): number => {
      const base = p.slice(p.lastIndexOf('/') + 1).toLowerCase()
      if (base.startsWith(q)) return 0
      if (base.includes(q)) return 1
      if (p.toLowerCase().includes(q)) return 2
      return -1
    }
    return deps
      .listPaths()
      .filter((p) => !p.split('/').some((seg) => seg === 'node_modules' || seg === '.git'))
      .map((p) => ({ p, s: q ? score(p) : 2 }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => a.s - b.s || a.p.localeCompare(b.p))
      .slice(0, 12)
      .map((x) => x.p)
  }

  function renderPop(): void {
    const m = state
    if (!m) return
    const rect = deps.input.getBoundingClientRect()
    m.el.style.left = `${Math.round(rect.left)}px`
    m.el.style.bottom = `${Math.round(window.innerHeight - rect.top + 6)}px`
    m.el.style.width = `${Math.round(Math.min(rect.width, 520))}px`
    m.el.replaceChildren(
      ...m.matches.map((path, i) => {
        const item = document.createElement('button')
        item.type = 'button'
        item.className = `mention-item${i === m.index ? ' is-active' : ''}`
        item.dataset.path = path
        item.setAttribute('role', 'option')
        item.setAttribute('aria-selected', String(i === m.index))
        const base = path.slice(path.lastIndexOf('/') + 1)
        const dir = path.slice(0, path.length - base.length)
        const name = document.createElement('span')
        name.className = 'mention-name'
        name.textContent = base
        const dirEl = document.createElement('span')
        dirEl.className = 'mention-dir'
        dirEl.textContent = dir
        item.append(name, dirEl)
        return item
      }),
    )
  }

  /** Replace the in-progress `@query` with the chosen path and close. */
  function accept(path: string): void {
    const m = state
    const input = deps.input
    if (!m) return
    const caret = input.selectionStart ?? input.value.length
    input.value = `${input.value.slice(0, m.start)}@${path} ${input.value.slice(caret)}`
    const pos = m.start + path.length + 2
    input.setSelectionRange(pos, pos)
    close()
    deps.onAccept?.()
    input.focus()
  }

  function close(): void {
    state?.el.remove()
    state = null
  }

  /** Recompute the picker from the input value; open, refresh or close it. */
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
      // Keep focus in the textarea; the click still lands via mousedown.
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

  /** Arrow keys / Enter / Tab / Escape while the picker is open. True when handled. */
  function handleKey(e: KeyboardEvent): boolean {
    const m = state
    if (!m) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const delta = e.key === 'ArrowDown' ? 1 : -1
      m.index = (m.index + delta + m.matches.length) % m.matches.length
      renderPop()
      return true
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      accept(m.matches[m.index])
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

/** Workspace paths referenced as @path in a message, existing ones only. */
export function mentionedPaths(raw: string, fileExists: (p: string) => boolean): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const m of raw.matchAll(/(?:^|\s)@([A-Za-z0-9_./-]+)/g)) {
    const p = normRef(m[1])
    if (!p || seen.has(p) || !fileExists(p)) continue
    seen.add(p)
    out.push(p)
    if (out.length >= 5) break
  }
  return out
}
