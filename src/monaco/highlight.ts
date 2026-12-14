import * as monaco from 'monaco-editor'
import { MONARCH, LANG_ALIASES, ESC } from './constants'

for (const [langId, grammar] of Object.entries(MONARCH)) {
  monaco.languages.setMonarchTokensProvider(langId, grammar)
}

const escapeHtml = (source: string): string => source.replace(/[&<>"']/g, (code) => ESC[code])

function resolveLang(lang: string): string | null {
  const rawLower = lang.trim().toLowerCase()
  const langId = LANG_ALIASES[rawLower] ?? rawLower
  return langId in MONARCH ? langId : null
}

function tokenClass(type: string): string {
  const lower = type.toLowerCase()
  if (lower.startsWith('comment')) return 'tok-comment'
  if (lower.includes('string.key') || lower.includes('attribute.name')) return 'tok-attr'
  if (lower.includes('string') || lower.startsWith('regexp')) return 'tok-string'
  if (lower.startsWith('keyword') || lower.startsWith('storage')) return 'tok-keyword'
  if (lower.startsWith('number') || lower === 'constant.numeric') return 'tok-number'
  if (lower.startsWith('constant') || lower === 'predefined') return 'tok-constant'
  if (lower.startsWith('type') || lower.includes('class') || lower.startsWith('namespace')) return 'tok-type'
  if (lower.startsWith('tag')) return 'tok-tag'
  if (lower.startsWith('attribute')) return 'tok-attr'
  if (lower.startsWith('metatag')) return 'tok-keyword'
  if (lower.startsWith('key')) return 'tok-attr'
  if (lower.startsWith('variable')) return 'tok-var'
  return ''
}

export function highlightCode(code: string, lang: string): string {
  const langId = resolveLang(lang)
  if (!langId) return escapeHtml(code)
  let lines: monaco.Token[][]
  try {
    lines = monaco.editor.tokenize(code, langId)
  } catch {
    return escapeHtml(code)
  }
  const srcLines = code.split('\n')
  return lines
    .map((tokens, lineIndex) => {
      const lineText = srcLines[lineIndex] ?? ''
      let html = ''
      let cursor = 0
      for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex++) {
        const token = tokens[tokenIndex]
        if (token.offset < cursor) continue
        if (token.offset > cursor) html += escapeHtml(lineText.slice(cursor, token.offset))
        const tokenEnd = tokenIndex + 1 < tokens.length ? tokens[tokenIndex + 1].offset : lineText.length
        const text = escapeHtml(lineText.slice(token.offset, tokenEnd))
        const tokenClassName = tokenClass(token.type)
        html += tokenClassName ? `<span class="${tokenClassName}">${text}</span>` : text
        cursor = tokenEnd
      }
      if (cursor < lineText.length) html += escapeHtml(lineText.slice(cursor))
      return html
    })
    .join('\n')
}
