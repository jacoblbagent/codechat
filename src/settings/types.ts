import type { ReasoningEffort } from '../ollama'


export type Scope = 'vscode' | 'app'

export interface SelectOption {
  value: string
  label: string
}

export interface SettingDef {
  id: string
  label: string
  description: string
  type: 'boolean' | 'number' | 'select' | 'text' | 'password' | 'info'
  default: string | number | boolean
  options?: SelectOption[]
  min?: number
  max?: number
  step?: number
  placeholder?: string
  monaco?: string
  ui?: 'theme' | 'sidebarWidth' | 'chatWidth'
  allowCustom?: boolean
  optionsSource?: 'ollama-models'
  clearable?: boolean
  wide?: boolean
}

export interface SettingGroup {
  id: string
  label: string
  scope: Scope
  settings: SettingDef[]
}

export interface ParseResult {
  values: Record<string, unknown>
  unknown: string[]
  invalid: { id: string; reason: string }[]
  error?: string
}

export interface SettingsJsonDeps {
  get: (setting: SettingDef) => unknown
  apply: (values: Record<string, unknown>) => void
}

export interface SettingsUiDeps {
  get: (setting: SettingDef) => unknown
  isModified: (setting: SettingDef) => boolean
  set: (setting: SettingDef, value: unknown) => void
  reset: (setting: SettingDef) => void
  liveSelect?: (setting: SettingDef, host: HTMLElement, label: HTMLLabelElement) => () => void
  liveInfo?: (setting: SettingDef, host: HTMLElement, label: HTMLLabelElement) => () => void
}

export interface Settings {
  model: string
  reasoning: ReasoningEffort
  core: Record<string, unknown>
}
