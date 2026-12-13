import { SESSIONS_KEY, SESSION_LIMIT, TURNS_KEPT } from './constants'
import { turnText } from './helpers'
import type { StoredState, StoredSession, ChatSession } from './types'


/** The stored form of a session — the single serialization both the
 *  localStorage write and the host-file sync go through. */
export function storedOf(s: ChatSession): Omit<StoredSession, 'updatedAt'> {
  return {
    id: s.id,
    title: s.title,
    draft: s.draft,
    pinned: s.pinned,
    images: s.images.length ? s.images : undefined,
    turns: s.turns
      .filter((t) => turnText(t).trim() || (t.images?.length ?? 0) > 0 || !!t.attachment)
      .slice(-TURNS_KEPT)
      .map((t) => {
        const base = {
          role: t.role,
          ...(t.images?.length ? { images: t.images } : {}),
          ...(t.attachment ? { attachment: t.attachment } : {}),
          ...(t.reasoning ? { reasoning: t.reasoning } : {}),
          ...(t.thinkStart !== undefined ? { thinkStart: t.thinkStart } : {}),
          ...(t.thinkEnd !== undefined ? { thinkEnd: t.thinkEnd } : {}),
          ...(t.thinkOpen !== undefined ? { thinkOpen: t.thinkOpen } : {}),
        }
        if (t.role === 'user') {
          return { ...base, content: t.content ?? '' }
        }
        return {
          ...base,
          segments: (t.segments ?? []).map((seg) =>
            seg.type === 'text'
              ? { type: 'text' as const, text: seg.text }
              : {
                  type: 'toolCalls' as const,
                  calls: seg.calls.map((c) => ({
                    name: c.name,
                    args: c.args,
                    ...(c.ok !== undefined ? { ok: c.ok } : {}),
                    ...(c.output !== undefined ? { output: c.output } : {}),
                  })),
                },
          ),
        }
      }),
  }
}

