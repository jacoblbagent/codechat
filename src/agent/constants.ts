
export const MAX_TOOL_OUTPUT = 24000
export const LIST_FILES_CAP = 300
export const SEARCH_LIMIT = 50

export const AGENT_TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description:
        'List workspace file paths, optionally under a directory prefix (e.g. "src"). Use this to discover what exists before reading or editing.',
      parameters: {
        type: 'object',
        properties: {
          prefix: { type: 'string', description: 'Only list paths under this directory prefix. Omit to list everything.' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file from the workspace. Always read a file before editing it.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative path, e.g. "src/styles.css".' },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description:
        'Replace an exact string in a file with a new string. old_string must match exactly once (include enough surrounding context to be unique). Prefer this over write_file for changes to existing files.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative path.' },
          old_string: { type: 'string', description: 'Exact text to replace, copied from read_file output.' },
          new_string: { type: 'string', description: 'Replacement text.' },
        },
        required: ['path', 'old_string', 'new_string'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description:
        'Create a new file, or overwrite an existing file completely. Use for new files or full rewrites; use edit_file for targeted changes.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative path, e.g. "src/components/Card.tsx".' },
          content: { type: 'string', description: 'Full file contents.' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_files',
      description: 'Case-insensitive substring search across the workspace. Returns path:line: text rows.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Literal text to find.' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
] as const
