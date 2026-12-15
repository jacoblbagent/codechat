import type { ReasoningEffort } from '../ollama'

export const SETTINGS_KEY = 'codechat.settings.v1'
export const UI_KEY = 'codechat.ui.v1'

export const REASONING_LEVELS: ReasoningEffort[] = ['off', 'low', 'medium', 'high']


export const FONT_STACK =
  "'SF Mono', 'Cascadia Code', 'JetBrains Mono', Menlo, Consolas, monospace"

export const SCOPE_HEAD: Record<string, { title: string; note: string }> = {
  vscode: {
    title: 'VS Code core settings',
    note: 'Editor, workbench and file settings, using the same names VS Code uses.',
  },
  app: {
    title: 'CodeChat',
    note: 'Settings this app adds on top of VS Code.',
  },
}

export const CUSTOM = '__custom__'

export const APPLY_DELAY = 350
export const MODEL_URI = 'inmemory://codechat/settings.json'
