/**
 * Integrated terminal — a real login shell (pty over WebSocket) behind the
 * dev server's pty websocket route, toggled with Ctrl+`.
 *
 * Dev-server only, like the rest of the host bridge: main.ts loads this
 * module through `import()` inside an `import.meta.env.DEV` branch, so a
 * static build never bundles it. The panel markup lives in index.html and
 * stays hidden there; this module owns showing, hiding and wiring it.
 *
 * Protocol (matches terminal-bridge.ts): binary frames both ways carry raw bytes;
 * text frames client->server are {"cols","rows"} resize requests; text frames
 * server->client carrying {"exit":code} mean the shell ended.
 */

import type { Terminal } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'

let emu: Terminal | null = null
let fit: FitAddon | null = null
let ws: WebSocket | null = null
let dead = false
let built = false
let lastCwd = ''
let opening: Promise<void> | null = null

const $ = (id: string) => document.getElementById(id)

function panel(): HTMLElement | null { return $('terminal-panel') }
function hostEl(): HTMLElement | null { return $('terminal-host') }

function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}

async function build(): Promise<void> {
  const host = hostEl()
  if (!host) return
  const [{ Terminal }, { FitAddon }] = await Promise.all([
    import('@xterm/xterm'),
    import('@xterm/addon-fit'),
    import('@xterm/xterm/css/xterm.css'),
  ])
  emu = new Terminal({
    cursorBlink: true,
    fontSize: 12.5,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    scrollback: 5000,
    theme: {
      background: cssVar('--bg', '#21252b'),
      foreground: cssVar('--fg', '#abb2bf'),
      cursor: cssVar('--blue', '#61afef'),
      selectionBackground: 'rgba(97, 175, 239, 0.3)',
    },
  })
  fit = new FitAddon()
  emu.loadAddon(fit)
  emu.open(host)
  emu.onData((d) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(new TextEncoder().encode(d))
  })
  emu.onResize(({ cols, rows }) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ cols, rows }))
  })
  built = true
}

function connect(cwd: string): void {
  if (!emu) return
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  const base = import.meta.env.BASE_URL.replace(/\/$/, '')
  const url = `${proto}://${location.host}${base}/api/host/pty?cwd=${encodeURIComponent(cwd)}`
  ws = new WebSocket(url)
  ws.binaryType = 'arraybuffer'
  ws.onmessage = (ev) => {
    if (typeof ev.data === 'string') {
      try {
        const msg = JSON.parse(ev.data) as { exit?: number }
        if (typeof msg.exit === 'number') {
          dead = true
          emu?.write(`\r\n\x1b[90m[shell exited (${msg.exit}) — Ctrl+Backquote toggles]\x1b[0m\r\n`)
          return
        }
      } catch { /* not a control frame — fall through */ }
      emu?.write(ev.data)
      return
    }
    emu?.write(new Uint8Array(ev.data as ArrayBuffer))
  }
  ws.onclose = () => { /* shell death is reported by the exit frame; nothing to do */ }
}

function doFit(): void {
  try { fit?.fit() } catch { /* hidden or zero-size host */ }
}

async function openPanel(cwd: string): Promise<void> {
  lastCwd = cwd
  if (!built) await build()
  const p = panel()
  if (!p || !emu) return
  // A shell that exited leaves a dead emulator; rebuild so reopening works.
  if (dead) {
    emu.dispose()
    emu = null
    built = false
    hostEl()!.innerHTML = ''
    await build()
    dead = false
  }
  p.classList.remove('is-hidden')
  if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) connect(cwd)
  // Fit only after the panel is laid out, then again once the font lands.
  requestAnimationFrame(doFit)
  window.setTimeout(doFit, 60)
  emu?.focus()
}

export function closeTerminal(): void {
  // Hide, never kill: the shell keeps running so a build survives a mis-toggle.
  panel()?.classList.add('is-hidden')
}

export function isTerminalOpen(): boolean {
  const p = panel()
  return !!p && !p.classList.contains('is-hidden')
}

/** Toggle the panel. `cwd` is the workspace root when it came from the bridge, else ''. */
export async function toggleTerminal(cwd: string): Promise<void> {
  if (isTerminalOpen()) { closeTerminal(); return }
  opening ??= openPanel(cwd).finally(() => { opening = null })
  await opening
}

/** Kill the shell and reopen a fresh one at the same cwd. */
export async function restartTerminal(): Promise<void> {
  if (ws && ws.readyState === WebSocket.OPEN) ws.close()
  dead = true
  const wasOpen = isTerminalOpen()
  if (wasOpen) {
    panel()?.classList.add('is-hidden')
    await openPanel(lastCwd)
  }
}

/** Wire the grab handle, close button and window resize. Idempotent. */
let wired = false
export function wireTerminal(): void {
  if (wired) return
  wired = true
  const p = panel()
  const grab = $('terminal-grab')
  const closeBtn = $('terminal-close')
  const restart = $('terminal-restart')
  closeBtn?.addEventListener('click', () => closeTerminal())
  restart?.addEventListener('click', () => { void restartTerminal() })
  if (grab && p) {
    grab.addEventListener('pointerdown', (ev) => {
      ev.preventDefault()
      grab.setPointerCapture(ev.pointerId)
      const startY = ev.clientY
      const startH = p.getBoundingClientRect().height
      const move = (e: PointerEvent) => {
        const next = Math.min(Math.max(startH + (startY - e.clientY), 120), Math.round(window.innerHeight * 0.7))
        p.style.height = `${next}px`
        doFit()
      }
      const up = () => {
        grab.removeEventListener('pointermove', move)
        grab.removeEventListener('pointerup', up)
        doFit()
      }
      grab.addEventListener('pointermove', move)
      grab.addEventListener('pointerup', up)
    })
  }
  window.addEventListener('resize', () => { if (isTerminalOpen()) doFit() })
}
