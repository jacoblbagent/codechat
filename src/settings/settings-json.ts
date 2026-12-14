
import { editorOptions, monaco } from '../monaco/monaco'
import { ALL_SETTINGS } from './settings'
import type { SettingDef, ParseResult, SettingsJsonDeps } from './types'
import { APPLY_DELAY, MODEL_URI } from './constants'

export const JSON_SETTINGS: SettingDef[] = ALL_SETTINGS.filter((setting) => setting.type !== 'info')

export function serializeSettings(getValue: (setting: SettingDef) => unknown): string {
  const output: Record<string, unknown> = {}
  for (const setting of JSON_SETTINGS) output[setting.id] = getValue(setting)
  return `${JSON.stringify(output, null, 2)}\n`
}

function snapshot(getValue: (setting: SettingDef) => unknown): Record<string, string> {
  const output: Record<string, string> = {}
  for (const setting of JSON_SETTINGS) output[setting.id] = JSON.stringify(getValue(setting))
  return output
}

function describe(setting: SettingDef, value: unknown): string | null {
  switch (setting.type) {
    case 'boolean':
      return typeof value === 'boolean' ? null : 'needs true or false'
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'needs a number'
      if (setting.min !== undefined && value < setting.min) return `must be at least ${setting.min}`
      if (setting.max !== undefined && value > setting.max) return `must be at most ${setting.max}`
      return null
    }
    case 'select': {
      if (typeof value !== 'string') return 'needs a string'
      const options = setting.options ?? []
      if (!options.length || setting.allowCustom) return null
      return options.some((option) => option.value === value)
        ? null
        : `must be one of ${options.map((option) => option.value).join(', ')}`
    }
    default:
      return typeof value === 'string' ? null : 'needs a string'
  }
}

export function parseSettings(text: string): ParseResult {
  const result: ParseResult = { values: {}, unknown: [], invalid: [] }

  let rawJson: unknown
  try {
    rawJson = JSON.parse(text)
  } catch (err) {
    result.error = (err as Error).message
    return result
  }
  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
    result.error = 'the document must be an object of settings'
    return result
  }

  const known = new Map(JSON_SETTINGS.map((setting) => [setting.id, setting]))
  for (const [settingId, value] of Object.entries(rawJson as Record<string, unknown>)) {
    const setting = known.get(settingId)
    if (!setting) {
      result.unknown.push(settingId)
      continue
    }
    const reason = describe(setting, value)
    if (reason) result.invalid.push({ id: settingId, reason })
    else result.values[settingId] = value
  }
  return result
}

export function patchValue(text: string, settingId: string, valueText: string): string | null {
  const keyJson = JSON.stringify(settingId)
  const escaped = keyJson.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const regex = new RegExp(`^(\\s*)(${escaped})(\\s*:\\s*)([^\\n]*?)(,?)(\\s*)$`, 'm')
  const match = regex.exec(text)
  if (!match) return null
  const line = `${match[1]}${match[2]}${match[3]}${valueText}${match[5]}${match[6]}`
  return text.slice(0, match.index) + line + text.slice(match.index + match[0].length)
}

export function createSettingsJsonView(deps: SettingsJsonDeps) {
  const root = document.getElementById('settings-json') as HTMLElement
  const host = document.getElementById('sj-host') as HTMLElement
  const status = document.getElementById('sj-status') as HTMLElement
  let editor: monaco.editor.IStandaloneCodeEditor | null = null
  let model: monaco.editor.ITextModel | null = null
  let writing = false
  let appliedText = ''
  let appliedValues: Record<string, string> = {}
  let timer: number | null = null

  function open(): void {
    mount()
    root.classList.remove('is-hidden')
    write(serializeSettings(deps.get))
    appliedText = model?.getValue() ?? ''
    appliedValues = snapshot(deps.get)
    setStatus('')
    editor?.layout()
    editor?.focus()
  }

  function close(): void {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
      applyNow()
    }
    root.classList.add('is-hidden')
  }

  function externalChange(): void {
    if (!model) return
    const currentSnapshot = snapshot(deps.get)
    const changed = JSON_SETTINGS
      .map((setting) => setting.id)
      .filter((settingId) => currentSnapshot[settingId] !== appliedValues[settingId])
    if (!changed.length) return

    if ((model.getValue() ?? '') !== appliedText) {
      setStatus('This file has edits that have not been applied', 'warn')
      return
    }

    let text = appliedText
    let patched = true
    for (const settingId of changed) {
      const next = patchValue(text, settingId, currentSnapshot[settingId])
      if (next === null) {
        patched = false
        break
      }
      text = next
    }
    if (!patched) text = serializeSettings(deps.get)

    write(text)
    appliedText = model?.getValue() ?? ''
    appliedValues = currentSnapshot
    setStatus(`Updated ${changed.length} setting${changed.length === 1 ? '' : 's'}`, 'ok')
  }

  /* ── internals ────────────────────────────────────────────── */

  function mount(): void {
    if (editor) return
    model = monaco.editor.createModel('', 'json', monaco.Uri.parse(MODEL_URI))
    editor = monaco.editor.create(host, {
      ...editorOptions(),
      model: model,
      minimap: { enabled: false },
      wordWrap: 'on',
      renderWhitespace: 'none',
      stickyScroll: { enabled: false },
      tabSize: 2,
      scrollBeyondLastLine: false,
      padding: { top: 8 },
      fixedOverflowWidgets: true,
    })
    model.onDidChangeContent(() => {
      if (writing) return
      if (timer !== null) clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        applyNow()
      }, APPLY_DELAY)
    })
  }

  function applyNow(): void {
    const textModel = model
    if (!textModel) return
    const text = textModel.getValue()
    const parsed = parseSettings(text)

    if (parsed.error) {
      setStatus(`Not applied — ${parsed.error}`, 'err')
      return
    }

    deps.apply(parsed.values)
    appliedText = text
    appliedValues = snapshot(deps.get)

    const notes: string[] = []
    if (parsed.invalid.length) {
      notes.push(
        `${parsed.invalid.length} value${parsed.invalid.length === 1 ? '' : 's'} ignored (${parsed.invalid
          .slice(0, 2)
          .map((invalidItem) => `${invalidItem.id} ${invalidItem.reason}`)
          .join('; ')}${parsed.invalid.length > 2 ? '; …' : ''})`,
      )
    }
    if (parsed.unknown.length) {
      notes.push(
        `${parsed.unknown.length} unknown key${parsed.unknown.length === 1 ? '' : 's'} (${parsed.unknown
          .slice(0, 2)
          .join(', ')}${parsed.unknown.length > 2 ? ', …' : ''})`,
      )
    }
    setStatus(notes.length ? `Applied — ${notes.join(' · ')}` : 'Applied', notes.length ? 'warn' : 'ok')
  }

  function write(text: string): void {
    const textModel = model
    if (!textModel || textModel.getValue() === text) return
    writing = true
    textModel.pushEditOperations(null, [{ range: textModel.getFullModelRange(), text }], () => null)
    writing = false
  }

  function setStatus(message: string, kind: 'ok' | 'warn' | 'err' | 'none' = 'none'): void {
    status.textContent = message
    status.classList.toggle('is-ok', kind === 'ok')
    status.classList.toggle('is-warn', kind === 'warn')
    status.classList.toggle('is-err', kind === 'err')
  }
  return {
    get isOpen() {
      return !root.classList.contains('is-hidden')
    },
    open,
    close,
    externalChange,
  }
}
