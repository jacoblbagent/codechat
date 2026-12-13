/**
 * `.code-workspace` files — the durable record of a multi-root workspace.
 *
 * The format mirrors VS Code's own workspace file:
 *
 *   {
 *     "folders": [{ "path": "vscode" }, ...],
 *     "extensions": { "recommendations": [] },
 *     "settings": { ... }   // non-default settings, like settings.json
 *   }
 *
 * The paths inside folders are written as recorded by the app: the absolute
 * host path when the folder came through the dev-server bridge, otherwise the
 * folder's own name (the only thing a browser-picker handle can honestly tell
 * us). On load, an absolute path is re-opened by the bridge; a bare name is
 * re-resolved with the directory picker, because the browser can't reopen a
 * directory by name.
 */

export interface WorkspaceFileFolder {
  path: string
}

export interface WorkspaceFile {
  folders: WorkspaceFileFolder[]
  /** Extension recommendations — CodeChat has no extension store, so this is honestly empty. */
  extensions?: { recommendations?: string[] }
  settings?: Record<string, unknown>
}

/** Serialize a workspace to `.code-workspace` JSON text. */
export function serializeWorkspaceFile(
  folders: Array<{ path: string }>,
  settings: Record<string, unknown>,
): string {
  const doc: WorkspaceFile = {
    folders,
    extensions: { recommendations: [] },
    settings,
  }
  return `${JSON.stringify(doc, null, 2)}\n`
}

/**
 * Parse a `.code-workspace` file. Returns the folders, or null and sets `error`
 * when the file can't be read at all — the caller reports the message and
 * leaves the workspace alone. Tolerant by design: an unknown top-level key or
 * a malformed setting is ignored rather than fatal.
 */
export function parseWorkspaceFile(text: string): {
  folders: string[]
  settings: Record<string, unknown> | null
  error?: string
} {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    return { folders: [], settings: null, error: (err as Error).message }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { folders: [], settings: null, error: 'the file must be a JSON object' }
  }
  const doc = raw as Record<string, unknown>

  const folders: string[] = []
  if (Array.isArray(doc.folders)) {
    for (const entry of doc.folders) {
      if (!entry || typeof entry !== 'object') continue
      const path = (entry as Record<string, unknown>).path
      if (typeof path === 'string' && path.trim()) folders.push(path.trim())
    }
  }

  let settings: Record<string, unknown> | null = null
  if (doc.settings && typeof doc.settings === 'object' && !Array.isArray(doc.settings)) {
    settings = {}
    for (const [key, value] of Object.entries(doc.settings as Record<string, unknown>)) {
      // Only scalar settings are carried into the app — objects/arrays are
      // ignored rather than re-applied.
      if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
        settings[key] = value
      }
    }
  }

  if (!folders.length) {
    return { folders: [], settings: null, error: 'the file lists no folders' }
  }
  return { folders, settings }
}
