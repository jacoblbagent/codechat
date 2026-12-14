
import type { WorkspaceFile } from './types'

export function serializeWorkspaceFile(
  folders: Array<{ path: string }>,
  settings: Record<string, unknown>,
): string {
  const workspaceDocument: WorkspaceFile = {
    folders,
    extensions: { recommendations: [] },
    settings,
  }
  return `${JSON.stringify(workspaceDocument, null, 2)}\n`
}

export function parseWorkspaceFile(text: string): {
  folders: string[]
  settings: Record<string, unknown> | null
  error?: string
} {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    return { folders: [], settings: null, error: (err as Error).message }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { folders: [], settings: null, error: 'the file must be a JSON object' }
  }
  const workspaceDocument = parsed as Record<string, unknown>

  const folders: string[] = []
  if (Array.isArray(workspaceDocument.folders)) {
    for (const entry of workspaceDocument.folders) {
      if (!entry || typeof entry !== 'object') continue
      const path = (entry as Record<string, unknown>).path
      if (typeof path === 'string' && path.trim()) folders.push(path.trim())
    }
  }

  let settings: Record<string, unknown> | null = null
  if (workspaceDocument.settings && typeof workspaceDocument.settings === 'object' && !Array.isArray(workspaceDocument.settings)) {
    settings = {}
    for (const [settingKey, value] of Object.entries(workspaceDocument.settings as Record<string, unknown>)) {
      if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
        settings[settingKey] = value
      }
    }
  }

  if (!folders.length) {
    return { folders: [], settings: null, error: 'the file lists no folders' }
  }
  return { folders, settings }
}
