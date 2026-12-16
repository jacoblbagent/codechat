import { escapeHtml } from '../lib/escape'
import { fileIcon } from '../monaco'
import { isDistPath } from '../workspace/workspace'
import type { QuickItem } from './types'

export interface QuickOpenDeps {
  workspace: { paths(): string[] }
  openFile: (path: string, line?: number) => void
}

let deps: QuickOpenDeps | null = null

const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T

const el = {
  root: byId('quick-open'),
  input: byId<HTMLInputElement>('quick-input'),
  list: byId('quick-list'),
  hiddenToggle: byId('quick-hidden-toggle'),
}

let quickItems: QuickItem[] = []
let quickSel = 0
let quickFiltered: QuickItem[] = []
let quickShowHidden = false
let overlayDownOnOverlay = false
let quickLine: number | null = null

// Splits a trailing `:<line>` (e.g. `src/chats/types.ts:68`) off the query so the
// path part can be fuzzy-scored on its own; the line rides along to openFile.
function parseLineSuffix(query: string): { pathQuery: string; line: number | null } {
  const match = /^(.*):(\d+)$/.exec(query.trim())
  if (!match || !match[1]) return { pathQuery: query, line: null }
  return { pathQuery: match[1], line: parseInt(match[2], 10) }
}

function isHiddenPath(path: string): boolean {
  return path.split('/').some((seg) => seg.startsWith('.') || seg === 'node_modules') || isDistPath(path)
}

function collectQuickItems(): QuickItem[] {
  return deps!.workspace.paths()
    .filter((path) => quickShowHidden || !isHiddenPath(path))
    .map((path) => {
      const parts = path.split('/')
      const label = parts.pop()!
      return { path, label, dir: parts.join('/') }
    })
}

function fuzzyScore(query: string, target: string): number {
  if (!query) return 0
  const lowerQuery = query.toLowerCase()
  const lowerTarget = target.toLowerCase()
  let queryIndex = 0
  let score = 0
  let streak = 0
  for (let targetIndex = 0; targetIndex < lowerTarget.length && queryIndex < lowerQuery.length; targetIndex++) {
    if (lowerTarget[targetIndex] === lowerQuery[queryIndex]) {
      queryIndex++
      streak++
      score += streak * 2 + (targetIndex === 0 || lowerTarget[targetIndex - 1] === '/' ? 6 : 0)
    } else {
      streak = 0
    }
  }
  return queryIndex === lowerQuery.length ? score - lowerTarget.length * 0.05 : -1
}

function renderQuickList(): void {
  el.list.innerHTML = ''
  if (!quickFiltered.length) {
    el.list.innerHTML = '<div class="palette-item muted">No matching files</div>'
    return
  }
  quickFiltered.forEach((item, index) => {
    const rowEl = document.createElement('div')
    rowEl.className = `palette-item${index === quickSel ? ' is-sel' : ''}`
    rowEl.setAttribute('role', 'option')
    rowEl.innerHTML = `${fileIcon(item.label)}<span>${escapeHtml(item.label)}</span><span class="p-dir">${escapeHtml(item.dir)}</span>`
    rowEl.addEventListener('click', () => {
      closeQuickOpen()
      deps!.openFile(item.path, quickLine ?? undefined)
    })
    el.list.appendChild(rowEl)
  })
}

function filterQuick(query: string): void {
  const { pathQuery, line } = parseLineSuffix(query)
  quickLine = line
  const scored = quickItems
    .map((item) => ({ item, score: fuzzyScore(pathQuery, item.path) }))
    .filter((scoredItem) => scoredItem.score >= 0)
    .sort((scoredA, scoredB) => scoredB.score - scoredA.score)
    .slice(0, 60)
  quickFiltered = scored.map((scoredItem) => scoredItem.item)
  quickSel = 0
  renderQuickList()
}

export function openQuickOpen(): void {
  quickItems = collectQuickItems()
  el.root.classList.remove('is-hidden')
  el.input.value = ''
  filterQuick('')
  el.input.focus()
}

export function closeQuickOpen(): void {
  el.root.classList.add('is-hidden')
}

export function isQuickOpenOpen(): boolean {
  return !el.root.classList.contains('is-hidden')
}

export function initQuickOpen(d: QuickOpenDeps): void {
  deps = d

  el.hiddenToggle.addEventListener('click', () => {
    quickShowHidden = !quickShowHidden
    el.hiddenToggle.setAttribute('aria-pressed', String(quickShowHidden))
    quickItems = collectQuickItems()
    filterQuick(el.input.value)
    el.input.focus()
  })

  el.input.addEventListener('input', () => filterQuick(el.input.value))
  el.input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      quickSel = Math.min(quickSel + 1, quickFiltered.length - 1)
      renderQuickList()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      quickSel = Math.max(quickSel - 1, 0)
      renderQuickList()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const item = quickFiltered[quickSel]
      if (item) {
        closeQuickOpen()
        deps!.openFile(item.path, quickLine ?? undefined)
      }
    }
  })

  el.root.addEventListener('mousedown', (e) => {
    overlayDownOnOverlay = e.target === el.root
  })
  el.root.addEventListener('mouseup', (e) => {
    if (e.target === el.root && overlayDownOnOverlay) closeQuickOpen()
    overlayDownOnOverlay = false
  })
}
