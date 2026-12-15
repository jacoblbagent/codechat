export type ToastKind = 'ok' | 'err' | 'info'

export interface ToastAction {
  label: string
  onClick: () => void
}

export type MenuEntry =
  | { sep: true }
  | {
    sep?: false
    label: string
    shortcut?: string
    title?: string
    disabled?: boolean
    run: () => void
  }
