import { cachedModels, formatContext, loadModels } from './models'
import type { ContextInsightsData } from './types'

function esc(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!))
}

function fmt(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString() : '—'
}

export function createContextInsights(anchor: HTMLElement, getData: () => ContextInsightsData) {
  const popover = document.createElement('div')
  let open = false
  let loading = false

  popover.className = 'ci-pop is-hidden'
  popover.setAttribute('role', 'dialog')
  popover.setAttribute('aria-label', 'Context insights')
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

  function refresh(): void {
    if (open) render()
  }

  async function refreshCatalogue(): Promise<void> {
    if (loading) return
    loading = true
    render()
    try {
      await loadModels(true)
    } catch {
    }
    loading = false
    if (open) render()
  }

  function position(): void {
    const rect = anchor.getBoundingClientRect()
    const width = 272
    popover.style.width = `${width}px`
    const left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8)
    popover.style.left = `${left}px`
    const maxHeight = Math.min(420, window.innerHeight - 16)
    popover.style.maxHeight = `${maxHeight}px`
    const spaceBelow = window.innerHeight - rect.bottom - 12
    if (spaceBelow >= 220 || spaceBelow > rect.top - 12) {
      popover.style.top = `${rect.bottom + 6}px`
      popover.style.bottom = 'auto'
    } else {
      popover.style.top = 'auto'
      popover.style.bottom = `${window.innerHeight - rect.top + 6}px`
    }
  }

  function render(): void {
    const data = getData()
    const model = cachedModels()?.find((modelEntry) => modelEntry.id === data.model)
    const windowLabel = data.effectiveCtx > 0 ? formatContext(data.effectiveCtx) : 'unknown'
    const usedPct = data.usage?.promptTokens && data.effectiveCtx > 0
      ? Math.min(100, Math.round((data.usage.promptTokens / data.effectiveCtx) * 100))
      : null

    const rows: Array<[string, string]> = [
      ['Model', data.model],
      ['Context window', windowLabel + (data.requestedCtx > 0 ? ' (requested)' : data.modelContext > 0 ? ' (model’s own)' : '')],
      ['Context block (chars)', `${data.contextChars.toLocaleString()} / ${data.maxContextChars.toLocaleString()}${data.truncated ? ' (truncated)' : ''}`],
    ]
    if (data.usage?.promptTokens != null) {
      rows.push(['Prompt tokens', fmt(data.usage.promptTokens) + (data.usage.cachedPromptTokens != null ? ` (${fmt(data.usage.cachedPromptTokens)} cached)` : '')])
    }
    if (data.usage?.completionTokens != null) rows.push(['Completion tokens', fmt(data.usage.completionTokens)])
    if (data.toolRounds > 0) rows.push(['Tool rounds', String(data.toolRounds)])
    rows.push(['Turns in session', String(data.turns)])

    popover.innerHTML = `
      <div class="ci-head">
        <span>Context insights</span>
        <button class="ci-refresh${loading ? ' is-spinning' : ''}" type="button" title="Refresh" aria-label="Refresh insights" aria-busy="${loading}">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 1.5v3h-3"/></svg>
        </button>
      </div>
      <div class="ci-body">
        <div class="ci-bar" role="progressbar" aria-label="Context used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${usedPct ?? 0}">
          <div class="ci-bar-fill" style="width:${usedPct ?? 0}%"></div>
        </div>
        <div class="ci-bar-label">${usedPct != null ? `${usedPct}% of window on the last turn` : data.usage ? 'no prompt tokens reported' : 'no turn yet'}</div>
        <div class="ci-note">Window is the model’s token budget (tokens). Context block is the raw text injected with the next message (chars, ~4 chars/token, capped here) — the two are different units and different things.</div>
        ${rows.map(([label, text]) => `<div class="ci-row"><span class="ci-k">${esc(label)}</span><span class="ci-v" title="${esc(text)}">${esc(text)}</span></div>`).join('')}
        ${model ? `<div class="ci-foot">${esc(model.parameterSize || '')}${model.quantization ? ` · ${esc(model.quantization)}` : ''}</div>` : ''}
      </div>`
    popover.querySelector('.ci-refresh')?.addEventListener('click', (e) => {
      e.stopPropagation()
      void refreshCatalogue()
    })
  }

  function show(): void {
    open = true
    popover.classList.remove('is-hidden')
    anchor.setAttribute('aria-expanded', 'true')
    position()
    render()
    void loadModels().then(() => { if (open) render() }).catch(() => {})
  }

  function close(): void {
    open = false
    popover.classList.add('is-hidden')
    anchor.setAttribute('aria-expanded', 'false')
  }

  function toggle(): void {
    if (open) close()
    else show()
  }

  return {
    get isOpen() {
      return open
    },
    toggle,
    show,
    close,
    refresh,
  }
}
