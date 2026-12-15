import type { ThemeName } from '../monaco'

export const THEME_TOGGLE_CHORD = 'Ctrl+Alt+T'

export const THEME_TITLE: Record<ThemeName, string> = {
  dark: `Switch to light theme (${THEME_TOGGLE_CHORD})`,
  light: `Switch to dark theme (${THEME_TOGGLE_CHORD})`,
}


export const SIDEBAR_MIN_W = 160
export const SIDEBAR_MAX_W = 500
export const SIDEBAR_CLOSE_W = 110

export const CHAT_MIN_W = 280
export const CHAT_MAX_W = 760
export const CHAT_CLOSE_W = 200

export const ACTIVITY_BAR_W = 48

export const NARROW_QUERY = '(max-width: 900px)'
