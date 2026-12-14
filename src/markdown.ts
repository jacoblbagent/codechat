import { highlightCode } from './monaco/highlight'

export interface RenderedMarkdown {
  html: string
  blocks: string[]
}

export interface RenderOptions {
  isFileRef?: (code: string) => boolean
}

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ESC[char])
}

function inline(source: string, isFileRef?: (code: string) => boolean): string {
  let html = escapeHtml(source)
  const codes: string[] = []
  html = html.replace(/`([^`]+)`/g, (_fullMatch, codeText: string) => {
    codes.push(codeText)
    return `\u0000${codes.length - 1}\u0000`
  })
  html = html.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
  html = html.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  html = html.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  html = html.replace(/(^|[\s(])_([^_\n]+)_/g, '$1<em>$2</em>')
  html = html.replace(/~~([^~]+)~~/g, '<del>$1</del>')
  html = html.replace(/\u0000(\d+)\u0000/g, (_fullMatch, numericIndex: string) => {
    const code = codes[Number(numericIndex)]
    if (isFileRef?.(code)) {
      return `<button class="file-ref" data-path="${code}">${code}</button>`
    }
    return `<code class="inline">${code}</code>`
  })
  return html
}

export function renderMarkdown(markdown: string, options: RenderOptions = {}): RenderedMarkdown {
  const isFileRef = options.isFileRef
  const blocks: string[] = []
  const out: string[] = []

  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  let lineIndex = 0

  const listStack: Array<'ul' | 'ol'> = []
  const closeLists = () => {
    while (listStack.length) out.push(`</${listStack.pop()}>`)
  }

  while (lineIndex < lines.length) {
    const line = lines[lineIndex]

    /* ── fenced code ── */
    const fence = /^\s*```\s*([\w+#.-]*)\s*$/.exec(line)
    if (fence) {
      closeLists()
      const lang = fence[1] || 'text'
      const blockLines: string[] = []
      lineIndex++
      while (lineIndex < lines.length && !/^\s*```\s*$/.test(lines[lineIndex])) {
        blockLines.push(lines[lineIndex])
        lineIndex++
      }
      lineIndex++
      const code = blockLines.join('\n')
      const idx = blocks.push(code) - 1
      out.push(
        `<div class="codeblock" data-block="${idx}">` +
          `<div class="codeblock-head"><span class="codeblock-lang">${escapeHtml(lang)}</span>` +
          `<span class="codeblock-actions">` +
          `<button class="cb-btn" data-act="copy">Copy</button>` +
          `</span></div>` +
          `<pre><code>${highlightCode(code, lang)}</code></pre></div>`,
      )
      continue
    }

    /* ── horizontal rule ── */
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      closeLists()
      out.push('<hr>')
      lineIndex++
      continue
    }

    /* ── heading ── */
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      closeLists()
      const level = Math.min(heading[1].length, 3)
      out.push(`<h${level}>${inline(heading[2], isFileRef)}</h${level}>`)
      lineIndex++
      continue
    }

    /* ── blockquote ── */
    if (/^\s*>\s?/.test(line)) {
      closeLists()
      const blockLines: string[] = []
      while (lineIndex < lines.length && /^\s*>\s?/.test(lines[lineIndex])) {
        blockLines.push(lines[lineIndex].replace(/^\s*>\s?/, ''))
        lineIndex++
      }
      out.push(`<blockquote>${inline(blockLines.join(' '), isFileRef)}</blockquote>`)
      continue
    }

    /* ── table ── */
    if (/^\s*\|.*\|\s*$/.test(line) && lineIndex + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[lineIndex + 1])) {
      closeLists()
      const cells = (rowText: string) =>
        rowText.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim())
      const head = cells(line)
      lineIndex += 2
      const rows: string[][] = []
      while (lineIndex < lines.length && /^\s*\|.*\|\s*$/.test(lines[lineIndex])) {
        rows.push(cells(lines[lineIndex]))
        lineIndex++
      }
      out.push(
        '<table><thead><tr>' +
          head.map((cell) => `<th>${inline(cell, isFileRef)}</th>`).join('') +
          '</tr></thead><tbody>' +
          rows.map((tableRow) => `<tr>${tableRow.map((cell) => `<td>${inline(cell, isFileRef)}</td>`).join('')}</tr>`).join('') +
          '</tbody></table>',
      )
      continue
    }

    /* ── lists ── */
    const unorderedMatch = /^\s*[-*+]\s+(.*)$/.exec(line)
    const orderedMatch = /^\s*(\d+)[.)]\s+(.*)$/.exec(line)
    if (unorderedMatch || orderedMatch) {
      const kind: 'ul' | 'ol' = orderedMatch ? 'ol' : 'ul'
      if (listStack[listStack.length - 1] !== kind) {
        closeLists()
        out.push(`<${kind}>`)
        listStack.push(kind)
      }
      out.push(`<li>${inline((unorderedMatch ? unorderedMatch[1] : orderedMatch![2]).trim(), isFileRef)}</li>`)
      lineIndex++
      continue
    }

    closeLists()

    /* ── blank ── */
    if (!line.trim()) {
      lineIndex++
      continue
    }

    /* ── paragraph ── */
    const blockLines: string[] = []
    while (
      lineIndex < lines.length &&
      lines[lineIndex].trim() &&
      !/^\s*```/.test(lines[lineIndex]) &&
      !/^\s*(#{1,6})\s+/.test(lines[lineIndex]) &&
      !/^\s*>\s?/.test(lines[lineIndex]) &&
      !/^\s*([-*+]|\d+[.)])\s+/.test(lines[lineIndex]) &&
      !/^\s*([-*_])\1{2,}\s*$/.test(lines[lineIndex])
    ) {
      blockLines.push(lines[lineIndex])
      lineIndex++
    }
    out.push(`<p>${blockLines.map((paragraphLine) => inline(paragraphLine, isFileRef)).join('<br>')}</p>`)
  }

  closeLists()
  return { html: out.join(''), blocks }
}
