import { searchRegex, expandReplacement, adjustCase } from '../workspace'
import { fileIcon } from '../monaco'
import { toast } from '../ui'
import { openFile } from '../tabs'
import type { SearchHit, SearchOptions } from '../workspace'
import type { SearchDeps, Segment } from './types'
import {
  SEARCH_DEBOUNCE_MS,
  SEARCH_HISTORY_KEY,
  SEARCH_HISTORY_MAX,
  SNIPPET_CHROME_PX,
  SNIPPET_CHROME_PX_REPLACE,
  SNIPPET_PX_PER_CHAR,
  TWISTY,
  REPLACE_ICON,
} from './constants'

let deps: SearchDeps | null = null

export function initSearch(d: SearchDeps): void {
  deps = d
}

const els = () => deps!.elements
const workspace = () => deps!.workspace
const editor = () => deps!.editor
const searchRegexLocal = (needle: string) => searchRegex(needle, searchOpts)

/* ═══ History ═══
   ArrowUp/ArrowDown in the search input walk the previous searches
   (localStorage, most-recent-first, capped at SEARCH_HISTORY_MAX). Enter commits the
   current query into the history. */

let historyIndex = -1
let historyDraft = ''

function loadSearchHistory(): string[] {
  try {
    const rawHistory = JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) ?? '[]') as unknown
    if (!Array.isArray(rawHistory)) return []
    return rawHistory.filter((searchHistoryItem): searchHistoryItem is string => typeof searchHistoryItem === 'string' && searchHistoryItem.trim().length > 0).slice(0, SEARCH_HISTORY_MAX)
  } catch {
    return []
  }
}

function pushSearchHistory(query: string): void {
  const trimmedQuery = query.trim()
  if (!trimmedQuery) return
  const next = [trimmedQuery, ...loadSearchHistory().filter((historyEntry) => historyEntry !== trimmedQuery)].slice(0, SEARCH_HISTORY_MAX)
  localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next))
}

let searchTimer: number | undefined
const rerunSearchDebounced = () => {
  window.clearTimeout(searchTimer)
  searchTimer = window.setTimeout(runSearch, SEARCH_DEBOUNCE_MS)
}

const restoreCursor = (input: HTMLInputElement): void => {
  const valueLength = input.value.length
  input.setSelectionRange(valueLength, valueLength)
}

/* ═══ Toggles ═══ */

const searchOpts: SearchOptions = { caseSensitive: false, wholeWord: false, regex: false, preserveCase: false }

/* ═══ Snippet rendering ═══ */

function snippetChars(replaceActive: boolean): number {
  const width = els().searchResults.clientWidth || 240
  const chrome = replaceActive ? SNIPPET_CHROME_PX_REPLACE : SNIPPET_CHROME_PX
  return Math.max(12, Math.floor((width - chrome) / SNIPPET_PX_PER_CHAR))
}

function snippetLead(chars: number): number {
  return Math.min(24, Math.max(4, Math.round(chars / 3)))
}

function decorateLine(line: string, regex: RegExp, replacement: string | null): Segment[] {
  const segs: Segment[] = []
  let last = 0
  regex.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = regex.exec(line)) !== null) {
    if (match.index > last) segs.push({ text: line.slice(last, match.index), kind: 'plain' })
    segs.push({ text: match[0], kind: 'match' })
    if (replacement !== null) {
      let expanded = replacement
      if (searchOpts.regex) expanded = expandReplacement(replacement, match[0], match.index, line, match.slice(1), match.groups)
      if (searchOpts.preserveCase) expanded = adjustCase(match[0], expanded)
      if (expanded) segs.push({ text: expanded, kind: 'ins' })
    }
    last = match.index + match[0].length
    if (match[0].length === 0) regex.lastIndex++
  }
  if (last < line.length) segs.push({ text: line.slice(last), kind: 'plain' })
  return segs
}

function renderSegments(segs: Segment[], start: number, endBound: number, replaceActive: boolean): string {
  let outHtml = ''
  let segPos = 0
  let dropIns = false
  for (const seg of segs) {
    const segEnd = segPos + seg.text.length
    if (seg.kind === 'ins') {
      if (!dropIns) {
        const clipStart = Math.max(segPos, start)
        const clipEnd = Math.min(segEnd, endBound)
        if (clipStart < clipEnd) outHtml += `<mark class="search-ins">${deps!.escapeHtml(seg.text.slice(clipStart - segPos, clipEnd - segPos))}</mark>`
      }
      dropIns = false
      segPos = segEnd
      continue
    }
    if (seg.kind === 'match') {
      if (segPos >= start && segEnd <= endBound) {
        outHtml += replaceActive
          ? `<mark class="search-del">${deps!.escapeHtml(seg.text)}</mark>`
          : `<mark>${deps!.escapeHtml(seg.text)}</mark>`
        dropIns = false
      } else {
        dropIns = true
      }
      segPos = segEnd
      continue
    }
    const clipStart = Math.max(segPos, start)
    const clipEnd = Math.min(segEnd, endBound)
    if (clipStart < clipEnd) outHtml += deps!.escapeHtml(seg.text.slice(clipStart - segPos, clipEnd - segPos))
    segPos = segEnd
  }
  return outHtml
}

