
import { SETTING_GROUPS } from './settings'
import type { SettingDef, SettingsUiDeps } from './types'
import { SCOPE_HEAD, CUSTOM } from './constants'

function domId(setting: SettingDef): string {
  return `set-${setting.id.replace(/\./g, '-')}`
}

export function createSettingsPage(deps: SettingsUiDeps) {
  const getElement = <T extends HTMLElement>(elementId: string): T => document.getElementById(elementId) as T
  const root = getElement('settings-page')
  const list = getElement('set-list')
  const search = getElement<HTMLInputElement>('set-search')
  const empty = getElement('set-empty')
  const rows = new Map<string, { row: HTMLElement; sync: () => void }>()
  let query = ''
  let scope = 'all'
  const chips: HTMLElement[] = []
  const counts = new Map<string, HTMLElement>()

  search.addEventListener('input', () => {
    query = search.value.trim().toLowerCase()
    applyFilter()
  })
  document.getElementById('btn-settings-close')?.addEventListener('click', () => close())

  for (const chip of Array.from(getElement('set-filter').querySelectorAll<HTMLElement>('.sp-chip'))) {
    chips.push(chip)
    const chipCount = chip.querySelector<HTMLElement>('.sp-chip-n')
    if (chipCount) counts.set(chip.dataset.scope ?? '', chipCount)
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

  function refresh(): void {
    for (const { sync } of rows.values()) sync()
  }

  /* ── scope filter ─────────────────────────────────────────── */
  function setScope(next: string): void {
    scope = next
    for (const chip of chips) {
      const isActive = chip.dataset.scope === scope
      chip.classList.toggle('is-on', isActive)
      chip.setAttribute('aria-selected', String(isActive))
    }
    applyFilter()
  }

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
        const scopeHeading = document.createElement('div')
        scopeHeading.className = 'sp-scope'
        const t = document.createElement('h2')
        t.className = 'sp-scope-title'
        t.textContent = head.title
        const noteEl = document.createElement('p')
        noteEl.className = 'sp-scope-note'
        noteEl.textContent = head.note
        scopeHeading.append(t, noteEl)
        list.appendChild(scopeHeading)
      }

      const section = document.createElement('section')
      section.className = 'sp-group'
      section.dataset.group = group.id

      const title = document.createElement('h3')
      title.className = 'sp-group-title'
      title.textContent = group.label
      section.appendChild(title)

      for (const setting of group.settings) {
        const rowData = buildRow(setting)
        section.appendChild(rowData.row)
        rows.set(setting.id, rowData)
      }
      list.appendChild(section)
    }
  }

  function buildRow(setting: SettingDef): { row: HTMLElement; sync: () => void } {
    const info = setting.type === 'info'
    const rowElement = document.createElement('div')
    rowElement.className = info ? 'sp-row is-info' : 'sp-row'
    rowElement.dataset.setting = setting.id

    const info_ = document.createElement('div')
    info_.className = 'sp-info'

    const label = document.createElement('label')
    label.className = 'sp-label'
    label.textContent = setting.label
    label.htmlFor = domId(setting)

    const idElement = document.createElement('div')
    idElement.className = 'sp-id'
    idElement.textContent = setting.id

    const desc = document.createElement('div')
    desc.className = 'sp-desc'
    desc.textContent = setting.description

    info_.append(label, idElement, desc)

    const control = document.createElement('div')
    control.className = 'sp-control'
    const sync = buildControl(setting, control, label)

    rowElement.append(info_, control)

    if (!info) {
      const reset = document.createElement('button')
      reset.type = 'button'
      reset.className = 'sp-reset'
      reset.title = `Reset ${setting.label} to its default`
      reset.setAttribute('aria-label', `Reset ${setting.label}`)
      reset.textContent = '↺'
      reset.addEventListener('click', () => {
        deps.reset(setting)
        refresh()
      })
      rowElement.appendChild(reset)
    }

    sync()
    return { row: rowElement, sync }
  }

  function buildControl(
    setting: SettingDef,
    host: HTMLElement,
    label: HTMLLabelElement,
  ): () => void {
    const markModified = (): void => {
      const rowElement = host.closest<HTMLElement>('.sp-row')
      rowElement?.classList.toggle('is-modified', deps.isModified(setting))
    }

    if (setting.type === 'info' && deps.liveInfo) {
      label.removeAttribute('for')
      const syncLive = deps.liveInfo(setting, host, label)
      return () => {
        syncLive()
        markModified()
      }
    }

    if (setting.type === 'boolean') {
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.id = domId(setting)
      input.className = 'sp-check'
      input.addEventListener('change', () => {
        deps.set(setting, input.checked)
        markModified()
      })
      host.appendChild(input)
      label.htmlFor = input.id
      return () => {
        input.checked = deps.get(setting) === true
        markModified()
      }
    }

    if (setting.type === 'number') {
      const input = document.createElement('input')
      input.type = 'number'
      input.id = domId(setting)
      input.className = 'sp-num'
      if (setting.min !== undefined) input.min = String(setting.min)
      if (setting.max !== undefined) input.max = String(setting.max)
      input.step = String(setting.step ?? 1)
      input.addEventListener('change', () => {
        let value = Number(input.value)
        if (!Number.isFinite(value)) {
          input.value = String(deps.get(setting))
          return
        }
        if (setting.min !== undefined) value = Math.max(setting.min, value)
        if (setting.max !== undefined) value = Math.min(setting.max, value)
        deps.set(setting, value)
        input.value = String(value)
        markModified()
      })
      host.appendChild(input)
      label.htmlFor = input.id
      return () => {
        input.value = String(deps.get(setting))
        markModified()
      }
    }

    if (setting.type === 'select' && setting.optionsSource && deps.liveSelect) {
      const syncLive = deps.liveSelect(setting, host, label)
      return () => {
        syncLive()
        markModified()
      }
    }

    if (setting.type === 'select') {
      const select = document.createElement('select')
      select.id = domId(setting)
      select.className = 'sp-select'
      for (const option of setting.options ?? []) {
        const optionEl = document.createElement('option')
        optionEl.value = option.value
        optionEl.textContent = option.label
        select.appendChild(optionEl)
      }
      if (setting.allowCustom) {
        const optionEl = document.createElement('option')
        optionEl.value = CUSTOM
        optionEl.textContent = 'Custom…'
        select.appendChild(optionEl)
      }

      let custom: HTMLInputElement | null = null
      if (setting.allowCustom) {
        custom = document.createElement('input')
        custom.type = 'text'
        custom.className = 'sp-text is-hidden'
        custom.placeholder = setting.placeholder ?? ''
        custom.setAttribute('aria-label', `${setting.label} (custom value)`)
        custom.addEventListener('change', () => {
          const value = custom!.value.trim()
          if (value) deps.set(setting, value)
          refresh()
        })
      }

      select.addEventListener('change', () => {
        if (select.value === CUSTOM) {
          custom?.classList.remove('is-hidden')
          custom?.focus()
          return
        }
        deps.set(setting, select.value)
        refresh()
      })

      host.append(select)
      if (custom) host.appendChild(custom)
      label.htmlFor = select.id

      return () => {
        const value = String(deps.get(setting) ?? '')
        const known = (setting.options ?? []).some((option) => option.value === value)
        select.value = known ? value : CUSTOM
        if (custom) {
          custom.classList.toggle('is-hidden', known)
          if (!known) custom.value = value
        }
        markModified()
      }
    }

    const input = document.createElement('input')
    input.type = setting.type === 'password' ? 'password' : 'text'
    input.id = domId(setting)
    input.className = setting.wide ? 'sp-text is-wide' : 'sp-text'
    input.placeholder = setting.placeholder ?? ''
    input.autocomplete = 'off'
    input.addEventListener('change', () => {
      deps.set(setting, input.value.trim())
      markModified()
    })
    host.appendChild(input)
    label.htmlFor = input.id

    if (setting.clearable) {
      const clear = document.createElement('button')
      clear.type = 'button'
      clear.className = 'btn sp-clear'
      clear.textContent = 'Clear'
      clear.addEventListener('click', () => {
        deps.set(setting, '')
        refresh()
      })
      host.appendChild(clear)
    }

    return () => {
      const value = String(deps.get(setting) ?? '')
      if (document.activeElement !== input) input.value = value
      markModified()
    }
  }

  /* ── search ───────────────────────────────────────────────── */
  function applyFilter(): void {
    const searchQuery = query
    let shown = 0
    for (const group of SETTING_GROUPS) {
      const section = list.querySelector<HTMLElement>(`[data-group="${group.id}"]`)
      if (!section) continue
      const inScope = scope === 'all' || group.scope === scope
      let groupShown = 0
      for (const setting of group.settings) {
        const entry = rows.get(setting.id)
        if (!entry) continue
        const haystack = `${setting.id} ${setting.label} ${setting.description} ${group.label}`.toLowerCase()
        const isHit = inScope && (!searchQuery || searchQuery.split(/\s+/).every((part) => haystack.includes(part)))
        entry.row.classList.toggle('is-hidden', !isHit)
        if (isHit) groupShown += 1
      }
      section.classList.toggle('is-hidden', groupShown === 0)
      shown += groupShown
    }

    for (const head of list.querySelectorAll<HTMLElement>('.sp-scope')) {
      let node = head.nextElementSibling
      let anyVisible = false
      while (node && !node.classList.contains('sp-scope')) {
        if (!node.classList.contains('is-hidden')) anyVisible = true
        node = node.nextElementSibling
      }
      head.classList.toggle('is-hidden', !anyVisible)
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