export function readLocalState(): StoredState | null {
  try {
    const raw = localStorage.getItem(SESSIONS_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as StoredState
    return parsed && Array.isArray(parsed.sessions) ? parsed : null
  } catch {
    return null
  }
}

/** Drop pristine auto-created tabs (no turns, no draft) so a fresh window
 *  does not seed the shared file — or the merge — with empty chats. */
export function withoutPristine(state: StoredState): StoredState {
  const sessions = state.sessions.filter(
    (s) => s.turns.length > 0 || s.draft.trim() !== '' || (s.images?.length ?? 0) > 0 || !/^New chat/.test(s.title),
  )
  if (sessions.length === state.sessions.length) return state
  const activeId = sessions.some((s) => s.id === state.activeId) ? state.activeId : sessions[0]?.id ?? ''
  return { ...state, sessions, activeId }
}

/** Union by session id; on a clash the side with the newer updatedAt wins.
 *  Local order is kept, remote-only sessions appended in remote order. */
export function mergeStoredStates(a: StoredState | null, b: StoredState | null): StoredState | null {
  if (!a) return b
  if (!b) return a
  const byId = new Map<string, StoredSession>()
  const order: string[] = []
  for (const s of a.sessions) {
    byId.set(s.id, s)
    order.push(s.id)
  }
  for (const s of b.sessions) {
    const prev = byId.get(s.id)
    if (!prev) {
      byId.set(s.id, s)
      order.push(s.id)
    } else if ((s.updatedAt ?? 0) > (prev.updatedAt ?? 0)) {
      byId.set(s.id, s)
    }
  }
  let sessions = order.map((id) => byId.get(id)!)
  if (sessions.length > SESSION_LIMIT) {
    const keep = new Set(
      [...sessions]
        .sort((x, y) => (y.updatedAt ?? 0) - (x.updatedAt ?? 0))
        .slice(0, SESSION_LIMIT)
        .map((s) => s.id),
    )
    sessions = sessions.filter((s) => keep.has(s.id))
  }
  const pickActive = (pref: string | undefined): string =>
    pref && sessions.some((s) => s.id === pref) ? pref : ''
  const activeId = pickActive(a.activeId) || pickActive(b.activeId) || sessions[0]?.id || ''
  return { activeId, seq: Math.max(a.seq || 0, b.seq || 0, sessions.length), sessions }
}

export interface SessionPersistenceDeps {
  list(): ChatSession[]
  activeId(): string
  seq(): number
  /** Adopt a merged state: rebuild sessions, fix the active tab, re-render if attached. */
  adopt(merged: StoredState): void
  /** True while any session is streaming — a sync must not rebuild the DOM mid-stream. */
  streaming(): boolean
}

/** Session persistence: the debounced localStorage write, the host-file
 *  bridge sync, and the merge logic between them. */
export function createSessionPersistence(deps: SessionPersistenceDeps) {
  let saveTimer: number | null = null

  /** Serialize the live sessions, stamping updatedAt only where content changed. */
  function snapshotState(): StoredState {
    const sessions = deps.list().slice(-SESSION_LIMIT).map((s) => {
      const stored = storedOf(s)
      const sig = JSON.stringify(stored)
      if (s.sig !== sig) {
        s.sig = sig
        s.updatedAt = Date.now()
      }
      return { ...stored, updatedAt: s.updatedAt ?? 0 }
    })
    return { activeId: deps.activeId(), seq: deps.seq(), sessions }
  }

  /** Merge the shared file into what we hold; adopt the result. */
  async function syncFromBridge(): Promise<void> {
    if (!import.meta.env.DEV || deps.streaming()) return
    let remote: StoredState | null = null
    try {
      const bridge = await (import.meta.env.DEV ? import('../host/session-sync') : null)
      if (!bridge) return
      remote = (await bridge.readRemoteSessions()) as StoredState | null
    } catch {
      return // bridge absent or unreadable — localStorage stands alone
    }
    if (!remote || !Array.isArray(remote.sessions)) return
    const merged = mergeStoredStates(withoutPristine(snapshotState()), remote)
    if (!merged) return
    const sessions = deps.list()
    const same =
      merged.sessions.length === sessions.length &&
      merged.sessions.every((m, i) => m.id === sessions[i]?.id && m.updatedAt === sessions[i]?.updatedAt)
    if (same) return
    deps.adopt(merged)
  }

  /** Debounced — sending a message and switching tabs both land here. */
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
      // Over quota: strip image attachments (they are the bulkiest part) and
      // retry with text only before giving up on the whole blob.
      state = {
        ...state,
        sessions: state.sessions.map((s) => ({
          ...s,
          images: undefined,
          turns: s.turns.map((t) => ({ ...t, images: undefined })),
        })),
      }
      try {
        localStorage.setItem(SESSIONS_KEY, JSON.stringify(state))
      } catch {
        // Still over quota: keep the conversation in use rather than none of them.
        try {
          state = { ...state, sessions: state.sessions.filter((s) => s.id === deps.activeId()) }
          localStorage.setItem(SESSIONS_KEY, JSON.stringify(state))
        } catch {
          /* private mode — sessions live for this tab only */
        }
      }
    }
  }

  /** Merge with the shared file before writing it, so the union survives
   *  whichever origin wrote last. Local UI keeps what it has; the file gets
   *  the union, and the next boot (or another origin) picks up the rest. */
  async function pushToBridge(state: StoredState): Promise<void> {
    try {
      const bridge = await (import.meta.env.DEV ? import('../host/session-sync') : null)
      if (!bridge) return
      const remote = (await bridge.readRemoteSessions()) as StoredState | null
      const merged = mergeStoredStates(withoutPristine(state), remote) ?? state
      await bridge.writeRemoteSessions(merged)
    } catch {
      /* bridge absent or unwritable — localStorage copy stands alone */
    }
  }

  return { snapshotState, syncFromBridge, persist }
}
