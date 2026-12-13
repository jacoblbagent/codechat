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
export function attachPty(server: { on(event: 'upgrade', listener: (req: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void): void }): void {
  let sessions = 0
  {
      const wss = new WebSocketServer({ noServer: true })

      server.on('upgrade', (req, socket, head) => {
        const url = new URL(req.url ?? '', 'http://localhost')
        const pathname = url.pathname.replace(/\/+$/, '')
        // Accept both /api/host/pty and the base-prefixed /codechat/api/host/pty.
        if (!pathname.endsWith('/api/host/pty')) return // not ours — let Vite HMR handle it

        // Same-origin only: the Origin host must match the Host header. No
        // Origin header (curl, wscat) is allowed — same trust as the fs bridge.
        const origin = req.headers.origin
        if (origin) {
          let originHost = ''
          try { originHost = new URL(origin).host } catch { /* reject below */ }
          if (!originHost || originHost !== req.headers.host) {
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

        wss.handleUpgrade(req, socket, head, (ws) => {
          // Working directory: the folder the IDE has open when it came from
          // the bridge, else the bridge root. Confined like every other path.
          const root = resolveSharedRoot()
          const cwdParam = url.searchParams.get('cwd') ?? ''
          let cwd = root
          if (cwdParam) {
            try { cwd = confineToRoot(root, cwdParam) } catch { cwd = root }
          }

          const shell = process.env.SHELL || '/bin/bash'
          let child: pty.IPty
          try {
            child = pty.spawn(shell, ['-l'], {
              name: 'xterm-256color',
              cols: 80,
              rows: 24,
              cwd,
              env: { ...process.env, TERM: 'xterm-256color' } as Record<string, string>,
            })
          } catch (err) {
            ws.send(JSON.stringify({ exit: -1, error: String(err) }))
            ws.close()
            return
          }
          sessions += 1

          child.onData((d) => { if (ws.readyState === ws.OPEN) ws.send(d) })
          child.onExit(({ exitCode }) => {
            sessions -= 1
            if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ exit: exitCode }))
            ws.close()
          })
          ws.on('message', (data, isBinaryMsg) => {
            // ws hands us a Buffer for both frame types — trust only the opcode.
            if (isBinaryMsg) {
              const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)
              child.write(buf.toString('utf8'))
              return
            }
            try {
              const msg = JSON.parse(String(data)) as { cols?: number; rows?: number }
              const cols = Math.floor(Number(msg.cols)), rows = Math.floor(Number(msg.rows))
              if (Number.isFinite(cols) && Number.isFinite(rows) && cols > 0 && rows > 0 && cols <= 1000 && rows <= 1000) {
                child.resize(cols, rows)
              }
            } catch { /* not a control frame — ignore */ }
          })
          ws.on('close', () => { try { child.kill() } catch { /* already gone */ } })
          ws.on('error', () => { try { child.kill() } catch { /* already gone */ } })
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
