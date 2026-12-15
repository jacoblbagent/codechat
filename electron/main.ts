/**
 * CodeChat desktop shell.
 *
 * No preload, no nodeIntegration: the renderer is the same static bundle the
 * browser build ships, talking to this machine through a loopback-only
 * server on 127.0.0.1 (random port) that this process runs:
 *
 *   /codechat/...     static files from dist-electron/ (built with vite --mode development,
 *                     so the dev-only host bridge and terminal are included)
 *   /api/host/*       same handlers the Vite dev server uses (server/host-bridge.ts)
 *   /api/host/pty     web-pty shell (server/terminal-bridge.ts, attached to this server)
 *   /ollama/*         streaming proxy to the local Ollama daemon (Origin stripped,
 *                     same trick as the vite dev proxy)
 *
 * Nothing listens on a non-loopback interface; a random port plus an
 * Origin-must-match-Host check keeps other web pages from driving the shell.
 */
import { app, BrowserWindow, ipcMain } from 'electron'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import * as http from 'node:http'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { handleHostRequest } from '../server/host-bridge.js'
import { attachPty } from '../server/terminal-bridge.js'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
}

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '../../..')
const DIST = path.join(REPO_ROOT, 'dist-electron')
const BASE = '/codechat/'
/** Loopback port the shell serves on. Fixed so the origin — and with it the
 *  renderer's localStorage (open tabs, theme, chat) — survives restarts; a
 *  random port made every launch a fresh origin and the session restore had
 *  nothing to restore from. Falls back to a random port if this one is taken. */
const FIXED_PORT = 17654

/** Newest mtime anywhere in the source tree the desktop bundle is built from.
 *  Compared against the build output, this says whether the running app is stale. */
const WATCH = ['src', 'index.html', 'server', 'vite.config.ts', 'package.json', 'electron']

function newestSourceMtime(): number {
  let newest = 0
  const walk = (p: string): void => {
    let st: fs.Stats
    try { st = fs.statSync(p) } catch { return }
    if (st.isDirectory()) {
      // dist/ holds build output (this file's own compilation), not source.
      for (const entry of fs.readdirSync(p)) {
        if (entry === 'dist' || entry === 'node_modules') continue
        walk(path.join(p, entry))
      }
      return
    }
    if (st.mtimeMs > newest) newest = st.mtimeMs
  }
  for (const rel of WATCH) walk(path.join(REPO_ROOT, rel))
  return newest
}

function buildMtime(): number {
  try { return fs.statSync(path.join(DIST, 'index.html')).mtimeMs } catch { return 0 }
}
const OLLAMA = { host: '127.0.0.1', port: 11434 }

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = typeof body === 'string' ? body : JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(payload)
}

/** 403 when an Origin header is present and does not match the Host we served. */
function originOk(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin) return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, url: URL): void {
  let pathname = decodeURIComponent(url.pathname)
  if (pathname === '/' || pathname === BASE.slice(0, -1)) {
    res.writeHead(302, { Location: BASE })
    res.end()
    return
  }
  if (pathname.startsWith(BASE)) pathname = pathname.slice(BASE.length)
  const file = path.normalize(path.join(DIST, pathname))
  if (file !== DIST && !file.startsWith(DIST + path.sep)) {
    send(res, 403, { error: 'Forbidden' })
    return
  }
  let target = file
  try {
    const stat = fs.statSync(target)
    if (stat.isDirectory()) target = path.join(target, 'index.html')
    const body = fs.readFileSync(target)
    const ext = path.extname(target).toLowerCase()
    res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' })
    res.end(body)
  } catch {
    send(res, 404, { error: 'Not found' })
  }
}

