import type { Turn, StoredTurn, AssistantSegment, ImageAttachment, ChatAttachment, ChatSession, ImageStagerDeps, MentionPickerDeps, MentionState } from './types'
import { MAX_IMAGE_EDGE, MAX_PENDING_IMAGES } from './constants'


export { escapeHtml as escapeText } from '../lib/escape'

export function normRef(rawRef: string): string {
  let normalizedPath = rawRef.trim().replace(/^["'`]+|["'`]+$/g, '')
  normalizedPath = normalizedPath.replace(/^\.\//, '')
  normalizedPath = normalizedPath.replace(/:\d+(:\d+)?$/, '')
  return normalizedPath
}

export function langFromPath(path: string): string {
  const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  const langByExtension: Record<string, string> = {
    ts: 'ts', tsx: 'tsx', js: 'js', jsx: 'jsx', mjs: 'js', cjs: 'js',
    json: 'json', md: 'markdown', css: 'css', scss: 'scss', html: 'html',
    py: 'python', rs: 'rust', go: 'go', sh: 'bash', bash: 'bash', zsh: 'bash',
    yml: 'yaml', yaml: 'yaml', toml: 'toml', sql: 'sql', c: 'c', h: 'c',
    cpp: 'cpp', java: 'java', kt: 'kotlin', rb: 'ruby', php: 'php', swift: 'swift',
    vue: 'vue', svelte: 'svelte', xml: 'xml', svg: 'xml', txt: '',
  }
  return langByExtension[extension] ?? ''
}

export function toolArgsSummary(argsJson: string): string {
  try {
    const args = JSON.parse(argsJson || '{}') as Record<string, unknown>
    const flat = Object.entries(args)
      .map(([propertyKey, value]) => `${propertyKey}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
      .join(', ')
    return flat.length > 120 ? `${flat.slice(0, 120)}…` : flat
  } catch {
    return argsJson.length > 120 ? `${argsJson.slice(0, 120)}…` : argsJson
  }
}

export function stableArgsKey(name: string, argsJson: string): string {
  const sortValue = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sortValue)
    if (value && typeof value === 'object') {
      const sortedObject: Record<string, unknown> = {}
      for (const propertyKey of Object.keys(value as Record<string, unknown>).sort()) {
        sortedObject[propertyKey] = sortValue((value as Record<string, unknown>)[propertyKey])
      }
      return sortedObject
    }
    return value
  }
  try {
    return `${name}:${JSON.stringify(sortValue(JSON.parse(argsJson || '{}')))}`
  } catch {
    return `${name}:${argsJson}`
  }
}

export function turnText(turn: Turn): string {
  if (turn.role === 'assistant' && turn.segments) {
    let text = ''
    for (const segment of turn.segments) {
      if (segment.type === 'text') text += segment.text
    }
    return text
  }
  return turn.content ?? ''
}

export function turnHasTools(turn: Turn): boolean {
  return (turn.segments ?? []).some((segment) => segment.type === 'toolCalls' && segment.calls.length > 0)
}

export function sanitizeAttachments(value: unknown): ChatAttachment[] {
  const list = Array.isArray(value) ? value : value ? [value] : []
  return list
    .filter((attachment): attachment is ChatAttachment =>
      !!attachment && typeof attachment === 'object' &&
      typeof (attachment as ChatAttachment).code === 'string' &&
      typeof (attachment as ChatAttachment).where === 'string')
    .map((attachment) => ({
      code: attachment.code,
      language: typeof attachment.language === 'string' && attachment.language ? attachment.language : 'plaintext',
      where: attachment.where,
    }))
}

export function sanitizeSegments(storedTurn: StoredTurn): AssistantSegment[] {
  const segments: AssistantSegment[] = []
  const toolSegCalls = (calls: { name: string; args: string; ok?: boolean; output?: string }[]): AssistantSegment | null => {
    const clean = calls
      .filter((call) => !!call && typeof call.name === 'string' && typeof call.args === 'string')
      .map((call) => ({
        name: call.name,
        args: call.args,
        ...(call.ok !== undefined ? { ok: !!call.ok } : {}),
        ...(typeof call.output === 'string' ? { output: call.output } : {}),
      }))
    return clean.length ? { type: 'toolCalls', calls: clean } : null
  }
  if (Array.isArray(storedTurn.segments)) {
    for (const segment of storedTurn.segments) {
      if (!segment || typeof segment !== 'object') continue
      if (segment.type === 'text' && typeof (segment as { text?: unknown }).text === 'string') {
        segments.push({ type: 'text', text: (segment as { text: string }).text })
      } else if (segment.type === 'toolCalls' && Array.isArray((segment as { calls?: unknown }).calls)) {
        const seg = toolSegCalls((segment as { calls: { name: string; args: string; ok?: boolean; output?: string }[] }).calls)
        if (seg) segments.push(seg)
      }
    }
  }
  if (!segments.length && (typeof storedTurn.content === 'string' || Array.isArray(storedTurn.toolCalls))) {
    if (typeof storedTurn.content === 'string' && storedTurn.content.trim()) {
      segments.push({ type: 'text', text: storedTurn.content })
    }
    if (Array.isArray(storedTurn.toolCalls) && storedTurn.toolCalls.length) {
      const seg = toolSegCalls(storedTurn.toolCalls)
      if (seg) segments.push(seg)
    }
  }
  return segments
}

export function thinkLabel(turn: Turn, chars: number, streaming: boolean): string {
  if (streaming || !turn.thinkEnd) return 'Thinking…'
  const elapsedMs = turn.thinkStart ? turn.thinkEnd - turn.thinkStart : 0
  return elapsedMs >= 100 ? `Thought for ${(elapsedMs / 1000).toFixed(1)}s` : `Thought · ${chars.toLocaleString()} chars`
}

export function titleFrom(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat) return 'New chat'
  return flat.length > 34 ? `${flat.slice(0, 33)}…` : flat
}

// === Images


export function dataUrlToBase64(dataUrl: string): string {
  const commaIndex = dataUrl.indexOf(',')
  return commaIndex < 0 ? '' : dataUrl.slice(commaIndex + 1)
}

function downscaleImage(file: File): Promise<ImageAttachment> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(objectUrl)
      const longest = Math.max(image.naturalWidth, image.naturalHeight)
      const scale = longest > MAX_IMAGE_EDGE ? MAX_IMAGE_EDGE / longest : 1
      const targetWidth = Math.max(1, Math.round(image.naturalWidth * scale))
      const targetHeight = Math.max(1, Math.round(image.naturalHeight * scale))
      const canvas = document.createElement('canvas')
      canvas.width = targetWidth
      canvas.height = targetHeight
      const context = canvas.getContext('2d')
      if (!context) { reject(new Error('Canvas is unavailable')); return }
      context.drawImage(image, 0, 0, targetWidth, targetHeight)
      resolve({ name: file.name || 'image', mime: 'image/jpeg', dataUrl: canvas.toDataURL('image/jpeg', 0.85) })
    }
    image.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error('Could not read that image file')) }
    image.src = objectUrl
  })
}

export function createImageStager(deps: ImageStagerDeps) {
  function renderStrip(session: ChatSession): void {
    const strip = deps.imageStrip
    strip.replaceChildren()
    for (const image of session.images) {
      const chip = document.createElement('figure')
      chip.className = 'img-chip'
      const el = document.createElement('img')
      el.src = image.dataUrl
      el.alt = image.name
      el.title = image.name
      const removeButton = document.createElement('button')
      removeButton.type = 'button'
      removeButton.className = 'img-chip-x'
      removeButton.title = 'Remove image'
      removeButton.setAttribute('aria-label', 'Remove image')
      removeButton.textContent = '×'
      removeButton.addEventListener('click', () => {
        session.images = session.images.filter((otherImage) => otherImage !== image)
        renderStrip(session)
        deps.persist()
      })
      chip.append(el, removeButton)
      strip.appendChild(chip)
    }
    strip.hidden = session.images.length === 0
  }

  async function attachFiles(files: File[]): Promise<void> {
    const session = deps.session()
    const room = MAX_PENDING_IMAGES - session.images.length
    if (room <= 0) {
      deps.toast(`You can stage up to ${MAX_PENDING_IMAGES} images`, 'err')
      return
    }
    let added = 0
    for (const file of files.slice(0, room)) {
      try {
        const image = await downscaleImage(file)
        session.images.push(image)
        added += 1
      } catch (err) {
        deps.toast(`${file.name || 'Image'}: ${(err as Error).message}`, 'err')
      }
    }
    if (added > 0) {
      renderStrip(session)
      deps.persist()
    }
    if (files.length > room) deps.toast(`Only ${room} image${room === 1 ? '' : 's'} could be staged`, 'err')
  }

  return { attachFiles, renderStrip }
}

// === Mentions


export function createMentionPicker(deps: MentionPickerDeps) {
  let state: MentionState | null = null

  function token(): { start: number; query: string } | null {
    const value = deps.input.value
    const caret = deps.input.selectionStart ?? value.length
    const match = /(^|\s)@([A-Za-z0-9_./-]*)$/.exec(value.slice(0, caret))
    if (!match) return null
    return { start: caret - match[2].length - 1, query: match[2] }
  }

  function candidates(query: string): string[] {
    const lowerQuery = query.toLowerCase()
    const score = (path: string): number => {
      const base = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
      if (base.startsWith(lowerQuery)) return 0
      if (base.includes(lowerQuery)) return 1
      if (path.toLowerCase().includes(lowerQuery)) return 2
      return -1
    }
    return deps
      .listPaths()
      .filter((path) => !path.split('/').some((seg) => seg === 'node_modules' || seg === '.git'))
      .map((path) => ({ p: path, s: lowerQuery ? score(path) : 2 }))
      .filter((entry) => entry.s >= 0)
      .sort((left, right) => left.s - right.s || left.p.localeCompare(right.p))
      .slice(0, 12)
      .map((entry) => entry.p)
  }

  function renderPop(): void {
    const pickerState = state
    if (!pickerState) return
    const rect = deps.input.getBoundingClientRect()
    pickerState.el.style.left = `${Math.round(rect.left)}px`
    pickerState.el.style.bottom = `${Math.round(window.innerHeight - rect.top + 6)}px`
    pickerState.el.style.width = `${Math.round(Math.min(rect.width, 520))}px`
    pickerState.el.replaceChildren(
      ...pickerState.matches.map((path, itemIndex) => {
        const item = document.createElement('button')
        item.type = 'button'
        item.className = `mention-item${itemIndex === pickerState.index ? ' is-active' : ''}`
        item.dataset.path = path
        item.setAttribute('role', 'option')
        item.setAttribute('aria-selected', String(itemIndex === pickerState.index))
        const base = path.slice(path.lastIndexOf('/') + 1)
        const directory = path.slice(0, path.length - base.length)
        const name = document.createElement('span')
        name.className = 'mention-name'
        name.textContent = base
        const dirEl = document.createElement('span')
        dirEl.className = 'mention-dir'
        dirEl.textContent = directory
        item.append(name, dirEl)
        return item
      }),
    )
  }

  function accept(path: string): void {
    const pickerState = state
    const input = deps.input
    if (!pickerState) return
    const caret = input.selectionStart ?? input.value.length
    input.value = `${input.value.slice(0, pickerState.start)}@${path} ${input.value.slice(caret)}`
    const caretPos = pickerState.start + path.length + 2
    input.setSelectionRange(caretPos, caretPos)
    close()
    deps.onAccept?.()
    input.focus()
  }

  function close(): void {
    state?.el.remove()
    state = null
  }

  function update(): void {
    const current = token()
    if (!current) {
      close()
      return
    }
    const hits = candidates(current.query)
    if (!hits.length) {
      close()
      return
    }
    if (!state) {
      const el = document.createElement('div')
      el.className = 'mention-pop'
      el.setAttribute('role', 'listbox')
      el.setAttribute('aria-label', 'Reference a file')
      el.addEventListener('mousedown', (e) => e.preventDefault())
      el.addEventListener('click', (e) => {
        const item = (e.target as HTMLElement).closest<HTMLElement>('[data-path]')
        if (item?.dataset.path) accept(item.dataset.path)
      })
      document.body.appendChild(el)
      state = { start: current.start, query: current.query, index: 0, matches: hits, el }
    } else {
      state.start = current.start
      state.query = current.query
      state.matches = hits
      state.index = Math.min(state.index, hits.length - 1)
    }
    renderPop()
  }

  function handleKey(e: KeyboardEvent): boolean {
    const pickerState = state
    if (!pickerState) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const delta = e.key === 'ArrowDown' ? 1 : -1
      pickerState.index = (pickerState.index + delta + pickerState.matches.length) % pickerState.matches.length
      renderPop()
      return true
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      accept(pickerState.matches[pickerState.index])
      return true
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
      return true
    }
    return false
  }

  return { update, handleKey, close }
}

export function mentionedPaths(rawText: string, fileExists: (path: string) => boolean): string[] {
  const paths: string[] = []
  const seen = new Set<string>()
  for (const match of rawText.matchAll(/(?:^|\s)@([A-Za-z0-9_./-]+)/g)) {
    const path = normRef(match[1])
    if (!path || seen.has(path) || !fileExists(path)) continue
    seen.add(path)
    paths.push(path)
    if (paths.length >= 5) break
  }
  return paths
}
