/**
 * A searchable model picker, used in two places: the chat panel's composer row
 * and the `codechat.model` row in Settings. One component, so the two can never
 * disagree about what is selectable.
 *
 * It is a popover rather than a `<select>` because the catalogue is a
 * scrollable list with a search box bolted on, which is what this is.
 */

import {
  cachedModels,
  FALLBACK_MODELS,
  formatContext,
  formatSize,
  loadModels,
  recentModels,
  rememberModel,
  searchModels,
  shortModelName,
  type OllamaModel,
} from './models'

export interface ModelPickerDeps {
  /** The id in force right now. */
  get: () => string
  /** Commit a new id. */
  set: (id: string) => void
  /** Fired after `set`, so sibling surfaces can re-sync. */
  onChange?: () => void
  /** Fired after `set` so the caller can toast / refresh its own label. */
  toasts?: (message: string) => void
}

/** Rendering 465 rows to show the 8 that fit is wasted work. */
const RENDER_CAP = 150

export function createModelPicker(anchor: HTMLElement, deps: ModelPickerDeps) {
  const pop = document.createElement('div')
  const search: HTMLInputElement = document.createElement('input')
  const list = document.createElement('div')
  const foot = document.createElement('div')

  let models: OllamaModel[] | null = cachedModels()
  let loading = false
  let error = ''
  let open = false
  let query = ''

    pop.className = 'mp-pop is-hidden'
    pop.setAttribute('role', 'dialog')
    pop.setAttribute('aria-label', 'Select a model')

    const head = document.createElement('div')
    head.className = 'mp-head'

    search.type = 'text'
    search.className = 'mp-search'
    search.placeholder = 'Search models…'
    search.setAttribute('aria-label', 'Search models')
    search.autocomplete = 'off'
    search.addEventListener('input', () => {
      query = search.value
      renderList()
    })
    search.addEventListener('keydown', (e) => onKey(e))

    head.append(search)

    list.className = 'mp-list'
    list.setAttribute('role', 'listbox')

    foot.className = 'mp-foot'

    pop.append(head, list, foot)
    document.body.appendChild(pop)

    anchor.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      toggle()
    })
    // The trigger is a toggle, so it reports its own state.
    anchor.setAttribute('aria-haspopup', 'dialog')
    anchor.setAttribute('aria-expanded', 'false')

    // A click anywhere else closes. Registered on the document so it also
    // catches clicks on surfaces behind the popover.
    document.addEventListener('click', (e) => {
      if (!open) return
      const t = e.target as Node
      if (pop.contains(t) || anchor.contains(t)) return
      close()
    })
    document.addEventListener('keydown', (e) => {
      if (open && e.key === 'Escape') {
        e.stopPropagation()
        close()
        anchor.focus()
      }
    })
    window.addEventListener('resize', () => open && position())
    document.getElementById('chat-scroll')?.addEventListener('scroll', () => open && position())

  /** Re-read the committed value, e.g. after the settings page changed it. */
  function sync(): void {
    if (open) renderList()
  }

  function toggle(): void {
    if (open) close()
    else show()
  }

  function show(): void {
    open = true
    // Always open on the full list: a filter left over from last time would
    // silently hide the pinned current model.
    query = ''
    search.value = ''
    pop.classList.remove('is-hidden')
    anchor.setAttribute('aria-expanded', 'true')
    position()
    search.focus()
    renderList()
    if (!models) void fetch()
  }

  function close(): void {
    open = false
    pop.classList.add('is-hidden')
    anchor.setAttribute('aria-expanded', 'false')
  }

  async function fetch(): Promise<void> {
    if (loading || models) return
    loading = true
    error = ''
    renderList()
    try {
      models = await loadModels()
    } catch (err) {
      error = (err as Error).message || 'Could not reach Ollama'
      models = null
    }
    loading = false
    if (open) renderList()
  }

  function retry(): void {
    models = null
    error = ''
    void fetch()
  }

  function position(): void {
    const r = anchor.getBoundingClientRect()
    const width = Math.min(420, Math.max(280, window.innerWidth - 24))
    pop.style.width = `${width}px`

    // Prefer below the trigger; flip above when there is no room.
    const spaceBelow = window.innerHeight - r.bottom - 12
    const spaceAbove = r.top - 12
    const height = Math.min(360, Math.max(spaceBelow, 200))
    if (spaceBelow < 220 && spaceAbove > spaceBelow) {
      pop.style.top = 'auto'
      pop.style.bottom = `${window.innerHeight - r.top + 6}px`
      pop.style.maxHeight = `${Math.min(360, spaceAbove)}px`
    } else {
      pop.style.bottom = 'auto'
      pop.style.top = `${r.bottom + 6}px`
      pop.style.maxHeight = `${height}px`
    }

    const left = Math.min(Math.max(8, r.left), window.innerWidth - width - 8)
    pop.style.left = `${left}px`
  }

  function onKey(e: KeyboardEvent): void {
    const rows = [...list.querySelectorAll<HTMLElement>('.mp-row')]
    if (!rows.length) return
    const active = list.querySelector<HTMLElement>('.mp-row.is-active')
    let i = active ? rows.indexOf(active) : -1

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      i = Math.min(rows.length - 1, i + 1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      i = Math.max(0, i - 1)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const pick = active ?? rows[0]
      const id = pick?.dataset.modelId
      if (id) commit(id, pick!.dataset.custom === '1')
      return
    } else if (e.key === 'Home') {
      i = 0
    } else if (e.key === 'End') {
      i = rows.length - 1
    } else {
      return
    }

    rows.forEach((r) => r.classList.remove('is-active'))
    const next = rows[i]
    if (!next) return
    next.classList.add('is-active')
    next.setAttribute('aria-selected', 'true')
    next.scrollIntoView({ block: 'nearest' })
  }

  function commit(id: string, custom = false): void {
    if (!custom && id === deps.get()) {
      close()
      return
    }
    deps.set(id)
    rememberModel(id)
    close()
    deps.toasts?.(custom ? `Model set to ${id}` : `Model: ${shortModelName(id)}`)
    deps.onChange?.()
  }

  /* ── render ───────────────────────────────────────────────── */

  function renderList(): void {
    list.replaceChildren()

    if (loading) {
      foot.textContent = 'Loading local models…'
      return
    }

    const all = models
    if (!all) {
      const note = document.createElement('div')
      note.className = 'mp-note'
      note.textContent = error || 'No models loaded yet.'
      list.appendChild(note)
      appendFallbackAndCustom()
      renderFoot(FALLBACK_MODELS.length)
      return
    }

    const matches = searchModels(all, { query: query })

    if (!matches.length && !customCandidate()) {
      const note = document.createElement('div')
      note.className = 'mp-note'
      note.textContent = 'No local models match that search.'
      list.appendChild(note)
      renderFoot(0)
      return
    }

    const current = deps.get()
    // The catalogue is newest-first, so the model in force can be 300 rows
    // down. Pin it — a picker that will not show you what is selected is
    // asking you to trust it.
    const pinned = query ? undefined : all.find((m) => m.id === current)
    const recents = query
      ? []
      : recentModels()
          .map((id) => all.find((m) => m.id === id))
          .filter((m): m is OllamaModel => !!m && m.id !== current)

    // A free-text id the catalogue does not contain is still selectable —
    // a model may have just been pulled and the cache is a few minutes old.
    const custom = customCandidate()
    if (custom) list.appendChild(rowFor({ model: custom, custom: true }))

    let rendered = 0
    const shown = new Set<string>()
    const push = (m: OllamaModel): void => {
      if (rendered >= RENDER_CAP) return
      list.appendChild(rowFor({ model: m, current }))
      shown.add(m.id)
      rendered += 1
    }
    const group = (label: string): void => {
      const h = document.createElement('div')
      h.className = 'mp-group'
      h.textContent = label
      list.appendChild(h)
    }

    if (pinned) {
      group('Current')
      push(pinned)
    }
    if (recents.length) {
      group('Recent')
      for (const m of recents) push(m)
    }
    for (const m of matches) {
      if (shown.has(m.id)) continue
      push(m)
    }

    renderFoot(matches.length, rendered)
  }

  function appendFallbackAndCustom(): void {
    const custom = customCandidate()
    if (custom) list.appendChild(rowFor({ model: custom, custom: true }))
    const current = deps.get()
    for (const m of models ?? FALLBACK_MODELS) {
      list.appendChild(rowFor({ model: m, current }))
    }
  }

  /** The typed text, when it looks like a model id we do not have. */
  function customCandidate(): OllamaModel | null {
    const q = query.trim()
    if (!q || /\s/.test(q)) return null
    const known =
      models?.some((m) => m.id === q) ?? FALLBACK_MODELS.some((m) => m.id === q)
    // Shaped like a real entry so the row renderer needs no special case
    // beyond the `custom` flag; the context is simply unknown.
    return known ? null : { id: q, name: q, context: 0, size: 0, created: 0, parameterSize: '', quantization: '' }
  }

  function renderFoot(total: number, rendered = total): void {
    if (error) {
      foot.replaceChildren()
      const msg = document.createElement('span')
      msg.className = 'mp-foot-msg'
      msg.textContent = `${error} —`
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'mp-retry'
      btn.textContent = 'Retry'
      btn.addEventListener('click', () => retry())
      foot.append(msg, btn)
      return
    }
    const n = models?.length ?? 0
    foot.textContent =
      rendered < total
        ? `Showing ${rendered} of ${total} matches — keep typing to narrow.`
        : `${total} ${total === 1 ? 'model' : 'models'}${n && total !== n ? ` of ${n}` : ''}`
  }

  function rowFor(opts: {
    model: OllamaModel
    current?: string
    custom?: boolean
  }): HTMLElement {
    const { model } = opts
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'mp-row'
    row.dataset.modelId = model.id
    if (opts.custom) row.dataset.custom = '1'
    row.setAttribute('role', 'option')
    row.setAttribute('aria-selected', model.id === opts.current ? 'true' : 'false')
    if (model.id === opts.current) row.classList.add('is-current')

    const left = document.createElement('span')
    left.className = 'mp-left'

    const name = document.createElement('span')
    name.className = 'mp-name'
    name.textContent = opts.custom ? `Use “${model.id}”` : model.name
    left.appendChild(name)

    if (!opts.custom && model.name !== model.id) {
      const id = document.createElement('span')
      id.className = 'mp-id'
      id.textContent = model.id
      left.appendChild(id)
    }

    const right = document.createElement('span')
    right.className = 'mp-right'
    if (!opts.custom) {
      if (model.context) {
        const ctx = document.createElement('span')
        ctx.className = 'mp-ctx'
        ctx.textContent = formatContext(model.context)
        ctx.title = `${model.context.toLocaleString()} token context window`
        right.appendChild(ctx)
      }
      const meta = [model.parameterSize, model.quantization, formatSize(model.size)]
        .filter(Boolean)
        .join(' · ')
      if (meta) {
        const size = document.createElement('span')
        size.className = 'mp-price'
        size.textContent = meta
        right.appendChild(size)
      }
    }

    if (model.id === opts.current) {
      const tick = document.createElement('span')
      tick.className = 'mp-tick'
      tick.textContent = '✓'
      tick.setAttribute('aria-hidden', 'true')
      right.appendChild(tick)
    }

    row.append(left, right)
    row.addEventListener('click', () => commit(model.id, opts.custom === true))
    return row
  }
  return {
    get isOpen() {
      return open
    },
    sync,
    toggle,
    show,
    close,
  }
}
