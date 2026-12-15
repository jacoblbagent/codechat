export const MAX_TOOL_OUTPUT = 24000
export const LIST_FILES_CAP = 300
export const SEARCH_LIMIT = 50
export const SEARCH_SCAN_CAP = 5000 // hits collected before scope filtering / counting
export const READ_BUDGET = MAX_TOOL_OUTPUT - 400 // read_file page size; leaves room for the footer
export const SCOPED_LAZY_LOAD_CAP = 200 // lazy files search_files will load for a scoped search

const PATH_DESCRIPTION =
  'Workspace-relative path exactly as shown by list_files, including the workspace root folder (for example "my-project/src/app.ts").'

export const AGENT_TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description:
        'List workspace file paths recursively, optionally under a directory prefix (for example "src"). Use this to discover what exists before reading or editing.',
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
      name: 'list_directory',
      description:
        'List the immediate files and folders in a directory, or recursively when recursive is true. Directories are marked with a trailing slash. Use an empty path to list workspace roots.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Directory path. Omit or pass an empty string for the workspace roots.' },
          recursive: { type: 'boolean', description: 'Include all descendants instead of only immediate children.' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_files',
      description:
        'Find files whose path matches a glob-like pattern (for example "*.test.ts" or "src/**/*.css"). Returns matching workspace-relative paths.',
      parameters: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description: 'Glob-like pattern. Supports * (any chars except /), ** (any chars including /) and ? (one char except /).',
          },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description:
        'Read a text file from the workspace. Always read a file before editing it. Large files come back one page at a time with a footer naming the start_line to continue from; pass start_line/end_line (1-based, inclusive) to read just the part you need.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: PATH_DESCRIPTION },
          start_line: { type: 'number', minimum: 1, description: 'First line to return (1-based). Omit to start at the beginning.' },
          end_line: { type: 'number', minimum: 1, description: 'Last line to return (inclusive). Omit to read through the end.' },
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
          path: { type: 'string', description: PATH_DESCRIPTION },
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
        'Create a new file, or overwrite an existing file completely. Parent folders are created automatically. Use for new files or full rewrites; use edit_file for targeted changes.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: PATH_DESCRIPTION },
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
      name: 'append_file',
      description: 'Append text to the end of an existing text file without rewriting the rest of it.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: PATH_DESCRIPTION },
          content: { type: 'string', description: 'Text to append.' },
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
      description:
        'Search file contents (not file names or line numbers) and return path:line: text rows. Literal by default; regex, case sensitivity, whole-word matching and a file/directory scope are optional. Use find_files to match file names. Repeating a search with near-identical text is blocked.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text or regular expression to find.' },
          path: { type: 'string', description: 'Only search this file or directory prefix. Omit to search the workspace.' },
          regex: { type: 'boolean', description: 'Treat query as a JavaScript regular expression instead of literal text.' },
          case_sensitive: { type: 'boolean', description: 'Match case exactly. Defaults to false.' },
          whole_word: { type: 'boolean', description: 'Only match whole words. Defaults to false.' },
          max_results: { type: 'number', minimum: 1, maximum: 200, description: 'Maximum matching lines to return. Defaults to 50.' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'file_info',
      description:
        'Get metadata for a file or folder: type, size, line count for loaded text, binary/dirty/loaded flags, modification time, or child count for folders.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: PATH_DESCRIPTION },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_directory',
      description: 'Create a folder, including any missing parent folders. It is safe to call when the folder already exists.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: PATH_DESCRIPTION },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_file',
      description: 'Permanently delete one file from the workspace and its backing folder, if any. This cannot be undone.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: PATH_DESCRIPTION },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_directory',
      description:
        'Delete a folder. Non-empty folders require recursive: true, which permanently deletes everything inside. This cannot be undone.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: PATH_DESCRIPTION },
          recursive: { type: 'boolean', description: 'Required to delete a folder that contains files or subfolders.' },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'move_path',
      description:
        'Move or rename a file or folder to a new workspace path. Parent folders at the destination are created automatically. The destination must not already exist.',
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string', description: PATH_DESCRIPTION },
          destination: { type: 'string', description: 'New workspace-relative path, including the new name.' },
        },
        required: ['source', 'destination'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'copy_path',
      description:
        'Copy a file or folder (including its contents) to a new workspace path. Parent folders are created automatically. The destination must not already exist.',
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string', description: PATH_DESCRIPTION },
          destination: { type: 'string', description: 'Destination workspace-relative path, including the new name.' },
        },
        required: ['source', 'destination'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'rename_file',
      description:
        'Rename a file or folder within its current parent folder. Use move_path to move it to a different folder.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: PATH_DESCRIPTION },
          newName: { type: 'string', description: 'New plain name, without directory separators.' },
        },
        required: ['path', 'newName'],
        additionalProperties: false,
      },
    },
  },
] as const