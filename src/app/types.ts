export interface RelaunchState {
  hostPath: string | null
  tabs?: string[]
  active?: string | null
}

export type ShellBridge = {
  status(): Promise<{ outdated: boolean; builtAt: number | null }>
  rebuild(): Promise<{ ok: boolean; error?: string }>
  relaunch(): Promise<{ ok: boolean }>
  restoreState?(): Promise<RelaunchState | null>
  minimize?(): void
  toggleMaximize?(): void
  close?(): void
  newWindow?(): void
}
