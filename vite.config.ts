import { defineConfig } from 'vite'
import { hostFs } from './host-fs-server'
import { hostPty } from './host-pty'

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
  },
}

export default defineConfig({
  base: process.env.VITE_BASE ?? '/codechat/',
  // Dev-only bridge to this machine's filesystem, so folders here can be
  // opened by path (and over Tailscale, where the picker browses the client).
  plugins: [hostFs(), hostPty()],
  // Pre-bundle Monaco in dev: the raw ESM graph is ~170 modules / ~30MB and
  // every one paid a Vite transform + round trip on each cold boot.
  optimizeDeps: {
    include: ['monaco-editor'],
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 5000,
  },
  server: {
    port: 5176,
    strictPort: false,
    host: 'localhost', // loopback only (box is rootless; avoid binding all interfaces)
    proxy: ollamaProxy,
    allowedHosts: [
      'jlb-hermes.tail1caa84.ts.net', // tailnet hostname for tailscale serve :5176
      '*.ts.net', // any Tailscale MagicDNS name reaching this box
    ],
  },
  preview: { port: 4176, proxy: ollamaProxy },
})
