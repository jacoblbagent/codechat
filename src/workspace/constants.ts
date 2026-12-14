
export const BINARY_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico', 'bmp', 'tiff',
  'mp3', 'wav', 'ogg', 'flac', 'm4a', 'mp4', 'mov', 'webm', 'mkv', 'avi',
  'zip', 'gz', 'tar', 'rar', '7z', 'bz2', 'xz',
  'pdf', 'woff', 'woff2', 'ttf', 'otf', 'eot',
  'exe', 'dll', 'so', 'dylib', 'bin', 'wasm', 'class', 'jar',
  'db', 'sqlite', 'sqlite3', 'lock', 'pyc',
])

export const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', 'target', '.venv',
  'venv', '__pycache__', '.cache', 'coverage', '.turbo', '.gradle',
])

export const MAX_BYTES = 512 * 1024

export const DB_NAME = 'codechat.fs'
export const DB_VERSION = 1
export const STORE = 'handles'
export const WORKSPACE_KEY = 'lastWorkspace'