function snippetHtml(searchHit: SearchHit, regex: RegExp, replacement: string | null, chars: number): string {
  const full = searchHit.text.replace(/\r$/, '')
  const lead = full.length - full.trimStart().length
  const windowChars = Math.max(8, chars - 3)
  const want = Math.min(searchHit.col - snippetLead(windowChars), Math.max(lead, full.length - windowChars))
  let start = Math.max(lead, want)
  if (start > lead) {
    const back = full.lastIndexOf(' ', start)
    if (back >= lead && start - back <= 24) start = back + 1
    else if (start - lead <= 24) start = lead
  }
  let lineEnd = start + windowChars
  const firstEnd = searchHit.col + searchHit.matchLen
  if (firstEnd > lineEnd) {
    start = Math.max(lead, Math.min(searchHit.col, firstEnd - windowChars))
    lineEnd = start + windowChars
  }
  const segs = decorateLine(full, regex, replacement)
  const showLead = start > lead
  let visibleEnd = lineEnd
  if (showLead && visibleEnd > start) visibleEnd -= 1
  const truncated = visibleEnd < full.length
  return (showLead ? '…' : '') + renderSegments(segs, start, visibleEnd, replacement !== null) + (truncated ? '...' : '')
}

/* ═══ The search itself ═══ */

export function runSearch(): void {
  const needle = els().searchInput.value.trim()
  els().searchResults.innerHTML = ''
  const summary = els().searchSummary
  summary.innerHTML = ''
  if (!needle) return

  const regex = searchRegexLocal(needle)
  if (!regex) {
    summary.innerHTML = '<span class="search-summary-text is-error">Invalid regular expression</span>'
    return
  }

  const hits = workspace().search(needle, 500, searchOpts)
  if (!hits.length) {
    summary.innerHTML = '<span class="search-summary-text">No matches</span>'
    return
  }

  const replacement = els().replaceInput.value === '' ? null : els().replaceInput.value
  const chars = snippetChars(replacement !== null)
  const grouped = new Map<string, SearchHit[]>()
  let total = 0
  for (const searchHit of hits) {
    total += searchHit.matches
    const list = grouped.get(searchHit.path) ?? []
    list.push(searchHit)
    grouped.set(searchHit.path, list)
  }
  const firstHit = grouped.values().next().value![0]

  summary.innerHTML =
    `<span class="search-summary-text">${total} result${total === 1 ? '' : 's'} in ${grouped.size} file${grouped.size === 1 ? '' : 's'}` +
    `<span class="search-summary-sep"> - </span>` +
    `<button class="search-open-editor" type="button">Open in editor</button></span>`
  summary.querySelector('.search-open-editor')?.addEventListener('click', () => revealHit(firstHit))

  for (const [path, list] of grouped) {
    const name = path.slice(path.lastIndexOf('/') + 1)
    const fileMatches = list.reduce((totalMatches, resultHit) => totalMatches + resultHit.matches, 0)

    const group = document.createElement('div')
    group.className = 'search-group'

    const head = document.createElement('div')
    head.className = 'search-file'
    head.title = path
    head.setAttribute('role', 'treeitem')
    head.setAttribute('aria-expanded', 'true')
    head.innerHTML =
      TWISTY +
      `<span class="ico">${fileIcon(name)}</span>` +
      `<span class="fname">${deps!.escapeHtml(name)}</span>` +
      `<button class="search-file-replace" title="Replace in ${deps!.escapeHtml(name)}" aria-label="Replace in file">${REPLACE_ICON}</button>` +
      `<span class="count">${fileMatches}</span>`

    const body = document.createElement('div')
    body.className = 'search-lines'
    for (const searchHit of list) {
      const rowEl = document.createElement('div')
      rowEl.className = 'search-match'
      rowEl.title = `${name}:${searchHit.line}`
      rowEl.innerHTML =
        `<span class="snip">${snippetHtml(searchHit, regex, replacement, chars)}</span>` +
        (replacement !== null
          ? `<button class="search-row-replace" title="Replace" aria-label="Replace match">${REPLACE_ICON}</button>`
          : '')
      rowEl.addEventListener('click', (e) => {
        const buttonEl = (e.target as HTMLElement).closest('.search-row-replace')
        if (buttonEl) replaceOne(searchHit)
        else revealHit(searchHit)
      })
      body.appendChild(rowEl)
    }

    head.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.search-file-replace')) { doReplace(path); return }
      const folded = group.classList.toggle('is-collapsed')
      head.setAttribute('aria-expanded', String(!folded))
    })

    group.append(head, body)
    els().searchResults.appendChild(group)
  }
}

