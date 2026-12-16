import { SESSIONS_KEY, SESSION_LIMIT, TURNS_KEPT } from './constants'
import { turnText } from './helpers'
import type { StoredState, StoredSession, ChatSession, SessionPersistenceDeps } from './types'

export function storedOf(session: ChatSession): Omit<StoredSession, 'updatedAt'> {
  return {
    id: session.id,
    title: session.title,
    draft: session.draft,
    ...(session.tabPinned ? { tabPinned: true } : {}),
    pinned: session.pinned,
    images: session.images.length ? session.images : undefined,
    ...(session.changedFiles.size ? { changedFiles: Object.fromEntries(session.changedFiles) } : {}),
    turns: session.turns
      .filter((turn) => turnText(turn).trim() || (turn.images?.length ?? 0) > 0 || (turn.attachments?.length ?? 0) > 0)
      .slice(-TURNS_KEPT)
      .map((turn) => {
        const base = {
          role: turn.role,
          ...(turn.images?.length ? { images: turn.images } : {}),
          ...(turn.attachments?.length ? { attachments: turn.attachments } : {}),
          ...(turn.reasoning ? { reasoning: turn.reasoning } : {}),
          ...(turn.thinkStart !== undefined ? { thinkStart: turn.thinkStart } : {}),
          ...(turn.thinkEnd !== undefined ? { thinkEnd: turn.thinkEnd } : {}),
          ...(turn.thinkOpen !== undefined ? { thinkOpen: turn.thinkOpen } : {}),
        }
        if (turn.role === 'user') {
          return { ...base, content: turn.content ?? '' }
        }
        return {
          ...base,
          segments: (turn.segments ?? []).map((seg) =>
            seg.type === 'text'
              ? { type: 'text' as const, text: seg.text }
              : {
                  type: 'toolCalls' as const,
                  calls: seg.calls.map((call) => ({
                    name: call.name,
                    args: call.args,
                    ...(call.ok !== undefined ? { ok: call.ok } : {}),
                    ...(call.output !== undefined ? { output: call.output } : {}),
                  })),
                },
          ),
        }
      }),
  }
}

export function readLocalState(): StoredState | null {
  try {
    const rawJson = localStorage.getItem(SESSIONS_KEY)
    if (!rawJson) return null
    const parsed = JSON.parse(rawJson) as StoredState
    return parsed && Array.isArray(parsed.sessions) ? parsed : null
  } catch {
    return null
  }
}

function storedPinCount(stored: StoredSession): number {
  if (Array.isArray(stored.pinned)) return stored.pinned.length
  return stored.pinned ? 1 : 0
}

function withoutPristine(state: StoredState): StoredState {
  const sessions = state.sessions.filter(
    (stored) => stored.turns.length > 0 || stored.draft.trim() !== '' || (stored.images?.length ?? 0) > 0 || storedPinCount(stored) > 0 || Object.keys(stored.changedFiles ?? {}).length > 0 || !/^New chat/.test(stored.title),
  )
  if (sessions.length === state.sessions.length) return state
  const activeId = sessions.some((stored) => stored.id === state.activeId) ? state.activeId : sessions[0]?.id ?? ''
  return { ...state, sessions, activeId }
}

function mergeStoredStates(local: StoredState | null, remote: StoredState | null): StoredState | null {
  if (!local) return remote
  if (!remote) return local
  const byId = new Map<string, StoredSession>()
  const order: string[] = []
  for (const stored of local.sessions) {
    byId.set(stored.id, stored)
    order.push(stored.id)
  }
  for (const stored of remote.sessions) {
    const prev = byId.get(stored.id)
    if (!prev) {
      byId.set(stored.id, stored)
      order.push(stored.id)
    } else if ((stored.updatedAt ?? 0) > (prev.updatedAt ?? 0)) {
      byId.set(stored.id, stored)
    }
  }
  let sessions = order.map((sessionId) => byId.get(sessionId)!)
  if (sessions.length > SESSION_LIMIT) {
    const keep = new Set(
      [...sessions]
        .sort((leftSession, rightSession) => (rightSession.updatedAt ?? 0) - (leftSession.updatedAt ?? 0))
        .slice(0, SESSION_LIMIT)
        .map((stored) => stored.id),
    )
    sessions = sessions.filter((stored) => keep.has(stored.id))
  }
  const pickActive = (pref: string | undefined): string =>
    pref && sessions.some((stored) => stored.id === pref) ? pref : ''
  const activeId = pickActive(local.activeId) || pickActive(remote.activeId) || sessions[0]?.id || ''
  return { activeId, seq: Math.max(local.seq || 0, remote.seq || 0, sessions.length), sessions }
}

export function createSessionPersistence(deps: SessionPersistenceDeps) {
  let saveTimer: number | null = null

  function snapshotState(): StoredState {
    const sessions = deps.list().slice(-SESSION_LIMIT).map((session) => {
      const stored = storedOf(session)
      const signature = JSON.stringify(stored)
      if (session.sig !== signature) {
        session.sig = signature
        session.updatedAt = Date.now()
      }
      return { ...stored, updatedAt: session.updatedAt ?? 0 }
    })
    return { activeId: deps.activeId(), seq: deps.seq(), sessions }
  }

  async function syncFromBridge(): Promise<void> {
    if (!import.meta.env.DEV || deps.streaming()) return
    let remote: StoredState | null = null
    try {
      const bridge = await (import.meta.env.DEV ? import('../host/bridge/session-sync') : null)
      if (!bridge) return
      remote = (await bridge.readRemoteSessions()) as StoredState | null
    } catch {
      return
    }
    if (!remote || !Array.isArray(remote.sessions)) return
    const merged = mergeStoredStates(withoutPristine(snapshotState()), remote)
    if (!merged) return
    const sessions = deps.list()
    const same =
      merged.sessions.length === sessions.length &&
      merged.sessions.every((mergedSession, index) => mergedSession.id === sessions[index]?.id && mergedSession.updatedAt === sessions[index]?.updatedAt)
    if (same) return
    deps.adopt(merged)
  }

  function persist(): void {
    if (saveTimer !== null) return
    saveTimer = window.setTimeout(() => {
      saveTimer = null
      writeSessions()
    }, 400)
  }

  function writeSessions(): void {
    let state: StoredState = snapshotState()
    if (import.meta.env.DEV) void pushToBridge(state)
    try {
      localStorage.setItem(SESSIONS_KEY, JSON.stringify(state))
    } catch {
      state = {
        ...state,
        sessions: state.sessions.map((stored) => ({
          ...stored,
          images: undefined,
          turns: stored.turns.map((turn) => ({ ...turn, images: undefined })),
        })),
      }
      try {
        localStorage.setItem(SESSIONS_KEY, JSON.stringify(state))
      } catch {
        try {
          state = { ...state, sessions: state.sessions.filter((stored) => stored.id === deps.activeId()) }
          localStorage.setItem(SESSIONS_KEY, JSON.stringify(state))
        } catch {
        }
      }
    }
  }

  async function pushToBridge(state: StoredState): Promise<void> {
    try {
      const bridge = await (import.meta.env.DEV ? import('../host/bridge/session-sync') : null)
      if (!bridge) return
      const remote = (await bridge.readRemoteSessions()) as StoredState | null
      const merged = mergeStoredStates(withoutPristine(state), remote) ?? state
      await bridge.writeRemoteSessions(merged)
    } catch {
    }
  }

  return { snapshotState, syncFromBridge, persist }
}
