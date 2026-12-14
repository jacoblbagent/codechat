import type { OllamaModel } from './types'

const ENV_BASE = (import.meta.env.VITE_OLLAMA_URL as string | undefined)?.replace(/\/+$/, '')
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
const isLoopback =
  typeof window !== 'undefined' && window.location && LOOPBACK.has(window.location.hostname)

export const OLLAMA_BASE = ENV_BASE ?? (isLoopback || typeof window === 'undefined' ? 'http://localhost:11434' : '/ollama')

export const DEFAULT_MODEL = 'qwen3.6-27b:latest-ctx81920'

export const CACHE_KEY = 'codechat.ollama.models.v1'
export const RECENT_KEY = 'codechat.models.recent.v1'
export const RECENT_MAX = 6
export const TTL_MS = 5 * 60 * 1000

export const FALLBACK_MODELS: OllamaModel[] = []

export const RENDER_CAP = 150
