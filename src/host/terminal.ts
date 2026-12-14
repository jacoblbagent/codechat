
import type { Terminal } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'

let terminalInstance: Terminal | null = null
let fitAddon: FitAddon | null = null
let socket: WebSocket | null = null
let dead = false
let built = false
let lastCwd = ''
let opening: Promise<void> | null = null

const byId = (elementId: string) => document.getElementById(elementId)

function panel(): HTMLElement | null { return byId('terminal-panel') }
function hostEl(): HTMLElement | null { return byId('terminal-host') }

function cssVar(name: string, fallback: string): string {
  const cssValue = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return cssValue || fallback
}

async function build(): Promise<void> {
  const host = hostEl()
  if (!host) return
  const [{ Terminal }, { FitAddon }] = await Promise.all([
    import('@xterm/xterm'),
    import('@xterm/addon-fit'),
    import('@xterm/xterm/css/xterm.css'),
  ])
  terminalInstance = new Terminal({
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
  fitAddon = new FitAddon()
  terminalInstance.loadAddon(fitAddon)
  terminalInstance.open(host)
  terminalInstance.onData((data) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(new TextEncoder().encode(data))
  })
  terminalInstance.onResize(({ cols, rows }) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ cols, rows }))
  })
  built = true
}

function connect(workingDirectory: string): void {
  if (!terminalInstance) return
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  const base = import.meta.env.BASE_URL.replace(/\/$/, '')
  const socketUrl = `${proto}://${location.host}${base}/api/host/pty?cwd=${encodeURIComponent(workingDirectory)}`
  socket = new WebSocket(socketUrl)
  socket.binaryType = 'arraybuffer'
  socket.onmessage = (event) => {
    if (typeof event.data === 'string') {
      try {
        const message = JSON.parse(event.data) as { exit?: number }
        if (typeof message.exit === 'number') {
          dead = true
          terminalInstance?.write(`\r\n\x1b[90m[shell exited (${message.exit}) — Ctrl+Backquote toggles]\x1b[0m\r\n`)
          return
        }
      } catch { }
      terminalInstance?.write(event.data)
      return
    }
    terminalInstance?.write(new Uint8Array(event.data as ArrayBuffer))
  }
  socket.onclose = () => { }
}

function doFit(): void {
  try { fitAddon?.fit() } catch { }
}

async function openPanel(workingDirectory: string): Promise<void> {
  lastCwd = workingDirectory
  if (!built) await build()
  const panelElement = panel()
  if (!panelElement || !terminalInstance) return
  if (dead) {
    terminalInstance.dispose()
    terminalInstance = null
    built = false
    hostEl()!.innerHTML = ''
    await build()
    dead = false
  }
  panelElement.classList.remove('is-hidden')
  if (!socket || socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) connect(workingDirectory)
  requestAnimationFrame(doFit)
  window.setTimeout(doFit, 60)
  terminalInstance?.focus()
}

export function closeTerminal(): void {
  panel()?.classList.add('is-hidden')
}

export function isTerminalOpen(): boolean {
  const panelElement = panel()
  return !!panelElement && !panelElement.classList.contains('is-hidden')
}

export async function toggleTerminal(workingDirectory: string): Promise<void> {
  if (isTerminalOpen()) { closeTerminal(); return }
  opening ??= openPanel(workingDirectory).finally(() => { opening = null })
  await opening
}

export async function restartTerminal(): Promise<void> {
  if (socket && socket.readyState === WebSocket.OPEN) socket.close()
  dead = true
  const wasOpen = isTerminalOpen()
  if (wasOpen) {
    panel()?.classList.add('is-hidden')
    await openPanel(lastCwd)
  }
}

let wired = false
export function wireTerminal(): void {
  if (wired) return
  wired = true
  const panelElement = panel()
  const grab = byId('terminal-grab')
  const closeBtn = byId('terminal-close')
  const restart = byId('terminal-restart')
  closeBtn?.addEventListener('click', () => closeTerminal())
  restart?.addEventListener('click', () => { void restartTerminal() })
  if (grab && panelElement) {
    grab.addEventListener('pointerdown', (event) => {
      event.preventDefault()
      grab.setPointerCapture(event.pointerId)
      const startY = event.clientY
      const startH = panelElement.getBoundingClientRect().height
      const move = (e: PointerEvent) => {
        const next = Math.min(Math.max(startH + (startY - e.clientY), 120), Math.round(window.innerHeight * 0.7))
        panelElement.style.height = `${next}px`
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