function proxyOllama(req: http.IncomingMessage, res: http.ServerResponse, url: URL): void {
  const { host: _h, origin: _o, connection: _c, 'keep-alive': _ka, ...rest } = req.headers
  const upstream = http.request(
    {
      host: OLLAMA.host,
      port: OLLAMA.port,
      method: req.method,
      path: url.pathname.replace(/^\/ollama/, '') + url.search,
      headers: { ...rest, host: `${OLLAMA.host}:${OLLAMA.port}` },
      // No socket timeout: a big model + agent context can sit silent for
      // minutes before the first token. The client aborts when it wants to.
    },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers)
      up.pipe(res)
    },
  )
  upstream.on('error', (err) => {
    if (!res.headersSent) send(res, 502, { error: `Ollama unreachable: ${err.message}` })
    else res.end()
  })
  req.pipe(upstream)
}

function createAppServer(): http.Server {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const pathname = url.pathname

    if (pathname.startsWith('/api/host/') || pathname.startsWith(`${BASE}api/host/`)) {
      if (!originOk(req)) { send(res, 403, { error: 'Forbidden' }); return }
      const rel = pathname.startsWith('/api/host/') ? pathname.slice('/api/host/'.length) : pathname.slice(`${BASE}api/host/`.length)
      const action = rel.replace(/\/$/, '')
      handleHostRequest(req, res, url, action).then(
        (handled) => { if (!handled) send(res, 404, { error: `Unknown host action: ${action}` }) },
        (err: any) => send(res, typeof err?.status === 'number' ? err.status : 500, { error: err?.message ?? 'Host filesystem error' }),
      )
      return
    }
    if (pathname === '/ollama' || pathname.startsWith('/ollama/')) {
      if (!originOk(req)) { send(res, 403, { error: 'Forbidden' }); return }
      proxyOllama(req, res, url)
      return
    }
    serveStatic(req, res, url)
  })
  attachPty(server)
  return server
}

let port = 0
const windows = new Set<BrowserWindow>()

/* Per-window state, captured before a relaunch so every window comes back to
   the same folder with the same tabs and active file. Plain JSON on disk: the
   renderer can't survive a relaunch, so the snapshot lives between the two
   processes. Deleted once the restored windows come up. */
interface WindowSnapshot {
  hostPath: string | null
  rootName?: string
  tabs?: string[]
  active?: string | null
}

const snapshotFile = (): string => path.join(app.getPath('userData'), 'relaunch-windows.json')

function readSnapshot(): WindowSnapshot[] | null {
  try {
    const raw = JSON.parse(fs.readFileSync(snapshotFile(), 'utf8'))
    return Array.isArray(raw) && raw.length ? (raw as WindowSnapshot[]) : null
  } catch { return null }
}

function writeSnapshot(states: WindowSnapshot[]): void {
  try {
    fs.mkdirSync(path.dirname(snapshotFile()), { recursive: true })
    fs.writeFileSync(snapshotFile(), JSON.stringify(states), 'utf8')
  } catch { /* a snapshot that can't be written just means windows don't restore */ }
}

function clearSnapshot(): void {
  try { fs.rmSync(snapshotFile(), { force: true }) } catch { /* nothing to clear */ }
}

/** Ask every window for its workspace state (one-shot, see restore-state IPC). */
async function captureWindows(): Promise<WindowSnapshot[]> {
  const out: WindowSnapshot[] = []
  for (const win of windows) {
    if (win.isDestroyed()) continue
    try {
      const state = await Promise.race([
        win.webContents.executeJavaScript('typeof window !== "undefined" && window.codechatShellState ? window.codechatShellState() : null'),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
      ])
      if (state && (state as WindowSnapshot).hostPath) out.push(state as WindowSnapshot)
    } catch { /* a window that can't answer is skipped — it reopens normally */ }
  }
  return out
}

function createWindow(restore?: WindowSnapshot, fresh = false): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#282c34',
    icon: path.resolve(HERE, '../../icon.png'),
    frame: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(HERE, '../../preload.cjs'),
    },
  })
  windows.add(win)
  win.on('closed', () => { windows.delete(win) })

  // Ctrl+Shift+I (and F12): Inspect Element. The frameless shell has no default
  // accelerator, so force it at the browser-window level instead of relying on
  // the renderer falling through to the browser default.
  win.webContents.on('before-input-event', (e, input) => {
    const mod = input.control || input.meta
    if (!mod || input.alt) return
    if (input.shift && input.key.toLowerCase() === 'i') {
      e.preventDefault()
      win.webContents.toggleDevTools()
      return
    }
    if (input.key === 'F12') {
      e.preventDefault()
      win.webContents.toggleDevTools()
    }
  })

  if (restore) (win as any)._restoreState = restore
  const url = `http://127.0.0.1:${port}${BASE}${fresh ? '?fresh=1' : ''}`
  void win.loadURL(url)
  return win
}

