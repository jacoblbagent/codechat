/**
 * WebSocket pty bridge for the dev server — the shell behind the IDE's
 * Terminal panel (Ctrl+`).
 *
 * Dev-server only (`apply: 'serve'`), like the /api/host/* filesystem bridge:
 * a static build has no server, so the panel simply never opens there. Every
 * connection spawns a login shell (`$SHELL -l`) under a real pty; the client
 * speaks a tiny protocol:
 *
 *   client -> server  BINARY  raw keystrokes (xterm onData, UTF-8)
 *   client -> server  TEXT    {"cols":N,"rows":N}  -> TIOCSWINSZ
 *   server -> client  BINARY  raw pty output
 *   server -> client  TEXT    {"exit":code} when the shell exits
 *
 * The same gates as the filesystem bridge apply: the path is confined to the
 * bridge root and a WebSocket whose Origin does not match the Host header is
 * refused, so a page on another origin cannot drive this shell.
 */

import * as os from 'node:os'
import * as path from 'node:path'
import * as pty from 'node-pty'
import { WebSocketServer, type WebSocket } from 'ws'
import type { Plugin } from 'vite'
import { confineToRoot, resolveSharedRoot } from './host-bridge.js'

const MAX_SESSIONS = 8

/**
 * Attach the pty websocket to any HTTP server (the Vite dev server, or the
 * embedded server the Electron shell runs). Handles only `/api/host/pty`
 * upgrades; everything else is left to the caller's own upgrade listeners.
 */
export function attachPty(server: { on(event: 'upgrade', listener: (request: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void): void }): void {
  let sessions = 0
  {
      const webSocketServer = new WebSocketServer({ noServer: true })

      server.on('upgrade', (request, socket, head) => {
        const wsUrl = new URL(request.url ?? '', 'http://localhost')
        const pathname = wsUrl.pathname.replace(/\/+$/, '')
        // Accept both /api/host/pty and the base-prefixed /codechat/api/host/pty.
        if (!pathname.endsWith('/api/host/pty')) return // not ours — let Vite HMR handle it

        // Same-origin only: the Origin host must match the Host header. No
        // Origin header (curl, wscat) is allowed — same trust as the fs bridge.
        const origin = request.headers.origin
        if (origin) {
          let originHost = ''
          try { originHost = new URL(origin).host } catch { /* reject below */ }
          if (!originHost || originHost !== request.headers.host) {
            socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
            socket.destroy()
            return
          }
        }
        if (sessions >= MAX_SESSIONS) {
          socket.write('HTTP/1.1 503 Too Many Sessions\r\n\r\n')
          socket.destroy()
          return
        }

        webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
          // Working directory: the folder the IDE has open when it came from
          // the bridge, else the bridge root. Confined like every other path.
          const root = resolveSharedRoot()
          const cwdParam = wsUrl.searchParams.get('cwd') ?? ''
          let workingDir = root
          if (cwdParam) {
            try { workingDir = confineToRoot(root, cwdParam) } catch { workingDir = root }
          }

          const shell = process.env.SHELL || '/bin/bash'
          let child: pty.IPty
          try {
            child = pty.spawn(shell, ['-l'], {
              name: 'xterm-256color',
              cols: 80,
              rows: 24,
              cwd: workingDir,
              env: { ...process.env, TERM: 'xterm-256color' } as Record<string, string>,
            })
          } catch (err) {
            webSocket.send(JSON.stringify({ exit: -1, error: String(err) }))
            webSocket.close()
            return
          }
          sessions += 1

          child.onData((dataChunk) => { if (webSocket.readyState === webSocket.OPEN) webSocket.send(dataChunk) })
          child.onExit(({ exitCode }) => {
            sessions -= 1
            if (webSocket.readyState === webSocket.OPEN) webSocket.send(JSON.stringify({ exit: exitCode }))
            webSocket.close()
          })
          webSocket.on('message', (data, isBinaryMsg) => {
            // ws hands us a Buffer for both frame types — trust only the opcode.
            if (isBinaryMsg) {
              const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)
              child.write(buffer.toString('utf8'))
              return
            }
            try {
              const message = JSON.parse(String(data)) as { cols?: number; rows?: number }
              const cols = Math.floor(Number(message.cols)), rows = Math.floor(Number(message.rows))
              if (Number.isFinite(cols) && Number.isFinite(rows) && cols > 0 && rows > 0 && cols <= 1000 && rows <= 1000) {
                child.resize(cols, rows)
              }
            } catch { /* not a control frame — ignore */ }
          })
          webSocket.on('close', () => { try { child.kill() } catch { /* already gone */ } })
          webSocket.on('error', () => { try { child.kill() } catch { /* already gone */ } })
        })
      })
  }
}

export function hostPty(): Plugin {
  return {
    name: 'codechat-host-pty',
    apply: 'serve',
    configureServer(server) {
      if (server.httpServer) attachPty(server.httpServer)
    },
  }
}
