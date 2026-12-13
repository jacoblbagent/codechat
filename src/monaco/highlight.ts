/**
 * Syntax highlighting for fenced code blocks in chat/preview markdown.
 *
 * Monaco's editor.tokenize() only returns real tokens once a language's
 * tokenizer is registered, which normally happens lazily on first model use —
 * far too late for a boot-time render. The Monarch grammars under
 * monaco-editor/esm/vs/basic-languages are plain data, so we import the ones
 * we support and register them synchronously here.
 */
import * as monaco from 'monaco-editor'
import { language as tsLang } from 'monaco-editor/esm/vs/basic-languages/typescript/typescript.js'
import { language as jsLang } from 'monaco-editor/esm/vs/basic-languages/javascript/javascript.js'
import { language as pythonLang } from 'monaco-editor/esm/vs/basic-languages/python/python.js'
import { language as shellLang } from 'monaco-editor/esm/vs/basic-languages/shell/shell.js'
import { language as yamlLang } from 'monaco-editor/esm/vs/basic-languages/yaml/yaml.js'
import { language as xmlLang } from 'monaco-editor/esm/vs/basic-languages/xml/xml.js'
import { language as iniLang } from 'monaco-editor/esm/vs/basic-languages/ini/ini.js'
import { language as sqlLang } from 'monaco-editor/esm/vs/basic-languages/sql/sql.js'
import { language as markdownLang } from 'monaco-editor/esm/vs/basic-languages/markdown/markdown.js'
import { language as rubyLang } from 'monaco-editor/esm/vs/basic-languages/ruby/ruby.js'
import { language as goLang } from 'monaco-editor/esm/vs/basic-languages/go/go.js'
import { language as rustLang } from 'monaco-editor/esm/vs/basic-languages/rust/rust.js'
import { language as cppLang } from 'monaco-editor/esm/vs/basic-languages/cpp/cpp.js'
import { language as csharpLang } from 'monaco-editor/esm/vs/basic-languages/csharp/csharp.js'
import { language as javaLang } from 'monaco-editor/esm/vs/basic-languages/java/java.js'
import { language as phpLang } from 'monaco-editor/esm/vs/basic-languages/php/php.js'
import { language as cssLang } from 'monaco-editor/esm/vs/basic-languages/css/css.js'
import { language as scssLang } from 'monaco-editor/esm/vs/basic-languages/scss/scss.js'
import { language as lessLang } from 'monaco-editor/esm/vs/basic-languages/less/less.js'
import { language as dockerfileLang } from 'monaco-editor/esm/vs/basic-languages/dockerfile/dockerfile.js'

const MONARCH: Record<string, monaco.languages.IMonarchLanguage> = {
  typescript: tsLang as monaco.languages.IMonarchLanguage,
  javascript: jsLang as monaco.languages.IMonarchLanguage,
  python: pythonLang as monaco.languages.IMonarchLanguage,
  shell: shellLang as monaco.languages.IMonarchLanguage,
  yaml: yamlLang as monaco.languages.IMonarchLanguage,
  xml: xmlLang as monaco.languages.IMonarchLanguage,
  ini: iniLang as monaco.languages.IMonarchLanguage,
  sql: sqlLang as monaco.languages.IMonarchLanguage,
  markdown: markdownLang as monaco.languages.IMonarchLanguage,
  ruby: rubyLang as monaco.languages.IMonarchLanguage,
  go: goLang as monaco.languages.IMonarchLanguage,
  rust: rustLang as monaco.languages.IMonarchLanguage,
  cpp: cppLang as monaco.languages.IMonarchLanguage,
  csharp: csharpLang as monaco.languages.IMonarchLanguage,
  java: javaLang as monaco.languages.IMonarchLanguage,
  php: phpLang as monaco.languages.IMonarchLanguage,
  css: cssLang as monaco.languages.IMonarchLanguage,
  scss: scssLang as monaco.languages.IMonarchLanguage,
  less: lessLang as monaco.languages.IMonarchLanguage,
  dockerfile: dockerfileLang as monaco.languages.IMonarchLanguage,
}

