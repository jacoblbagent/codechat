/**
 * A small popover in the chat panel reporting what the next request carries:
 * the model, the window it will run in, and how full that window was on the
 * last completed turn. Reads only what the app already has — the model
 * catalogue cache and the usage Ollama reports on the final streaming chunk —
 * so it never touches the daemon.
 */
import { cachedModels, formatContext, loadModels } from './models'
import type { TokenUsage } from './ollama'

export interface ContextInsightsData {
  model: string
  /** num_ctx requested for the next request (0 = Auto). */
  requestedCtx: number
  /** The model's own context window (0 when unknown). */
  modelContext: number
  /** The window in force: requested, else the model's own. */
  effectiveCtx: number
  /** Token usage of the last completed assistant turn. */
  usage?: TokenUsage
  /** Agent-mode tool rounds in that turn. */
  toolRounds: number
  /** Turns in the active session. */
  turns: number
  /** Whether the last injected context block was truncated. */
  truncated: boolean
  /** Chars of context block the next message will carry. */
  contextChars: number
  maxContextChars: number
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

function fmt(n: number | undefined): string {
  return typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString() : '—'
}

export function createContextInsights(anchor: HTMLElement, getData: () => ContextInsightsData) {
  const pop = document.createElement('div')
  let open = false
  /** Set while the catalogue is being force-refetched, so the button shows a spinner. */
  let loading = false

  pop.className = 'ci-pop is-hidden'
  pop.setAttribute('role', 'dialog')
  pop.setAttribute('aria-label', 'Context insights')
  document.body.appendChild(pop)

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

  /** Re-render while open — called after a turn finishes or the model changes. */
  function refresh(): void {
    if (open) render()
  }

  /** Force-refetch the catalogue, then re-render. */
  async function refreshCatalogue(): Promise<void> {
    if (loading) return
    loading = true
    render()
    try {
      await loadModels(true)
    } catch {
      /* keep the last-known catalogue; the render will show it */
    }
    loading = false
    if (open) render()
  }

  function position(): void {
    const r = anchor.getBoundingClientRect()
    const width = 272
    pop.style.width = `${width}px`
    const left = Math.min(Math.max(8, r.right - width), window.innerWidth - width - 8)
    pop.style.left = `${left}px`
    const maxHeight = Math.min(420, window.innerHeight - 16)
    pop.style.maxHeight = `${maxHeight}px`
    const spaceBelow = window.innerHeight - r.bottom - 12
    if (spaceBelow >= 220 || spaceBelow > r.top - 12) {
      pop.style.top = `${r.bottom + 6}px`
      pop.style.bottom = 'auto'
    } else {
      pop.style.top = 'auto'
      pop.style.bottom = `${window.innerHeight - r.top + 6}px`
    }
  }

  function render(): void {
    const d = getData()
    const m = cachedModels()?.find((x) => x.id === d.model)
    const windowLabel = d.effectiveCtx > 0 ? formatContext(d.effectiveCtx) : 'unknown'
    const usedPct = d.usage?.promptTokens && d.effectiveCtx > 0
      ? Math.min(100, Math.round((d.usage.promptTokens / d.effectiveCtx) * 100))
      : null

    const rows: Array<[string, string]> = [
      ['Model', d.model],
      ['Context window', windowLabel + (d.requestedCtx > 0 ? ' (requested)' : d.modelContext > 0 ? ' (model’s own)' : '')],
      ['Context block (chars)', `${d.contextChars.toLocaleString()} / ${d.maxContextChars.toLocaleString()}${d.truncated ? ' (truncated)' : ''}`],
    ]
    if (d.usage?.promptTokens != null) {
      rows.push(['Prompt tokens', fmt(d.usage.promptTokens) + (d.usage.cachedPromptTokens != null ? ` (${fmt(d.usage.cachedPromptTokens)} cached)` : '')])
    }
    if (d.usage?.completionTokens != null) rows.push(['Completion tokens', fmt(d.usage.completionTokens)])
    if (d.toolRounds > 0) rows.push(['Tool rounds', String(d.toolRounds)])
    rows.push(['Turns in session', String(d.turns)])

    pop.innerHTML = `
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
        <div class="ci-bar-label">${usedPct != null ? `${usedPct}% of window on the last turn` : d.usage ? 'no prompt tokens reported' : 'no turn yet'}</div>
        <div class="ci-note">Window is the model’s token budget (tokens). Context block is the raw text injected with the next message (chars, ~4 chars/token, capped here) — the two are different units and different things.</div>
        ${rows.map(([k, v]) => `<div class="ci-row"><span class="ci-k">${esc(k)}</span><span class="ci-v" title="${esc(v)}">${esc(v)}</span></div>`).join('')}
        ${m ? `<div class="ci-foot">${esc(m.parameterSize || '')}${m.quantization ? ` · ${esc(m.quantization)}` : ''}</div>` : ''}
      </div>`
    pop.querySelector('.ci-refresh')?.addEventListener('click', (e) => {
      e.stopPropagation()
      void refreshCatalogue()
    })
  }

  function show(): void {
    open = true
    pop.classList.remove('is-hidden')
    anchor.setAttribute('aria-expanded', 'true')
    position()
    render()
    // The catalogue is usually warm from the model picker; if not, fetch it
    // (TTL-cached) and re-render with the context window once it lands.
    void loadModels().then(() => { if (open) render() }).catch(() => {})
  }

  function close(): void {
    open = false
    pop.classList.add('is-hidden')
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
