/**
 * Bridge to the host-side copy of the chat sessions, kept out of the static
 * bundle: `chat.ts` only ever reaches this module through a dynamic import
 * inside `import.meta.env.DEV`, so production builds drop it (and the host
 * bridge it wraps) entirely. Electron (mode=development) and the dev server
 * both keep it. See scripts/assert-static-clean.mjs.
 */
import { hostReadSessions, hostWriteSessions } from './host-fs'

/** The shared sessions file, or null when the bridge has none yet. */
export async function readRemoteSessions(): Promise<unknown> {
  return hostReadSessions()
}

export async function writeRemoteSessions(state: unknown): Promise<void> {
  return hostWriteSessions(state)
}