function replaceOne(searchHit: SearchHit): void {
  const file = workspace().get(searchHit.path)
  if (!file) return
  const regex = searchRegexLocal(els().searchInput.value)
  if (!regex) return
  const lines = file.content.split('\n')
  const line = lines[searchHit.line - 1]
  regex.lastIndex = 0
  const match = regex.exec(line)
  if (!match) return
  let expanded = els().replaceInput.value
  if (searchOpts.regex) expanded = expandReplacement(expanded, match[0], match.index, line, match.slice(1), match.groups)
  if (searchOpts.preserveCase) expanded = adjustCase(match[0], expanded)
  lines[searchHit.line - 1] = line.slice(0, match.index) + expanded + line.slice(match.index + match[0].length)
  deps!.applyAgentEdit(searchHit.path, lines.join('\n'))
  runSearch()
}

function doReplace(scopePath?: string): void {
  const needle = els().searchInput.value.trim()
  if (!needle) return
  const replacement = els().replaceInput.value
  const touched: string[] = []
  const { count } = workspace().replaceAll(needle, replacement, searchOpts, scopePath, (path, next) => {
    deps!.applyAgentEdit(path, next)
    touched.push(path)
  })
  if (count === 0) {
    toast('No matches to replace', 'info', 2000)
    return
  }
  toast(
    `Replaced ${count} ${count === 1 ? 'match' : 'matches'} in ${touched.length} ${touched.length === 1 ? 'file' : 'files'} (unsaved — Ctrl+S)`,
    'info',
    3500,
  )
  runSearch()
}

function revealHit(searchHit: SearchHit): void {
  openFile(searchHit.path)
  let attempts = 0
  const settle = (): void => {
    if (!editor().getModel()) {
      if (++attempts < 600) requestAnimationFrame(settle)
      return
    }
    editor().layout()
    editor().revealLineInCenter(searchHit.line)
    const matchCol = searchHit.col + 1
    editor().setSelection({
      startLineNumber: searchHit.line,
      startColumn: matchCol,
      endLineNumber: searchHit.line,
      endColumn: matchCol + Math.max(searchHit.matchLen, 1),
    })
    editor().focus()
  }
  requestAnimationFrame(() => requestAnimationFrame(settle))
}

/* ═══ Wiring (called once at boot) ═══ */

export function installSearchListeners(): void {
  els().searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      pushSearchHistory(els().searchInput.value)
      historyIndex = -1
      historyDraft = ''
      return
    }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    const history = loadSearchHistory()
    if (!history.length) return
    e.preventDefault()
    if (e.key === 'ArrowUp') {
      if (historyIndex === -1) {
        historyDraft = els().searchInput.value
        historyIndex = 0
      } else if (historyIndex < history.length - 1) {
        historyIndex++
      }
    } else {
      if (historyIndex === -1) return
      if (historyIndex <= 0) {
        historyIndex = -1
        els().searchInput.value = historyDraft
        historyDraft = ''
        restoreCursor(els().searchInput)
        rerunSearchDebounced()
        return
      }
      historyIndex--
    }
    els().searchInput.value = history[historyIndex]
    restoreCursor(els().searchInput)
    rerunSearchDebounced()
  })

  els().searchInput.addEventListener('input', () => {
    historyIndex = -1
    historyDraft = ''
  })
  els().searchInput.addEventListener('input', rerunSearchDebounced)
  els().replaceInput.addEventListener('input', rerunSearchDebounced)

  for (const [toggleId, toggleKey] of [
    ['search-case', 'caseSensitive'],
    ['search-word', 'wholeWord'],
    ['search-regex', 'regex'],
    ['replace-preserve', 'preserveCase'],
  ] as const) {
    document.getElementById(toggleId)?.addEventListener('click', (e) => {
      const buttonEl = e.currentTarget as HTMLButtonElement
      searchOpts[toggleKey] = !searchOpts[toggleKey]
      buttonEl.classList.toggle('is-active', searchOpts[toggleKey])
      buttonEl.setAttribute('aria-pressed', String(searchOpts[toggleKey]))
      runSearch()
    })
  }
  document.getElementById('search-replace-toggle')?.addEventListener('click', (e) => {
    const collapsed = els().searchBox.classList.toggle('replace-collapsed')
      ; (e.currentTarget as HTMLButtonElement).setAttribute('aria-expanded', String(!collapsed))
  })
  document.getElementById('replace-all-btn')?.addEventListener('click', () => doReplace())
}

export * from './constants'
export * from './types'
