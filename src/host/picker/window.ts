import { hostRootOf } from '../bridge/host-fs'
import type { HostWorkspace } from '../bridge/types'

export function currentHostFolder(workspace: HostWorkspace): string {
  if (!import.meta.env.DEV) return ''
  const root = workspace.roots.find((workspaceRoot) => !!workspaceRoot.hostPath)
  return root?.hostPath ?? hostRootOf(workspace.rootHandle) ?? ''
}

export function updateWindowTitle(workspace: HostWorkspace): void {
  let display = workspace.displayName !== 'untitled' ? workspace.displayName : ''
  if (import.meta.env.DEV) {
    display = currentHostFolder(workspace) || display
  }
  document.title = display ? `CodeChat — ${display}` : 'CodeChat — Browser IDE'
}
