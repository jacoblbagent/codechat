/**
 * Settings page.
 *
 * Rendered from the catalogue in `settings.ts`, so adding a setting is a data
 * change. The page replaces the editor area (the way VS Code opens settings in
 * an editor tab) rather than squeezing into the 240px side bar.
 *
 * Every control writes through to the store immediately — there is no Save
 * step, matching VS Code. A setting that differs from its default gets a
 * coloured gutter and a reset arrow.
 */

import { SETTING_GROUPS, type SettingDef } from './settings'

export interface SettingsUiDeps {
  get: (def: SettingDef) => unknown
  isModified: (def: SettingDef) => boolean
  set: (def: SettingDef, value: unknown) => void
  reset: (def: SettingDef) => void
  /**
   * Mount a control for a setting whose options come from a live source (see
   * `SettingDef.optionsSource`). Returns a function that re-reads the value.
   * The host owns this because the catalogue is data and the *control* is not
   * — it is the same model picker the chat panel uses.
   */
  liveSelect?: (def: SettingDef, host: HTMLElement, label: HTMLLabelElement) => () => void
  /**
   * Mount a read-only row (see `SettingDef.infoSource`). Returns a function that
   * redraws it — called on every `refresh()`, so it must not fetch.
   */
  liveInfo?: (def: SettingDef, host: HTMLElement, label: HTMLLabelElement) => () => void
}

const SCOPE_HEAD: Record<string, { title: string; note: string }> = {
  vscode: {
    title: 'VS Code core settings',
    note: 'Editor, workbench and file settings, using the same names VS Code uses.',
  },
  app: {
    title: 'CodeChat',
    note: 'Settings this app adds on top of VS Code.',
  },
}

/** Values that mean "use a value the list does not offer". */
const CUSTOM = '__custom__'

/** Dots are legal in an id but hostile to selectors, so flatten them. */
function domId(def: SettingDef): string {
  return `set-${def.id.replace(/\./g, '-')}`
}

