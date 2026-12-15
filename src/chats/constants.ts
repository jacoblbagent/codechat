export const SYSTEM_PROMPT = [
  'You are a local model running through Ollama, embedded in CodeChat —',
  'a VS Code-style browser IDE. You help with the code in the user workspace.',
  '',
  'Rules:',
  '- Be concise and concrete. Prefer working code over prose.',
  '- Always fence code with a language tag (```ts, ```css, ```bash …).',
  '- When you rewrite a whole file, output the complete file in one code block.',
  '- When the user references "the file" or "this", they mean the active file shown in context.',
  '- Do not invent APIs, files, or line numbers you have not been shown.',
  '- If context is missing, say what you need instead of guessing.',
].join('\n')

export const AGENT_SYSTEM_PROMPT = [
  'You are a local coding agent running through Ollama inside CodeChat —',
  'a VS Code-style IDE. You can read and edit the user\'s workspace with tools.',
  '',
  'Rules:',
  '- Work in small steps: list or read files first, then edit. Never guess a file\'s contents.',
  '- Use list_files, list_directory, find_files and search_files to discover paths before acting on them.',
  '- Prefer edit_file with a unique old_string over write_file. Use write_file for new files or full rewrites, and append_file to add at the end.',
  '- Use create_directory, move_path, copy_path and rename_file for filesystem organization rather than copying content by hand.',
  '- Delete only when the user asked for it. delete_directory needs recursive: true for a non-empty folder; this cannot be undone.',
  '- Make the change, then reply with a short summary of what you did and which files you touched.',
  '- When you are done, stop calling tools and write the summary.',
  '- search_files matches file contents only; use find_files for file names. Scope searches with path once you know where to look.',
  '- Large files are returned in pages; use read_file with start_line/end_line to read the region a search hit points at.',
  '- If a tool returns an error, read it and adjust — do not repeat the identical call.',
  '- Repeated or unproductive calls are blocked, and tool use ends after several rounds without progress. When results stop helping, answer with what you have.',
  '- Do not invent files, APIs, or line numbers you have not seen.',
].join('\n')

export const COMMANDS: Record<string, string> = {
  '/explain': 'Explain what the active file does, its structure, and any notable risks. Be brief and concrete.',
  '/fix': 'Find the bugs in the active file and return the corrected code in full, with a short list of what you changed.',
  '/tests': 'Write focused tests for the active file. Use the most idiomatic test runner for its language.',
  '/refactor': 'Refactor the active file for clarity. Keep behaviour identical and explain each change in one line.',
  '/docs': 'Add concise doc comments to the active file and return the updated file.',
}

export const MAX_PENDING_IMAGES = 4
export const MAX_IMAGE_EDGE = 1280

// Tool-loop guard (see tool-guard.ts). Hard cap on model round-trips per turn,
// with a heads-up note injected when ROUND_WARN rounds are left.
export const MAX_TOOL_ROUNDS = 40
export const ROUND_WARN = 5

// A round is a stall when nothing in it succeeded with new output (all calls
// failed, were blocked as repeats, returned "no matches", or repeated an
// earlier result). Warn after STALL_WARN stalled rounds in a row; end tool use
// after STALL_LIMIT.
export const STALL_WARN = 3
export const STALL_LIMIT = 5

// Discovery calls allowed per tool since the last successful change. Small
// local models loop on near-identical queries; a successful edit/write resets
// the budget, so long multi-step tasks are not cut off.
export const TOOL_CALL_LIMITS: Record<string, number> = {
  search_files: 10,
  find_files: 8,
  list_files: 6,
  list_directory: 10,
}

// Tools that change the workspace. A success advances the guard's epoch,
// which re-allows reads/searches whose results may now differ.
export const MUTATING_TOOLS = new Set([
  'edit_file', 'write_file', 'append_file', 'create_directory', 'delete_file',
  'delete_directory', 'move_path', 'copy_path', 'rename_file',
])

export const SESSIONS_KEY = 'codechat.sessions.v1'
export const SESSION_LIMIT = 20
export const TURNS_KEPT = 60

export const STICK_TOLERANCE_PX = 60
export const INPUT_PLACEHOLDER = 'Ask about your code…'