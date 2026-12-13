// Ambient types for Monaco's basic-languages Monarch grammar modules,
// which ship no .d.ts files of their own.
declare module 'monaco-editor/esm/vs/basic-languages/*' {
  import type { languages } from 'monaco-editor'
  export const conf: languages.LanguageConfiguration
  export const language: languages.IMonarchLanguage
}
