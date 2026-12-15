
import {
  cachedModels,
  FALLBACK_MODELS,
  fetchLoadedModels,
  formatContext,
  formatSize,
  loadModels,
  recentModels,
  rememberModel,
  searchModels,
  shortModelName,
  unloadModel,
} from './models'
import type { RunningModelInfo } from './models'
import { RENDER_CAP } from './constants'
import type { ModelPickerDeps, OllamaModel } from './types'

export function createModelPicker(anchor: HTMLElement, deps: ModelPickerDeps) {
  const popover = document.createElement('div')
  const search: HTMLInputElement = document.createElement('input')
  const list = document.createElement('div')
  const foot = document.createElement('div')

  let models: OllamaModel[] | null = cachedModels()
  let loading = false
  let error = ''
  let open = false
  let query = ''
  let loaded: RunningModelInfo[] | null = null
  let unloading = false
  let unloadError = ''
  let footArgs: { total: number; rendered: number } = { total: 0, rendered: 0 }

    popover.className = 'mp-pop is-hidden'
    popover.setAttribute('role', 'dialog')
    popover.setAttribute('aria-label', 'Select a model')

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

    popover.append(head, list, foot)
    document.body.appendChild(popover)

    anchor.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      toggle()
    })
    anchor.setAttribute('aria-haspopup', 'dialog')
    anchor.setAttribute('aria-expanded', 'false')

    document.addEventListener('click', (e) => {
      if (!open) return
      const t = e.target as Node
      if (popover.contains(t) || anchor.contains(t)) return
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

  function sync(): void {
    if (open) renderList()
  }

  function toggle(): void {
    if (open) close()
    else show()
  }

  function show(): void {
    open = true
    query = ''
    search.value = ''
    popover.classList.remove('is-hidden')
    anchor.setAttribute('aria-expanded', 'true')
    position()
    search.focus()
    renderList()
    if (!models) void fetch()
    void refreshLoaded()
  }

  async function refreshLoaded(): Promise<void> {
    loaded = await fetchLoadedModels()
    if (open) renderList()
  }

  function currentLoaded(): RunningModelInfo | null {
    if (!loaded) return null
    const current = deps.get()
    return loaded.find((entry) => entry.name === current) ?? null
  }

  async function unloadCurrent(): Promise<void> {
    const modelId = deps.get()
    if (!modelId || unloading) return
    unloading = true
    unloadError = ''
    renderFoot(footArgs.total, footArgs.rendered)
    try {
      await unloadModel(modelId)
      if (loaded) loaded = loaded.filter((entry) => entry.name !== modelId)
      deps.toasts?.(`${shortModelName(modelId)} unloaded — it will reload on the next request`)
      void refreshLoaded()
    } catch (err) {
      unloadError = `Could not unload: ${(err as Error).message}`
    } finally {
      unloading = false
      if (open) renderFoot(footArgs.total, footArgs.rendered)
    }
  }

  function close(): void {
    open = false
    popover.classList.add('is-hidden')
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
    const rect = anchor.getBoundingClientRect()
    const width = Math.min(420, Math.max(280, window.innerWidth - 24))
    popover.style.width = `${width}px`

    const spaceBelow = window.innerHeight - rect.bottom - 12
    const spaceAbove = rect.top - 12
    const height = Math.min(360, Math.max(spaceBelow, 200))
    if (spaceBelow < 220 && spaceAbove > spaceBelow) {
      popover.style.top = 'auto'
      popover.style.bottom = `${window.innerHeight - rect.top + 6}px`
      popover.style.maxHeight = `${Math.min(360, spaceAbove)}px`
    } else {
      popover.style.bottom = 'auto'
      popover.style.top = `${rect.bottom + 6}px`
      popover.style.maxHeight = `${height}px`
    }

    const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8)
    popover.style.left = `${left}px`
  }

  function onKey(e: KeyboardEvent): void {
    const rows = [...list.querySelectorAll<HTMLElement>('.mp-row')]
    if (!rows.length) return
    const active = list.querySelector<HTMLElement>('.mp-row.is-active')
    let activeIndex = active ? rows.indexOf(active) : -1

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      activeIndex = Math.min(rows.length - 1, activeIndex + 1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      activeIndex = Math.max(0, activeIndex - 1)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const pick = active ?? rows[0]
      const modelId = pick?.dataset.modelId
      if (modelId) commit(modelId, pick!.dataset.custom === '1')
      return
    } else if (e.key === 'Home') {
      activeIndex = 0
    } else if (e.key === 'End') {
      activeIndex = rows.length - 1
    } else {
      return
    }

    rows.forEach((rowEl) => rowEl.classList.remove('is-active'))
    const next = rows[activeIndex]
    if (!next) return
    next.classList.add('is-active')
    next.setAttribute('aria-selected', 'true')
    next.scrollIntoView({ block: 'nearest' })
  }

  function commit(modelId: string, custom = false): void {
    if (!custom && modelId === deps.get()) {
      close()
      return
    }
    deps.set(modelId)
    rememberModel(modelId)
    close()
    deps.toasts?.(custom ? `Model set to ${modelId}` : `Model: ${shortModelName(modelId)}`)
    deps.onChange?.()
  }

  /* ── render ───────────────────────────────────────────────── */

  function renderList(): void {
    list.replaceChildren()

    if (loading) {
      foot.textContent = 'Loading local models…'
      return
    }
    // unloadError persists across renders until the next unload attempt

    const allModels = models
    if (!allModels) {
      const note = document.createElement('div')
      note.className = 'mp-note'
      note.textContent = error || 'No models loaded yet.'
      list.appendChild(note)
      appendFallbackAndCustom()
      footArgs = { total: FALLBACK_MODELS.length, rendered: FALLBACK_MODELS.length }
      renderFoot(FALLBACK_MODELS.length)
      return
    }

    const matches = searchModels(allModels, { query: query })

    if (!matches.length && !customCandidate()) {
      const note = document.createElement('div')
      note.className = 'mp-note'
      note.textContent = 'No local models match that search.'
      list.appendChild(note)
      footArgs = { total: 0, rendered: 0 }
      renderFoot(0)
      return
    }

    const current = deps.get()
    const pinned = query ? undefined : allModels.find((model) => model.id === current)
    const recents = query
      ? []
      : recentModels()
          .map((modelId) => allModels.find((model) => model.id === modelId))
          .filter((model): model is OllamaModel => !!model && model.id !== current)

    const custom = customCandidate()
    if (custom) list.appendChild(rowFor({ model: custom, custom: true }))

    let rendered = 0
    const shown = new Set<string>()
    const push = (model: OllamaModel): void => {
      if (rendered >= RENDER_CAP) return
      list.appendChild(rowFor({ model: model, current }))
      shown.add(model.id)
      rendered += 1
    }
    const group = (label: string): void => {
      const groupEl = document.createElement('div')
      groupEl.className = 'mp-group'
      groupEl.textContent = label
      list.appendChild(groupEl)
    }

    if (pinned) {
      group('Current')
      push(pinned)
    }
    if (recents.length) {
      group('Recent')
      for (const model of recents) push(model)
    }
    for (const model of matches) {
      if (shown.has(model.id)) continue
      push(model)
    }

    footArgs = { total: matches.length, rendered }
    renderFoot(matches.length, rendered)
  }

  function appendFallbackAndCustom(): void {
    const custom = customCandidate()
    if (custom) list.appendChild(rowFor({ model: custom, custom: true }))
    const current = deps.get()
    for (const model of models ?? FALLBACK_MODELS) {
      list.appendChild(rowFor({ model: model, current }))
    }
  }

  function customCandidate(): OllamaModel | null {
    const trimmedQuery = query.trim()
    if (!trimmedQuery || /\s/.test(trimmedQuery)) return null
    const known =
      models?.some((model) => model.id === trimmedQuery) ?? FALLBACK_MODELS.some((model) => model.id === trimmedQuery)
    return known ? null : { id: trimmedQuery, name: trimmedQuery, context: 0, size: 0, created: 0, parameterSize: '', quantization: '' }
  }

  function renderFoot(total: number, rendered = total): void {
    foot.replaceChildren()
    if (error) {
      const messageEl = document.createElement('span')
      messageEl.className = 'mp-foot-msg'
      messageEl.textContent = `${error} —`
      const retryButton = document.createElement('button')
      retryButton.type = 'button'
      retryButton.className = 'mp-retry'
      retryButton.textContent = 'Retry'
      retryButton.addEventListener('click', () => retry())
      foot.append(messageEl, retryButton)
      return
    }
    const messageEl = document.createElement('span')
    messageEl.className = 'mp-foot-msg'
    const modelCount = models?.length ?? 0
    messageEl.textContent = unloadError
      ? unloadError
      : rendered < total
        ? `Showing ${rendered} of ${total} matches — keep typing to narrow.`
        : `${total} ${total === 1 ? 'model' : 'models'}${modelCount && total !== modelCount ? ` of ${modelCount}` : ''}`
    if (unloadError) messageEl.classList.add('mp-foot-err')
    foot.appendChild(messageEl)

    const current = deps.get()
    if (current) {
      const isLoaded = loaded === null ? null : currentLoaded() !== null
      const statusEl = document.createElement('span')
      statusEl.className = 'mp-status'
      statusEl.textContent = isLoaded === null ? 'Checking…' : isLoaded ? 'Loaded' : 'Not loaded'
      statusEl.title = isLoaded === null
        ? 'Checking Ollama for loaded models'
        : isLoaded ? 'The current model is resident in Ollama' : 'The current model is not resident in Ollama'
      if (isLoaded) statusEl.classList.add('is-loaded')
      foot.appendChild(statusEl)
      if (isLoaded !== false) {
        const unloadButton = document.createElement('button')
        unloadButton.type = 'button'
        unloadButton.className = 'mp-unload'
        unloadButton.textContent = unloading ? 'Unloading…' : 'Unload'
        unloadButton.disabled = unloading
        unloadButton.title = `Unload ${shortModelName(current)} from Ollama — it will reload on the next request`
        unloadButton.addEventListener('click', () => void unloadCurrent())
        foot.appendChild(unloadButton)
      }
    }
  }

  function rowFor(opts: {
    model: OllamaModel
    current?: string
    custom?: boolean
  }): HTMLElement {
    const { model } = opts
    const rowButton = document.createElement('button')
    rowButton.type = 'button'
    rowButton.className = 'mp-row'
    rowButton.dataset.modelId = model.id
    if (opts.custom) rowButton.dataset.custom = '1'
    rowButton.setAttribute('role', 'option')
    rowButton.setAttribute('aria-selected', model.id === opts.current ? 'true' : 'false')
    if (model.id === opts.current) rowButton.classList.add('is-current')

    const left = document.createElement('span')
    left.className = 'mp-left'

    const name = document.createElement('span')
    name.className = 'mp-name'
    name.textContent = opts.custom ? `Use “${model.id}”` : model.name
    left.appendChild(name)

    if (!opts.custom && model.name !== model.id) {
      const idSpan = document.createElement('span')
      idSpan.className = 'mp-id'
      idSpan.textContent = model.id
      left.appendChild(idSpan)
    }

    const right = document.createElement('span')
    right.className = 'mp-right'
    if (!opts.custom) {
      if (model.context) {
        const contextSpan = document.createElement('span')
        contextSpan.className = 'mp-ctx'
        contextSpan.textContent = formatContext(model.context)
        contextSpan.title = `${model.context.toLocaleString()} token context window`
        right.appendChild(contextSpan)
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

    rowButton.append(left, right)
    rowButton.addEventListener('click', () => commit(model.id, opts.custom === true))
    return rowButton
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