export function createSettingsPage(deps: SettingsUiDeps) {
  const q = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T
  const root = q('settings-page')
  const list = q('set-list')
  const search = q<HTMLInputElement>('set-search')
  const empty = q('set-empty')
  const rows = new Map<string, { row: HTMLElement; sync: () => void }>()
  let query = ''
  /** 'all', or one of the scopes in the catalogue (`vscode`, `app`). */
  let scope = 'all'
  const chips: HTMLElement[] = []
  const counts = new Map<string, HTMLElement>()

  search.addEventListener('input', () => {
    query = search.value.trim().toLowerCase()
    applyFilter()
  })
  document.getElementById('btn-settings-close')?.addEventListener('click', () => close())

  for (const chip of Array.from(q('set-filter').querySelectorAll<HTMLElement>('.sp-chip'))) {
    chips.push(chip)
    const n = chip.querySelector<HTMLElement>('.sp-chip-n')
    if (n) counts.set(chip.dataset.scope ?? '', n)
    chip.addEventListener('click', () => setScope(chip.dataset.scope ?? 'all'))
  }

  build()
  renderCounts()

  function open(): void {
    root.classList.remove('is-hidden')
    search.focus()
  }

  function close(): void {
    root.classList.add('is-hidden')
  }

  /** Re-read every control from the store (used when another surface changes a value). */
  function refresh(): void {
    for (const { sync } of rows.values()) sync()
  }

  /* ── scope filter ─────────────────────────────────────────── */
  function setScope(next: string): void {
    scope = next
    for (const chip of chips) {
      const on = chip.dataset.scope === scope
      chip.classList.toggle('is-on', on)
      chip.setAttribute('aria-selected', String(on))
    }
    applyFilter()
  }

  /** How many settings each chip stands for. Counted from the catalogue. */
  function renderCounts(): void {
    const totals = new Map<string, number>([['all', 0]])
    for (const group of SETTING_GROUPS) {
      totals.set(group.scope, (totals.get(group.scope) ?? 0) + group.settings.length)
      totals.set('all', (totals.get('all') ?? 0) + group.settings.length)
    }
    for (const [scope, el] of counts) el.textContent = String(totals.get(scope) ?? 0)
  }

  /* ── build ────────────────────────────────────────────────── */
  function build(): void {
    list.replaceChildren()
    rows.clear()

    let scope: string | null = null
    for (const group of SETTING_GROUPS) {
      if (group.scope !== scope) {
        scope = group.scope
        const head = SCOPE_HEAD[scope]
        const h = document.createElement('div')
        h.className = 'sp-scope'
        const t = document.createElement('h2')
        t.className = 'sp-scope-title'
        t.textContent = head.title
        const n = document.createElement('p')
        n.className = 'sp-scope-note'
        n.textContent = head.note
        h.append(t, n)
        list.appendChild(h)
      }

      const section = document.createElement('section')
      section.className = 'sp-group'
      section.dataset.group = group.id

      const title = document.createElement('h3')
      title.className = 'sp-group-title'
      title.textContent = group.label
      section.appendChild(title)

      for (const def of group.settings) {
        const row = buildRow(def)
        section.appendChild(row.row)
        rows.set(def.id, row)
      }
      list.appendChild(section)
    }
  }

  function buildRow(def: SettingDef): { row: HTMLElement; sync: () => void } {
    const info = def.type === 'info'
    const row = document.createElement('div')
    row.className = info ? 'sp-row is-info' : 'sp-row'
    row.dataset.setting = def.id

    const info_ = document.createElement('div')
    info_.className = 'sp-info'

    const label = document.createElement('label')
    label.className = 'sp-label'
    label.textContent = def.label
    label.htmlFor = domId(def)

    const id = document.createElement('div')
    id.className = 'sp-id'
    id.textContent = def.id

    const desc = document.createElement('div')
    desc.className = 'sp-desc'
    desc.textContent = def.description

    info_.append(label, id, desc)

    const control = document.createElement('div')
    control.className = 'sp-control'
    const sync = buildControl(def, control, label)

    row.append(info_, control)

    // A read-only row reports a value; there is nothing to reset.
    if (!info) {
      const reset = document.createElement('button')
      reset.type = 'button'
      reset.className = 'sp-reset'
      reset.title = `Reset ${def.label} to its default`
      reset.setAttribute('aria-label', `Reset ${def.label}`)
      reset.textContent = '↺'
      reset.addEventListener('click', () => {
        deps.reset(def)
        refresh()
      })
      row.appendChild(reset)
    }

    sync()
    return { row, sync }
  }

  function buildControl(
    def: SettingDef,
    host: HTMLElement,
    label: HTMLLabelElement,
  ): () => void {
    const markModified = (): void => {
      const row = host.closest<HTMLElement>('.sp-row')
      row?.classList.toggle('is-modified', deps.isModified(def))
    }

    if (def.type === 'info' && deps.liveInfo) {
      // It reports a value rather than holding one, so the label must not
      // claim a form control that does not exist.
      label.removeAttribute('for')
      const syncLive = deps.liveInfo(def, host, label)
      return () => {
        syncLive()
        markModified()
      }
    }

    if (def.type === 'boolean') {
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.id = domId(def)
      input.className = 'sp-check'
      input.addEventListener('change', () => {
        deps.set(def, input.checked)
        markModified()
      })
      host.appendChild(input)
      label.htmlFor = input.id
      return () => {
        input.checked = deps.get(def) === true
        markModified()
      }
    }

    if (def.type === 'number') {
      const input = document.createElement('input')
      input.type = 'number'
      input.id = domId(def)
      input.className = 'sp-num'
      if (def.min !== undefined) input.min = String(def.min)
      if (def.max !== undefined) input.max = String(def.max)
      input.step = String(def.step ?? 1)
      // Commit on change, not input: a half-typed number is not a value.
      input.addEventListener('change', () => {
        let value = Number(input.value)
        if (!Number.isFinite(value)) {
          input.value = String(deps.get(def))
          return
        }
        if (def.min !== undefined) value = Math.max(def.min, value)
        if (def.max !== undefined) value = Math.min(def.max, value)
        deps.set(def, value)
        input.value = String(value)
        markModified()
      })
      host.appendChild(input)
      label.htmlFor = input.id
      return () => {
        input.value = String(deps.get(def))
        markModified()
      }
    }

    if (def.type === 'select' && def.optionsSource && deps.liveSelect) {
      const syncLive = deps.liveSelect(def, host, label)
      return () => {
        syncLive()
        markModified()
      }
    }

    if (def.type === 'select') {
      const select = document.createElement('select')
      select.id = domId(def)
      select.className = 'sp-select'
      for (const opt of def.options ?? []) {
        const o = document.createElement('option')
        o.value = opt.value
        o.textContent = opt.label
        select.appendChild(o)
      }
      if (def.allowCustom) {
        const o = document.createElement('option')
        o.value = CUSTOM
        o.textContent = 'Custom…'
        select.appendChild(o)
      }

      let custom: HTMLInputElement | null = null
      if (def.allowCustom) {
        custom = document.createElement('input')
        custom.type = 'text'
        custom.className = 'sp-text is-hidden'
        custom.placeholder = def.placeholder ?? ''
        custom.setAttribute('aria-label', `${def.label} (custom value)`)
        custom.addEventListener('change', () => {
          const value = custom!.value.trim()
          if (value) deps.set(def, value)
          refresh()
        })
      }

      select.addEventListener('change', () => {
        if (select.value === CUSTOM) {
          custom?.classList.remove('is-hidden')
          custom?.focus()
          return
        }
        deps.set(def, select.value)
        refresh()
      })

      host.append(select)
      if (custom) host.appendChild(custom)
      label.htmlFor = select.id

      return () => {
        const value = String(deps.get(def) ?? '')
        const known = (def.options ?? []).some((o) => o.value === value)
        select.value = known ? value : CUSTOM
        if (custom) {
          custom.classList.toggle('is-hidden', known)
          if (!known) custom.value = value
        }
        markModified()
      }
    }

    // text / password
    const input = document.createElement('input')
    input.type = def.type === 'password' ? 'password' : 'text'
    input.id = domId(def)
    input.className = def.wide ? 'sp-text is-wide' : 'sp-text'
    input.placeholder = def.placeholder ?? ''
    input.autocomplete = 'off'
    // Commit on change (blur / Enter) so a half-typed value never lands.
    input.addEventListener('change', () => {
      deps.set(def, input.value.trim())
      markModified()
    })
    host.appendChild(input)
    label.htmlFor = input.id

    if (def.clearable) {
      const clear = document.createElement('button')
      clear.type = 'button'
      clear.className = 'btn sp-clear'
      clear.textContent = 'Clear'
      clear.addEventListener('click', () => {
        deps.set(def, '')
        refresh()
      })
      host.appendChild(clear)
    }

    return () => {
      const value = String(deps.get(def) ?? '')
      if (document.activeElement !== input) input.value = value
      markModified()
    }
  }

  /* ── search ───────────────────────────────────────────────── */
  function applyFilter(): void {
    const q = query
    let shown = 0
    for (const group of SETTING_GROUPS) {
      const section = list.querySelector<HTMLElement>(`[data-group="${group.id}"]`)
      if (!section) continue
      const inScope = scope === 'all' || group.scope === scope
      let groupShown = 0
      for (const def of group.settings) {
        const entry = rows.get(def.id)
        if (!entry) continue
        const hay = `${def.id} ${def.label} ${def.description} ${group.label}`.toLowerCase()
        const hit = inScope && (!q || q.split(/\s+/).every((part) => hay.includes(part)))
        entry.row.classList.toggle('is-hidden', !hit)
        if (hit) groupShown += 1
      }
      // Hide the whole group (and its scope heading, if it has no groups left)
      section.classList.toggle('is-hidden', groupShown === 0)
      shown += groupShown
    }

    // Scope headings follow their groups.
    for (const head of list.querySelectorAll<HTMLElement>('.sp-scope')) {
      let node = head.nextElementSibling
      let any = false
      while (node && !node.classList.contains('sp-scope')) {
        if (!node.classList.contains('is-hidden')) any = true
        node = node.nextElementSibling
      }
      head.classList.toggle('is-hidden', !any)
    }

    empty.classList.toggle('is-hidden', shown > 0)
  }
  return {
    get isOpen() {
      return !root.classList.contains('is-hidden')
    },
    open,
    close,
    refresh,
  }
}