// json has no basic-language monarch; JavaScript's tokenizes JSON fine
// (true/false/null become keywords, strings/numbers as expected).
MONARCH.json = jsLang as monaco.languages.IMonarchLanguage
MONARCH.html = xmlLang as monaco.languages.IMonarchLanguage

for (const [id, def] of Object.entries(MONARCH)) {
  monaco.languages.setMonarchTokensProvider(id, def)
}

const LANG_ALIASES: Record<string, string> = {
  '': 'plaintext',
  text: 'plaintext',
  txt: 'plaintext',
  plain: 'plaintext',
  plaintext: 'plaintext',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  json: 'json',
  jsonc: 'json',
  py: 'python',
  rb: 'ruby',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  console: 'shell',
  yml: 'yaml',
  md: 'markdown',
  rs: 'rust',
  c: 'cpp',
  h: 'cpp',
  'c++': 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  csharp: 'csharp',
  golang: 'go',
  docker: 'dockerfile',
  env: 'ini',
  toml: 'ini',
  svg: 'xml',
  vue: 'xml',
  svelte: 'xml',
}

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}
const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c])

function resolveLang(lang: string): string | null {
  const raw = lang.trim().toLowerCase()
  const id = LANG_ALIASES[raw] ?? raw
  return id in MONARCH ? id : null
}

/** Map a Monaco token type (dotted, e.g. "string.quoted.single.ts") to a class. */
function tokenClass(type: string): string {
  const t = type.toLowerCase()
  if (t.startsWith('comment')) return 'tok-comment'
  if (t.includes('string.key') || t.includes('attribute.name')) return 'tok-attr'
  if (t.includes('string') || t.startsWith('regexp')) return 'tok-string'
  if (t.startsWith('keyword') || t.startsWith('storage')) return 'tok-keyword'
  if (t.startsWith('number') || t === 'constant.numeric') return 'tok-number'
  if (t.startsWith('constant') || t === 'predefined') return 'tok-constant'
  if (t.startsWith('type') || t.includes('class') || t.startsWith('namespace')) return 'tok-type'
  if (t.startsWith('tag')) return 'tok-tag'
  if (t.startsWith('attribute')) return 'tok-attr'
  if (t.startsWith('metatag')) return 'tok-keyword'
  if (t.startsWith('key')) return 'tok-attr'
  if (t.startsWith('variable')) return 'tok-var'
  return ''
}

/**
 * Highlight `code` as `lang` (fence info string). Returns HTML with
 * <span class="tok-…"> wrappers; everything is escaped. Unknown languages
 * come back fully escaped with no spans.
 */
export function highlightCode(code: string, lang: string): string {
  const id = resolveLang(lang)
  if (!id) return escapeHtml(code)
  let lines: monaco.Token[][]
  try {
    lines = monaco.editor.tokenize(code, id)
  } catch {
    return escapeHtml(code)
  }
  const srcLines = code.split('\n')
  return lines
    .map((tokens, li) => {
      const src = srcLines[li] ?? ''
      let out = ''
      let pos = 0
      for (let ti = 0; ti < tokens.length; ti++) {
        const tok = tokens[ti]
        if (tok.offset < pos) continue
        if (tok.offset > pos) out += escapeHtml(src.slice(pos, tok.offset))
        const end = ti + 1 < tokens.length ? tokens[ti + 1].offset : src.length
        const text = escapeHtml(src.slice(tok.offset, end))
        const cls = tokenClass(tok.type)
        out += cls ? `<span class="${cls}">${text}</span>` : text
        pos = end
      }
      if (pos < src.length) out += escapeHtml(src.slice(pos))
      return out
    })
    .join('\n')
}