async function main(): Promise<void> {
  const gotLock = app.requestSingleInstanceLock()
  if (!gotLock) { app.quit(); return }
  // Dock icon clicks do NOT re-launch the app (they focus the running instance),
  // so a second-instance event means "launch a new window" — GNOME's right-click
  // "New Window" item, the desktop-file action, or any other re-launch.
  app.on('second-instance', () => {
    if (app.isReady()) createWindow(undefined, true)
    else app.whenReady().then(() => createWindow(undefined, true))
  })

  const server = createAppServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        // Someone else holds the fixed port; degrade to a random one (session
        // persistence is lost for this run, same as before).
        server.listen(0, '127.0.0.1', resolve)
      } else reject(err)
    })
    server.listen(FIXED_PORT, '127.0.0.1', resolve)
  })
  port = (server.address() as import('node:net').AddressInfo).port

  app.whenReady().then(() => {
    const snapshot = readSnapshot()
    if (snapshot) {
      clearSnapshot()
      for (const state of snapshot) createWindow(state)
      return
    }
    createWindow()
  })

  process.on('uncaughtException', (err) => {
  try { fs.appendFileSync('/tmp/codechat-electron-error.log', `${new Date().toISOString()} ${err.stack ?? err}\n`) } catch { /* nowhere to write */ }
})

// ── Desktop shell IPC (the renderer's outdated-build popup) ─────────

function runBuild(): Promise<{ ok: boolean; tail: string }> {
  return new Promise((resolve) => {
    const child = spawn('npm', ['run', 'build:electron'], { cwd: REPO_ROOT })
    let tail = ''
    const keep = (chunk: Buffer): void => { tail = (tail + chunk.toString()).slice(-4000) }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    child.on('error', (err) => resolve({ ok: false, tail: String(err) }))
    child.on('close', (code) => resolve({ ok: code === 0, tail }))
  })
}

function relaunchSoon(): void {
  setImmediate(() => { app.relaunch(); app.exit(0) })
}

ipcMain.handle('shell:status', () => {
  const built = buildMtime()
  const source = newestSourceMtime()
  return { outdated: built === 0 || source > built, builtAt: built || null }
})

ipcMain.handle('shell:rebuild', async () => {
  const snapshot = await captureWindows()
  const result = await runBuild()
  if (!result.ok) return { ok: false, error: result.tail.trim() || 'build failed' }
  if (snapshot.length) writeSnapshot(snapshot)
  relaunchSoon()
  return { ok: true }
})

ipcMain.handle('shell:relaunch', async () => {
  const snapshot = await captureWindows()
  if (snapshot.length) writeSnapshot(snapshot)
  relaunchSoon()
  return { ok: true }
})

// One-shot: the renderer asks for this window's restore state once, at boot.
// The snapshot is consumed on the first read so a re-render can't double-apply.
ipcMain.handle('shell:restore-state', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  const raw = win ? (win as any)._restoreState : undefined
  if (win) delete (win as any)._restoreState
  if (!raw || !raw.hostPath) return null
  return raw
})

// Frameless window controls, wired to the in-app title bar buttons.
ipcMain.on('shell:minimize', (event) => { BrowserWindow.fromWebContents(event.sender)?.minimize() })
ipcMain.on('shell:toggle-maximize', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win) return
  if (win.isMaximized()) win.unmaximize()
  else win.maximize()
})
ipcMain.on('shell:close', (event) => { BrowserWindow.fromWebContents(event.sender)?.close() })

ipcMain.on('shell:new-window', () => { if (app.isReady()) createWindow(undefined, true) })

app.on('window-all-closed', () => { app.quit() })
}

void main()
