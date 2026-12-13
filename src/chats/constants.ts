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
  '- Prefer edit_file with a unique old_string over write_file. Use write_file for new files.',
  '- Make the change, then reply with a short summary of what you did and which files you touched.',
  '- When you are done, stop calling tools and write the summary.',
  '- If a tool returns an error, read it and adjust — do not repeat the identical call.',
  '- Do not invent files, APIs, or line numbers you have not seen.',
].join('\n')

export const COMMANDS: Record<string, string> = {
  '/explain': 'Explain what the active file does, its structure, and any notable risks. Be brief and concrete.',
  '/fix': 'Find the bugs in the active file and return the corrected code in full, with a short list of what you changed.',
  '/tests': 'Write focused tests for the active file. Use the most idiomatic test runner for its language.',
  '/refactor': 'Refactor the active file for clarity. Keep behaviour identical and explain each change in one line.',
  '/docs': 'Add concise doc comments to the active file and return the updated file.',
}

/** Pending-image cap and the pixel budget each image is downscaled to. */
export const MAX_PENDING_IMAGES = 4
export const MAX_IMAGE_EDGE = 1280

/** Hard cap on agent tool rounds per user turn — backstop for runaway loops. */
export const MAX_TOOL_ROUNDS = 30
/** Identical (name, args) calls allowed before the guard short-circuits them. */
export const REPEAT_LIMIT = 2

export const SESSIONS_KEY = 'codechat.sessions.v1'
/** Beyond this the oldest conversations are dropped when saving. */
export const SESSION_LIMIT = 20
/** Stored transcripts are bounded — localStorage is ~5 MB for the whole origin. */
export const TURNS_KEPT = 60

/** Distance from the bottom (px) within which the transcript keeps following the stream. */
export const STICK_TOLERANCE_PX = 60
/** What the message box says when it is empty; a leading slash swaps it for a
 *  command hint, so the row the hint used to occupy is gone. */
export const INPUT_PLACEHOLDER = 'Ask about your code…'

/** Keys whose string values name a file in the agent tool schemas. */
export const PATH_KEYS = new Set(['path', 'file', 'file_path', 'filepath'])
