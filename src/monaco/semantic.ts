import { monaco } from './monaco'
import { LEGEND, PRIMITIVES, CONSTANTS, RESERVED, IDENT } from './constants'

/* ── Call colouring for TypeScript and JavaScript ─────────────────
   Monaco's TypeScript mode has no semantic token provider, so its
   tokenizer gives every name the same `identifier` token: a call, a
   property and a local variable all come out one colour. One Dark Pro
   paints calls blue (#61afef) and everything else red, and that single
   difference is most of what makes the editor look wrong next to VS Code.

   The TypeScript worker cannot help here — monaco-typescript exposes no
   classification call — so this reads the text itself: one pass that
   tracks strings and comments (so nothing inside them is touched) and
   marks a name as a call when the next non-space character is `(`.
   Keywords, `new Foo(` and `obj.method(` are left alone: the tokenizer
   already colours those correctly.

   It also re-colours the two things Monaco's grammar gets wrong for this
   theme: built-in type keywords (`number`, `string`, …) are yellow in One
   Dark Pro but purple here, and `true`/`false`/`null` are orange, not
   purple. Everything else keeps the colour the theme's own rules give it. */

function nextSignificant(text: string, index: number): number {
  while (index < text.length && /\s/.test(text[index])) index++
  return index < text.length ? index : -1
}

function prevSignificant(text: string, index: number): number {
  let cursor = index - 1
  while (cursor >= 0 && /\s/.test(text[cursor])) cursor--
  return cursor
}

function callSpans(text: string): number[] {
  const spans: number[] = []
  let index = 0
  while (index < text.length) {
    const character = text[index]

    if (character === '/' && text[index + 1] === '/') {
      const lineEnd = text.indexOf('\n', index)
      index = lineEnd === -1 ? text.length : lineEnd + 1
      continue
    }
    if (character === '/' && text[index + 1] === '*') {
      const commentEnd = text.indexOf('*/', index + 2)
      index = commentEnd === -1 ? text.length : commentEnd + 2
      continue
    }
    if (character === '"' || character === "'" || character === '`') {
      let cursor = index + 1
      while (cursor < text.length) {
        if (text[cursor] === '\\') cursor += 2
        else if (text[cursor] === character) break
        else cursor++
      }
      index = cursor + 1
      continue
    }

    if (/[A-Za-z_$]/.test(character)) {
      IDENT.lastIndex = index
      const match = IDENT.exec(text)
      if (!match) {
        index++
        continue
      }
      const word = match[0]
      const tokenEnd = index + word.length
      const after = nextSignificant(text, tokenEnd)
      const before = prevSignificant(text, index)

      const isCall =
        after !== -1 &&
        text[after] === '(' &&
        !RESERVED.has(word) &&
        !/\bnew\s+$/.test(text.slice(Math.max(0, index - 8), index))
      const isProperty = before !== -1 && (text[before] === '.' || text[before] === '?')

      if (PRIMITIVES.has(word)) spans.push(index, word.length, 1)
      else if (CONSTANTS.has(word)) spans.push(index, word.length, 2)
      else if (isCall) spans.push(index, word.length, 0)
      else if (isProperty) spans.push(index, word.length, 3)
      index = tokenEnd
      continue
    }

    index++
  }
  return spans
}

let installed = false

export function installSemanticColours(): void {
  if (installed) return
  installed = true

  const provider: monaco.languages.DocumentSemanticTokensProvider = {
    getLegend: () => ({ tokenTypes: [...LEGEND], tokenModifiers: [] }),

    provideDocumentSemanticTokens(model) {
      const spans = callSpans(model.getValue())
      const data: number[] = []
      let line = 0
      let column = 0
      for (let index = 0; index < spans.length; index += 3) {
        const position = model.getPositionAt(spans[index])
        const deltaLine = position.lineNumber - 1 - line
        const deltaStart = deltaLine === 0 ? position.column - 1 - column : position.column - 1
        data.push(deltaLine, deltaStart, spans[index + 1], spans[index + 2], 0)
        line = position.lineNumber - 1
        column = position.column - 1
      }
      return { data: new Uint32Array(data) }
    },

    releaseDocumentSemanticTokens() {
    },
  }

  for (const language of ['typescript', 'javascript']) {
    monaco.languages.registerDocumentSemanticTokensProvider(language, provider)
  }
}
