/**
 * The local Ollama model catalogue.
 *
 * `GET /api/tags` on the local daemon lists the models pulled on this machine.
 * The list is small and local, so there is nothing to project heavily — we keep
 * the id and the context length and show everything.
 */

import { OLLAMA_BASE } from './ollama'

export interface OllamaModel {
  /** The value actually sent as `model`, e.g. `qwen3.6-27b:latest-ctx81920`. */
  id: string
  /** Display name — Ollama's model tag is already the human name. */
  name: string
  /** Context window in tokens, or 0 when unknown. */
  context: number
  /** On-disk size in bytes, or 0 when unknown. */
  size: number
  /** Unix seconds, used to sort newest-first. */
  created: number
  /** Parameter size label as reported by Ollama, e.g. `27.8B`. */
  parameterSize: string
  /** Quantisation level, e.g. `Q4_K_M`. */
  quantization: string
}

const CACHE_KEY = 'codechat.ollama.models.v1'
const RECENT_KEY = 'codechat.models.recent.v1'
const RECENT_MAX = 6
/** A few minutes: the catalogue only changes when the user pulls a model. */
const TTL_MS = 5 * 60 * 1000

/** No fallback catalogue: the daemon either answers or it doesn't. */
export const FALLBACK_MODELS: OllamaModel[] = []

/** Short badge text for the panel header. */
export function shortModelName(id: string): string {
  return id
}

/* ── cache ──────────────────────────────────────────────────── */

interface Cache {
  ts: number
  models: OllamaModel[]
}

function readCache(): Cache | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Cache
    if (!Array.isArray(parsed?.models) || !parsed.models.length) return null
    return parsed
  } catch {
    return null
  }
}

function writeCache(models: OllamaModel[]): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), models }))
  } catch {
    /* private mode / quota — the in-memory copy still serves this session */
  }
}

/** Whatever we can serve right now without touching the daemon. */
export function cachedModels(): OllamaModel[] | null {
  return readCache()?.models ?? null
}

/* ── fetch ──────────────────────────────────────────────────── */

interface WireModel {
  name?: unknown
  modified_at?: unknown
  size?: unknown
  details?: {
    context_length?: unknown
    parameter_size?: unknown
    quantization_level?: unknown
  }
}

function project(raw: WireModel[]): OllamaModel[] {
  const out: OllamaModel[] = []
  for (const m of raw) {
    if (typeof m?.name !== 'string' || !m.name) continue
    const ctx = Number(m.details?.context_length)
    out.push({
      id: m.name,
      name: m.name,
      context: Number.isFinite(ctx) && ctx > 0 ? ctx : 0,
      size: Number(m.size) || 0,
      created: Math.floor(Date.parse(String(m.modified_at ?? '')) / 1000) || 0,
      parameterSize: typeof m.details?.parameter_size === 'string' ? m.details.parameter_size : '',
      quantization: typeof m.details?.quantization_level === 'string' ? m.details.quantization_level : '',
    })
  }
  // Newest first — what was pulled recently is what is likely wanted.
  out.sort((a, b) => b.created - a.created || a.id.localeCompare(b.id))
  return out
}

/**
 * Raised when the daemon is unreachable or empty. Plain function + mark so
 * `catch` blocks can tell a catalogue error from a transport failure.
 */
export function modelsError(message: string): Error {
  const err = new Error(message)
  err.name = 'ModelsError'
  return err
}

export function isModelsError(err: unknown): err is Error {
  return err instanceof Error && err.name === 'ModelsError'
}

/**
 * Load the catalogue. Resolves from cache when it is fresh, otherwise queries
 * the daemon. A failed fetch with a stale cache resolves with the stale list
 * rather than throwing.
 */
export async function loadModels(force = false): Promise<OllamaModel[]> {
  const cache = readCache()
  if (!force && cache && Date.now() - cache.ts < TTL_MS) return cache.models

  try {
    const res = await fetch(`${OLLAMA_BASE}/api/tags`, { headers: { Accept: 'application/json' } })
    if (!res.ok) throw modelsError(`Ollama returned ${res.status}`)
    const body = (await res.json()) as { models?: WireModel[] }
    const models = project(Array.isArray(body?.models) ? body.models : [])
    if (!models.length) throw modelsError('Ollama has no models pulled yet — try `ollama pull <name>`')
    writeCache(models)
    return models
  } catch (err) {
    if (cache) return cache.models
    if (isModelsError(err)) throw err
    throw modelsError(`Could not reach Ollama at ${OLLAMA_BASE}`)
  }
}

/* ── recents ────────────────────────────────────────────────── */

export function recentModels(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

export function rememberModel(id: string): void {
  const next = [id, ...recentModels().filter((v) => v !== id)].slice(0, RECENT_MAX)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
    /* private mode */
  }
}

/* ── search ─────────────────────────────────────────────────── */

export interface ModelFilter {
  query?: string
}

/**
 * Rank matches: exact id, then id-starts-with, then anything else that
 * matches — so typing `qwen` puts the Qwen models on top.
 */
export function searchModels(
  models: OllamaModel[],
  { query = '' }: ModelFilter = {},
): OllamaModel[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const hits: { model: OllamaModel; rank: number }[] = []

  for (const model of models) {
    const id = model.id.toLowerCase()
    let rank = 3
    if (terms.every((t) => id.includes(t))) {
      const q = terms.join(' ')
      if (id === q) rank = 0
      else if (terms.every((t) => id.startsWith(t)) || id.startsWith(q)) rank = 1
      hits.push({ model, rank })
    }
  }

  hits.sort((a, b) => a.rank - b.rank)
  return hits.map((h) => h.model)
}

/* ── display helpers ────────────────────────────────────────── */

/** `262144` -> `262k`, `1_000_000` -> `1M`. */
export function formatContext(tokens: number): string {
  if (!tokens) return ''
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`
  return String(tokens)
}

/** `17.4 GB` for the on-disk size. */
export function formatSize(bytes: number): string {
  if (!bytes) return ''
  const gb = bytes / 1e9
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`
}

/** The family half is gone — Ollama ids have no vendor prefix; keep as-is. */
export function vendorOf(id: string): string {
  return id.split(':')[0] ?? id
}
