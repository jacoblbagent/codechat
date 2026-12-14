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

export const LANG_BY_EXT: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonc: 'json',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',
  vue: 'html',
  svelte: 'html',
  md: 'markdown',
  markdown: 'markdown',
  py: 'python',
  rs: 'rust',
  go: 'go',
  java: 'java',
  rb: 'ruby',
  php: 'php',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  cc: 'cpp',
  cs: 'csharp',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  sql: 'sql',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  xml: 'xml',
  svg: 'xml',
  dockerfile: 'dockerfile',
}

export const LANG_LABEL: Record<string, string> = {
  typescript: 'TypeScript',
  javascript: 'JavaScript',
  json: 'JSON',
  css: 'CSS',
  scss: 'SCSS',
  html: 'HTML',
  markdown: 'Markdown',
  python: 'Python',
  rust: 'Rust',
  go: 'Go',
  shell: 'Shell Script',
  yaml: 'YAML',
  sql: 'SQL',
  plaintext: 'Plain Text',
}

export const MONACO_THEME: Record<'dark' | 'light', string> = {
  dark: 'codechat-one-dark',
  light: 'codechat-one-light',
}

export const DARK_RULES = [
  { token: 'comment', foreground: '7f848e', fontStyle: 'italic' },
  { token: 'keyword', foreground: 'c678dd' },
  { token: 'keyword.control', foreground: 'c678dd' },
  { token: 'string', foreground: '98c379' },
  { token: 'number', foreground: 'd19a66' },
  { token: 'constant', foreground: 'd19a66' },
  { token: 'regexp', foreground: '56b6c2' },
  { token: 'type', foreground: 'e5c07b' },
  { token: 'type.identifier', foreground: 'e5c07b' },
  { token: 'identifier', foreground: 'e06c75' },
  { token: 'variable', foreground: 'e06c75' },
  { token: 'variable.predefined', foreground: 'e5c07b' },
  { token: 'function', foreground: '61afef' },
  { token: 'delimiter', foreground: 'abb2bf' },
  { token: 'operator', foreground: '56b6c2' },
  { token: 'tag', foreground: 'e06c75' },
  { token: 'attribute.name', foreground: 'd19a66' },
  { token: 'attribute.value', foreground: '98c379' },
  { token: 'property', foreground: 'e06c75' },
  { token: 'parameter', foreground: 'e06c75' },
  { token: 'class', foreground: 'e5c07b' },
  { token: 'enumMember', foreground: '56b6c2' },
  { token: 'namespace', foreground: 'e5c07b' },
  { token: 'typeParameter', foreground: 'e5c07b' },
  { token: 'macro', foreground: 'd19a66' },
  { token: 'decorator', foreground: '61afef' },
  { token: 'label', foreground: '61afef' },
]

export const LIGHT_RULES = [
  { token: 'comment', foreground: 'a0a1a7', fontStyle: 'italic' },
  { token: 'keyword', foreground: 'a626a4' },
  { token: 'keyword.control', foreground: 'a626a4' },
  { token: 'string', foreground: '50a14f' },
  { token: 'number', foreground: '986801' },
  { token: 'type', foreground: 'c18401' },
  { token: 'type.identifier', foreground: 'c18401' },
  { token: 'identifier', foreground: 'e45649' },
  { token: 'variable', foreground: 'e45649' },
  { token: 'function', foreground: '4078f2' },
  { token: 'delimiter', foreground: '383a42' },
  { token: 'operator', foreground: '0184bc' },
  { token: 'tag', foreground: 'e45649' },
  { token: 'attribute.name', foreground: '986801' },
  { token: 'attribute.value', foreground: '50a14f' },
]

export const MONARCH: Record<string, monaco.languages.IMonarchLanguage> = {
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

MONARCH.json = jsLang as monaco.languages.IMonarchLanguage
MONARCH.html = xmlLang as monaco.languages.IMonarchLanguage

export const LANG_ALIASES: Record<string, string> = {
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

export const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export const LEGEND = ['function', 'type', 'constant', 'property'] as const

export const PRIMITIVES = new Set([
  'number', 'string', 'boolean', 'any', 'unknown', 'never', 'void', 'object',
  'symbol', 'bigint',
])

export const CONSTANTS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity'])

export const RESERVED = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'instanceof',
  'in', 'of', 'do', 'else', 'try', 'finally', 'throw', 'case', 'delete',
  'void', 'yield', 'await', 'new', 'function', 'class', 'super', 'this',
  'import', 'export', 'default', 'const', 'let', 'var', 'async', 'with',
])

export const IDENT = /[A-Za-z_$][\w$]*/y
