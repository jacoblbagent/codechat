
import { OLLAMA_BASE } from './ollama'
import { CACHE_KEY, RECENT_KEY, RECENT_MAX, TTL_MS, FALLBACK_MODELS } from './constants'
import type { Cache, ModelFilter, OllamaModel, WireModel } from './types'
export { FALLBACK_MODELS }

export function shortModelName(modelId: string): string {
  return modelId
}

/* ── cache ──────────────────────────────────────────────────── */

function readCache(): Cache | null {
  try {
    const rawJson = localStorage.getItem(CACHE_KEY)
    if (!rawJson) return null
    const parsed = JSON.parse(rawJson) as Cache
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
  }
}

export function cachedModels(): OllamaModel[] | null {
  return readCache()?.models ?? null
}

/* ── fetch ──────────────────────────────────────────────────── */

function project(wireModels: WireModel[]): OllamaModel[] {
  const projectedModels: OllamaModel[] = []
  for (const model of wireModels) {
    if (typeof model?.name !== 'string' || !model.name) continue
    const contextLength = Number(model.details?.context_length)
    projectedModels.push({
      id: model.name,
      name: model.name,
      context: Number.isFinite(contextLength) && contextLength > 0 ? contextLength : 0,
      size: Number(model.size) || 0,
      created: Math.floor(Date.parse(String(model.modified_at ?? '')) / 1000) || 0,
      parameterSize: typeof model.details?.parameter_size === 'string' ? model.details.parameter_size : '',
      quantization: typeof model.details?.quantization_level === 'string' ? model.details.quantization_level : '',
    })
  }
  projectedModels.sort((first, second) => second.created - first.created || first.id.localeCompare(second.id))
  return projectedModels
}

function modelsError(message: string): Error {
  const err = new Error(message)
  err.name = 'ModelsError'
  return err
}

function isModelsError(err: unknown): err is Error {
  return err instanceof Error && err.name === 'ModelsError'
}

export async function loadModels(force = false): Promise<OllamaModel[]> {
  const cache = readCache()
  if (!force && cache && Date.now() - cache.ts < TTL_MS) return cache.models

  try {
    const response = await fetch(`${OLLAMA_BASE}/api/tags`, { headers: { Accept: 'application/json' } })
    if (!response.ok) throw modelsError(`Ollama returned ${response.status}`)
    const body = (await response.json()) as { models?: WireModel[] }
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
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export function rememberModel(modelId: string): void {
  const next = [modelId, ...recentModels().filter((item) => item !== modelId)].slice(0, RECENT_MAX)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
  }
}

/* ── search ─────────────────────────────────────────────────── */

export function searchModels(
  models: OllamaModel[],
  { query = '' }: ModelFilter = {},
): OllamaModel[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const hits: { model: OllamaModel; rank: number }[] = []

  for (const model of models) {
    const modelId = model.id.toLowerCase()
    let rank = 3
    if (terms.every((t) => modelId.includes(t))) {
      const joinedTerms = terms.join(' ')
      if (modelId === joinedTerms) rank = 0
      else if (terms.every((t) => modelId.startsWith(t)) || modelId.startsWith(joinedTerms)) rank = 1
      hits.push({ model, rank })
    }
  }

  hits.sort((first, second) => first.rank - second.rank)
  return hits.map((scoredHit) => scoredHit.model)
}

/* ── display helpers ────────────────────────────────────────── */

export function formatContext(tokens: number): string {
  if (!tokens) return ''
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`
  return String(tokens)
}

export function formatSize(bytes: number): string {
  if (!bytes) return ''
  const gigabytes = bytes / 1e9
  return gigabytes >= 1 ? `${gigabytes.toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`
}


/* ── loaded state + unload ─────────────────────────────────── */

export interface RunningModelInfo {
  name: string
  expiresAt: string
  sizeVram: number
}

export async function fetchLoadedModels(): Promise<RunningModelInfo[]> {
  try {
    const response = await fetch(`${OLLAMA_BASE}/api/ps`, { headers: { Accept: 'application/json' } })
    if (!response.ok) return []
    const body = (await response.json()) as { models?: Array<Record<string, unknown>> }
    const items: RunningModelInfo[] = []
    for (const model of Array.isArray(body?.models) ? body.models : []) {
      const name = typeof model?.name === 'string' && model.name ? model.name : typeof model?.model === 'string' ? model.model : ''
      if (!name) continue
      items.push({
        name,
        expiresAt: typeof model?.expires_at === 'string' ? model.expires_at : '',
        sizeVram: Number(model?.size_vram) || 0,
      })
    }
    return items
  } catch {
    return []
  }
}

export async function unloadModel(modelId: string): Promise<void> {
  const response = await fetch(`${OLLAMA_BASE}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: modelId, prompt: '', stream: false, keep_alive: 0 }),
  })
  if (!response.ok) {
    const bodyText = await response.text().catch(() => '')
    throw new Error(bodyText.slice(0, 200) || `Ollama returned ${response.status}`)
  }
}
