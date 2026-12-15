import { defineConfig } from 'vite'
import { hostFsPlugin } from './server/host-bridge'
import { hostPty } from './server/terminal-bridge'

/**
 * `base` must match the GitHub Pages project path (https://<user>.github.io/codechat/).
 * Override with VITE_BASE=/ for a root-domain deploy.
 */
// The browser talks to Ollama through the dev/preview server, not directly:
// a page served over the tailnet cannot reach 127.0.0.1 on this machine, and
// cross-origin fetches to :11434 would need OLLAMA_ORIGINS set on the daemon.
// Proxying keeps it same-origin on every path the app is served from.
const ollamaProxy = {
  '/ollama': {
    target: 'http://127.0.0.1:11434',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/ollama/, ''),
    // Ollama rejects POSTs whose Origin is not a loopback origin (403), which
    // is what a tailnet page sends. The proxy is the server side of the
    // conversation, so drop Origin entirely — same as a curl client.
    configure: (proxy: { on: (event: string, cb: (req: { removeHeader: (name: string) => void }) => void) => void }) => {
      proxy.on('proxyReq', (proxyReq) => {
        proxyReq.removeHeader('origin')
      })
    },
  },
}

export default defineConfig({
  base: process.env.VITE_BASE ?? '/codechat/',
  // Dev-only bridge to this machine's filesystem, so folders here can be
  // opened by path (and over Tailscale, where the picker browses the client).
  plugins: [hostFsPlugin(), hostPty()],
  // Pre-bundle Monaco in dev: the raw ESM graph is ~170 modules / ~30MB and
  // every one paid a Vite transform + round trip on each cold boot.
  optimizeDeps: {
    include: ['monaco-editor'],
  },
  build: {
    target: 'es2022',
    // Source maps inline the dev-only host bridge's sources, which the static
    // gate correctly treats as a leak. Ship executable assets only.
    sourcemap: false,
    chunkSizeWarningLimit: 5000,
  },
  server: {
    port: 5176,
    strictPort: false,
    host: 'localhost', // loopback only (box is rootless; avoid binding all interfaces)
    // Don't auto-reload or auto-restart mid-session: a config change or source
    // edit otherwise triggers a full dev-server restart / HMR page reload that
    // drops the user's screen. The app offers a manual reload button instead.
    hmr: false,
    proxy: ollamaProxy,
    allowedHosts: [
      'jlb-hermes.tail1caa84.ts.net', // tailnet hostname for tailscale serve :5176
      '*.ts.net', // any Tailscale MagicDNS name reaching this box
    ],
  },
  preview: { port: 4176, proxy: ollamaProxy },
})
