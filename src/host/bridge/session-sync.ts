import { hostReadSessions, hostWriteSessions } from './host-fs'

export async function readRemoteSessions(): Promise<unknown> {
  return hostReadSessions()
}

export async function writeRemoteSessions(state: unknown): Promise<void> {
  return hostWriteSessions(state)
}
