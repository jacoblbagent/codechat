/**
 * `settings.json` — the settings catalogue as text, with both directions live.
 *
 * The document is flat and uses each setting's real id (`"editor.fontSize"`),
 * which is the same id the settings page and `localStorage` use, so there is
 * exactly one name for every setting.
 *
 * Two behaviours are worth stating because they are easy to get wrong:
 *
 *  - A key that is *absent* from an applied document goes back to its default,
 *    the way deleting a line in VS Code's settings.json does. That only happens
 *    once the text parses — a syntax error applies nothing at all.
 *  - When a setting changes elsewhere, the file is **patched key by key** rather
 *    than re-serialised, so a user's own ordering, indentation and blank lines
 *    survive. It falls back to a full rewrite if a key cannot be patched.
 */

import { editorOptions, monaco } from '../monaco/monaco'
import { ALL_SETTINGS, type SettingDef } from './settings'

/** Every setting the document carries. A read-only `info` row is not a setting. */
export const JSON_SETTINGS: SettingDef[] = ALL_SETTINGS.filter((d) => d.type !== 'info')

export interface ParseResult {
  values: Record<string, unknown>
  /** Keys that are not settings at all. */
  unknown: string[]
  /** Keys whose value does not fit the setting's type. */
  invalid: { id: string; reason: string }[]
  /** Set when the document is not JSON; nothing is applied in that case. */
  error?: string
}

/** Every value is a primitive, so a value's JSON text is one line. */
export function serializeSettings(get: (def: SettingDef) => unknown): string {
  const out: Record<string, unknown> = {}
  for (const def of JSON_SETTINGS) out[def.id] = get(def)
  return `${JSON.stringify(out, null, 2)}\n`
}

/** `{ 'editor.fontSize': '13' }` — cheap comparison between two states. */
function snapshot(get: (def: SettingDef) => unknown): Record<string, string> {
  const out: Record<string, string> = {}
  for (const def of JSON_SETTINGS) out[def.id] = JSON.stringify(get(def))
  return out
}

function describe(def: SettingDef, value: unknown): string | null {
  switch (def.type) {
    case 'boolean':
      return typeof value === 'boolean' ? null : 'needs true or false'
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'needs a number'
      if (def.min !== undefined && value < def.min) return `must be at least ${def.min}`
      if (def.max !== undefined && value > def.max) return `must be at most ${def.max}`
      return null
    }
    case 'select': {
      if (typeof value !== 'string') return 'needs a string'
      const options = def.options ?? []
      // A select with no fixed options takes whatever the live source offers.
      if (!options.length || def.allowCustom) return null
      return options.some((o) => o.value === value)
        ? null
        : `must be one of ${options.map((o) => o.value).join(', ')}`
    }
    default:
      return typeof value === 'string' ? null : 'needs a string'
  }
}

export function parseSettings(text: string): ParseResult {
  const result: ParseResult = { values: {}, unknown: [], invalid: [] }

  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    result.error = (err as Error).message
    return result
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    result.error = 'the document must be an object of settings'
    return result
  }

  const known = new Map(JSON_SETTINGS.map((def) => [def.id, def]))
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    const def = known.get(id)
    if (!def) {
      result.unknown.push(id)
      continue
    }
    const reason = describe(def, value)
    if (reason) result.invalid.push({ id, reason })
    else result.values[id] = value
  }
  return result
}

/**
 * Replace one key's value in place, leaving the rest of the document — its
 * order, indentation and blank lines — exactly as the user typed it. Returns
 * null when the key is not there in a shape we can patch.
 */
export function patchValue(text: string, id: string, valueText: string): string | null {
  const key = JSON.stringify(id)
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^(\\s*)(${escaped})(\\s*:\\s*)([^\\n]*?)(,?)(\\s*)$`, 'm')
  const match = re.exec(text)
  if (!match) return null
  const line = `${match[1]}${match[2]}${match[3]}${valueText}${match[5]}${match[6]}`
  return text.slice(0, match.index) + line + text.slice(match.index + match[0].length)
}

export interface SettingsJsonDeps {
  get: (def: SettingDef) => unknown
  /** Apply a whole document: present keys are set, absent keys revert. */
  apply: (values: Record<string, unknown>) => void
}

/** Debounce between a keystroke and applying the document. */
const APPLY_DELAY = 350
const MODEL_URI = 'inmemory://codechat/settings.json'

export function createSettingsJsonView(deps: SettingsJsonDeps) {
  const root = document.getElementById('settings-json') as HTMLElement
  const host = document.getElementById('sj-host') as HTMLElement
  const status = document.getElementById('sj-status') as HTMLElement
  let editor: monaco.editor.IStandaloneCodeEditor | null = null
  let model: monaco.editor.ITextModel | null = null
  /** True while the app is the one writing, so the change handler stays quiet. */
  let writing = false
  /** The text as last applied — the reference for "does the user have edits?". */
  let appliedText = ''
  let appliedValues: Record<string, string> = {}
  let timer: number | null = null

  function open(): void {
    mount()
    root.classList.remove('is-hidden')
    // Always reopen on what is actually stored: other surfaces may have moved on
    // while this was hidden, and there is nothing worth preserving in stale text.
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

  /** A setting changed somewhere else — patch this file to match. */
  function externalChange(): void {
    if (!model) return
    const now = snapshot(deps.get)
    const changed = JSON_SETTINGS
      .map((def) => def.id)
      .filter((id) => now[id] !== appliedValues[id])
    if (!changed.length) return

    if ((model.getValue() ?? '') !== appliedText) {
      // The user's text does not match what was last applied, so they are
      // mid-edit (or fixing an error). Do not overwrite their work.
      setStatus('This file has edits that have not been applied', 'warn')
      return
    }

    let text = appliedText
    let patched = true
    for (const id of changed) {
      const next = patchValue(text, id, now[id])
      if (next === null) {
        patched = false
        break
      }
      text = next
    }
    if (!patched) text = serializeSettings(deps.get)

    write(text)
    appliedText = model?.getValue() ?? ''
    appliedValues = now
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
    const m = model
    if (!m) return
    const text = m.getValue()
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
          .map((i) => `${i.id} ${i.reason}`)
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

  /** Write text in without treating it as a user edit, and keep undo usable. */
  function write(text: string): void {
    const m = model
    if (!m || m.getValue() === text) return
    writing = true
    m.pushEditOperations(null, [{ range: m.getFullModelRange(), text }], () => null)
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
