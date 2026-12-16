/**
 * Large modal rendering an interactive layered architecture schematic for CodeChat.
 * Accessible from the `?` button above Settings in the left activity bar.
 */

interface ArchNodeInfo {
  id: string
  title: string
  layer: string
  summary: string
  modules: string[]
  flows: string[]
}

const ARCH_NODES: Record<string, ArchNodeInfo> = {
  'cmd-keymap': {
    id: 'cmd-keymap',
    title: 'Commands & Keymap',
    layer: 'Control & Configuration Layer',
    summary: 'Global keyboard shortcuts (Ctrl+P, Ctrl+S, Ctrl+L, Ctrl+`, Ctrl+,), application menubar, and Quick Open palette.',
    modules: ['src/app/keymap.ts', 'src/app/commands.ts', 'src/quick-open/'],
    flows: ['Dispatches editor, file, and chat actions into the IDE core'],
  },
  'settings-themes': {
    id: 'settings-themes',
    title: 'Settings UI & settings.json',
    layer: 'Control & Configuration Layer',
    summary: 'Dual-synced Settings page and raw JSON editor controlling Monaco options, Ollama model/reasoning/num_ctx, and One Dark Pro light/dark themes.',
    modules: ['src/settings/settings.ts', 'src/settings/settings-json.ts', 'src/settings/'],
    flows: ['Persists preferences to localStorage and live-updates Monaco + Chat config'],
  },
  'layout-shell': {
    id: 'layout-shell',
    title: 'Layout, Tabs & Window Shell',
    layer: 'Control & Configuration Layer',
    summary: 'Pane resizers, collapsible sidebar/chat drawers, editor tab strip, toast notifications, and Electron frameless window controls.',
    modules: ['src/layout/', 'src/tabs/', 'src/app/shell.ts', 'src/ui/'],
    flows: ['Coordinates workbench geometry, tab sessions, and desktop shell IPC'],
  },
  'target-static': {
    id: 'target-static',
    title: 'Static Web App (GitHub Pages)',
    layer: 'Runtime Targets',
    summary: 'Zero-backend static bundle built with Vite. Opens local folders via the browser File System Access API and talks directly to Ollama.',
    modules: ['vite.config.ts', 'scripts/assert-static-clean.mjs'],
    flows: ['Pure browser execution; no host bridge or PTY server included in dist/'],
  },
  'target-dev': {
    id: 'target-dev',
    title: 'Vite Dev Server (Local / Tailnet)',
    layer: 'Runtime Targets',
    summary: 'Development server on :5176 with same-origin /ollama proxy (Origin stripped for Tailscale clients) plus dev-only FS and PTY plugins.',
    modules: ['vite.config.ts', 'server/host-bridge.ts', 'server/terminal-bridge.ts'],
    flows: ['Bridges remote tailnet browsers to this host filesystem, git, and Ollama'],
  },
  'target-electron': {
    id: 'target-electron',
    title: 'Electron Desktop Shell',
    layer: 'Runtime Targets',
    summary: 'Frameless desktop wrapper serving dist-electron/ over a loopback-only HTTP server (:17654) with the same FS, PTY, and Ollama proxies.',
    modules: ['electron/main.ts', 'electron/preload.cjs'],
    flows: ['Zero nodeIntegration in renderer; loopback origin preserves localStorage'],
  },
  'ui-monaco': {
    id: 'ui-monaco',
    title: 'Monaco & Workbench UI',
    layer: 'CodeChat IDE Core — UI Layer',
    summary: 'Monaco code & diff editor with semantic colours and cursor history, Explorer tree, workspace Search/Replace, Source Control, Markdown/HTML previews, and xterm.js terminal.',
    modules: ['src/monaco/', 'src/explorer/', 'src/search/', 'src/source-control/', 'src/host/terminal.ts'],
    flows: ['Primary presentation surface connecting user input to workspace, chat, and terminal'],
  },
  'app-chat': {
    id: 'app-chat',
    title: 'AI Chat & Context',
    layer: 'CodeChat IDE Core — Application Layer',
    summary: 'Multi-tab Ollama chat panel with NDJSON streaming, thinking-level & num_ctx controls, Ctrl+L context pins, @file mentions, image attachments, and session search.',
    modules: ['src/chats/panel.ts', 'src/chats/persistence.ts', 'src/ollama/ollama.ts', 'src/ollama/models.ts'],
    flows: ['Streams /api/chat from Ollama, syncs sessions to localStorage + bridge, invokes Agent tools'],
  },
  'app-agent': {
    id: 'app-agent',
    title: 'Agent Tool Runner',
    layer: 'CodeChat IDE Core — Application Layer',
    summary: 'Executes model tool calls (read, list, search, edit, create, rename, delete) against the workspace with a progress-aware loop guard and auto-save.',
    modules: ['src/agent/index.ts', 'src/chats/tool-guard.ts'],
    flows: ['Reads and patches In-Memory VFS models, records changed files, triggers disk saves'],
  },
  'app-workspace': {
    id: 'app-workspace',
    title: 'Workspace & File Ops',
    layer: 'CodeChat IDE Core — Application Layer',
    summary: 'Multi-root workspace state, file/folder creation, auto-save, disk refresh, workspace .codechat files, and browser/git diff tracking.',
    modules: ['src/workspace/', 'src/files/', 'src/source-control/scm.ts'],
    flows: ['Syncs In-Memory VFS with File System Access handles or the Host FS Bridge'],
  },
  'db-localstorage': {
    id: 'db-localstorage',
    title: 'localStorage',
    layer: 'CodeChat IDE Core — Storage Layer',
    summary: 'Per-origin browser storage for settings, UI layout/theme, open tab sessions, SCM commits, model cache, and chat transcripts.',
    modules: ['src/settings/settings.ts', 'src/tabs/session.ts', 'src/chats/persistence.ts'],
    flows: ['Instant boot hydration before first paint; chat sessions merge with host bridge in dev'],
  },
  'db-vfs': {
    id: 'db-vfs',
    title: 'In-Memory VFS & Models',
    layer: 'CodeChat IDE Core — Storage Layer',
    summary: 'Live map of open workspace files, original baselines for diff stats, dirty buffers, and Monaco ITextModel instances.',
    modules: ['src/workspace/', 'src/monaco/monaco.ts'],
    flows: ['Single source of truth shared by Monaco, Search, SCM, Workspace Ops, and Agent Tools'],
  },
  'db-indexeddb': {
    id: 'db-indexeddb',
    title: 'IndexedDB (codechat.fs)',
    layer: 'CodeChat IDE Core — Storage Layer',
    summary: 'Stores serialized FileSystemDirectoryHandle entries so static browser sessions can reopen the last local folder with one click.',
    modules: ['src/files/'],
    flows: ['Restores File System Access directory handles across browser reloads'],
  },
  'srv-ollama': {
    id: 'srv-ollama',
    title: 'Local Ollama Daemon (:11434)',
    layer: 'Local Runtime & Bridges',
    summary: 'Local LLM inference server. CodeChat uses native /api/chat (NDJSON streaming, real num_ctx, native thinking & tool_calls) and /api/tags.',
    modules: ['src/ollama/ollama.ts', 'src/ollama/context-insights.ts', 'vite.config.ts'],
    flows: ['Reached directly on loopback or via same-origin /ollama proxy on tailnet & Electron'],
  },
  'srv-pty': {
    id: 'srv-pty',
    title: 'WebSocket PTY Bridge',
    layer: 'Local Runtime & Bridges',
    summary: 'Spawns a real login shell ($SHELL -l) under node-pty and streams binary UTF-8 frames + JSON resize/exit messages to xterm.js.',
    modules: ['server/terminal-bridge.ts', 'src/host/terminal.ts'],
    flows: ['Dev & Electron only; same-origin Origin-vs-Host check with cwd confined to workspace root'],
  },
  'srv-host': {
    id: 'srv-host',
    title: 'Host FS & Git Bridge',
    layer: 'Local Runtime & Bridges',
    summary: 'HTTP middleware exposing host directory listings, file read/write/rename/delete, git status/diff/numstat, and chat session sync.',
    modules: ['server/host-bridge.ts', 'src/host/'],
    flows: ['Dev & Electron only; every path confined to $HOME (or CODECHAT_ROOT) via realpathSync'],
  },
  'ext-disk': {
    id: 'ext-disk',
    title: 'Host Filesystem & Git Repo',
    layer: 'External / Local Storage',
    summary: 'Project source trees on disk, .git repositories for live diff/numstat, and ~/.codechat/sessions.json for cross-origin chat sync.',
    modules: ['server/host-bridge.ts', 'src/host/git-stats.ts'],
    flows: ['Read/written via Host Bridge (dev/Electron) or browser File System Access API (static)'],
  },
}

const DEFAULT_HINT =
  'Click or hover any component in the diagram to inspect its modules and data flows.'

function buildDiagramSvg(): string {
  return `
<svg class="arch-svg" viewBox="0 0 1160 656" role="img" aria-label="CodeChat System Architecture Diagram" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <!-- Header bar gradients (inspired by classic layered architecture schematics) -->
    <linearGradient id="arch-grad-top" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="var(--arch-hdr-top-a)" />
      <stop offset="100%" stop-color="var(--arch-hdr-top-b)" />
    </linearGradient>
    <linearGradient id="arch-grad-left" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="var(--arch-hdr-left-a)" />
      <stop offset="100%" stop-color="var(--arch-hdr-left-b)" />
    </linearGradient>
    <linearGradient id="arch-grad-center" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="var(--arch-hdr-center-a)" />
      <stop offset="100%" stop-color="var(--arch-hdr-center-b)" />
    </linearGradient>
    <linearGradient id="arch-grad-right" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="var(--arch-hdr-right-a)" />
      <stop offset="100%" stop-color="var(--arch-hdr-right-b)" />
    </linearGradient>

    <!-- Clip paths for rounded top header strips -->
    <clipPath id="clip-top"><rect x="288" y="12" width="564" height="30" rx="14" /><rect x="288" y="26" width="564" height="16" /></clipPath>
    <clipPath id="clip-left"><rect x="14" y="198" width="206" height="30" rx="14" /><rect x="14" y="212" width="206" height="16" /></clipPath>
    <clipPath id="clip-center"><rect x="280" y="198" width="578" height="30" rx="14" /><rect x="280" y="212" width="578" height="16" /></clipPath>
    <clipPath id="clip-right"><rect x="894" y="198" width="252" height="30" rx="14" /><rect x="894" y="212" width="252" height="16" /></clipPath>

    <!-- Colored directional arrowheads -->
    <marker id="arr-blue" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
      <path d="M1 1.5 L9 5 L1 8.5 z" fill="var(--arch-arr-blue)" />
    </marker>
    <marker id="arr-green" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
      <path d="M1 1.5 L9 5 L1 8.5 z" fill="var(--arch-arr-green)" />
    </marker>
    <marker id="arr-cyan" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
      <path d="M1 1.5 L9 5 L1 8.5 z" fill="var(--arch-arr-cyan)" />
    </marker>
    <marker id="arr-orange" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
      <path d="M1 1.5 L9 5 L1 8.5 z" fill="var(--arch-arr-orange)" />
    </marker>
  </defs>

  <!-- ══════════ Group 1: Top — Workbench Controls ══════════ -->
  <g class="arch-group">
    <rect x="288" y="12" width="564" height="148" rx="14" class="arch-container" />
    <rect x="288" y="12" width="564" height="30" fill="url(#arch-grad-top)" clip-path="url(#clip-top)" />
    <line x1="288" y1="42" x2="852" y2="42" class="arch-container-line" />
    <text x="570" y="32" class="arch-group-title">Workbench Controls</text>
    <text x="570" y="60" class="arch-layer-sub">Control &amp; Configuration Layer</text>
  </g>

  <!-- ══════════ Group 2: Left — Runtime Targets ══════════ -->
  <g class="arch-group">
    <rect x="14" y="198" width="206" height="444" rx="14" class="arch-container" />
    <rect x="14" y="198" width="206" height="30" fill="url(#arch-grad-left)" clip-path="url(#clip-left)" />
    <line x1="14" y1="228" x2="220" y2="228" class="arch-container-line" />
    <text x="117" y="218" class="arch-group-title">Runtime Targets</text>
    <text x="117" y="247" class="arch-layer-sub">Delivery Layer</text>
  </g>

  <!-- ══════════ Group 3: Center — CodeChat IDE Core ══════════ -->
  <g class="arch-group">
    <rect x="280" y="198" width="578" height="444" rx="14" class="arch-container" />
    <rect x="280" y="198" width="578" height="30" fill="url(#arch-grad-center)" clip-path="url(#clip-center)" />
    <line x1="280" y1="228" x2="858" y2="228" class="arch-container-line" />
    <text x="569" y="218" class="arch-group-title">CodeChat IDE Core</text>

    <!-- Sub-layer dashed vertical dividers -->
    <line x1="418" y1="230" x2="418" y2="640" class="arch-divider" />
    <line x1="680" y1="230" x2="680" y2="640" class="arch-divider" />

    <text x="349" y="247" class="arch-layer-sub">UI Layer</text>
    <text x="549" y="247" class="arch-layer-sub">Application Layer</text>
    <text x="769" y="247" class="arch-layer-sub">Storage Layer</text>
  </g>

  <!-- ══════════ Group 4: Right — Local Runtime & Bridges ══════════ -->
  <g class="arch-group">
    <rect x="894" y="198" width="252" height="334" rx="14" class="arch-container" />
    <rect x="894" y="198" width="252" height="30" fill="url(#arch-grad-right)" clip-path="url(#clip-right)" />
    <line x1="894" y1="228" x2="1146" y2="228" class="arch-container-line" />
    <text x="1020" y="218" class="arch-group-title">Local Runtime &amp; Bridges</text>
    <text x="1020" y="247" class="arch-layer-sub">Host &amp; Inference Layer</text>
  </g>

  <!-- ══════════ Wide Double-Headed Block Arrows (Targets <-> Core UI) ══════════ -->
  <g class="arch-block-arrows" aria-hidden="true">
    <!-- Static Web App <-> UI -->
    <polygon points="208,314 222,299 222,307 294,307 294,299 308,314 294,329 294,321 222,321 222,329" class="arch-block-arrow" data-links="target-static ui-monaco" />
    <!-- Vite Dev <-> UI -->
    <polygon points="208,442 222,427 222,435 294,435 294,427 308,442 294,457 294,449 222,449 222,457" class="arch-block-arrow" data-links="target-dev ui-monaco" />
    <!-- Electron <-> UI -->
    <polygon points="208,570 222,555 222,563 294,563 294,555 308,570 294,585 294,577 222,577 222,585" class="arch-block-arrow" data-links="target-electron ui-monaco" />
  </g>

  <!-- ══════════ Directional Edges ══════════ -->
  <g class="arch-edges" fill="none">
    <!-- Top controls -> Core & Bridges -->
    <path d="M 386 144 L 460 196" class="arch-edge edge-cyan" marker-end="url(#arr-cyan)" data-links="cmd-keymap ui-monaco app-workspace" />
    <path d="M 570 144 L 570 196" class="arch-edge edge-cyan" marker-end="url(#arr-cyan)" data-links="settings-themes app-chat db-localstorage" />
    <path d="M 744 144 L 680 196" class="arch-edge edge-green" marker-end="url(#arr-green)" data-links="layout-shell ui-monaco" />
    <path d="M 770 144 L 998 196" class="arch-edge edge-green" marker-end="url(#arr-green)" data-links="layout-shell srv-host srv-pty" />

    <!-- UI Layer <-> Application Layer -->
    <path d="M 454 314 L 392 314" class="arch-edge edge-blue" marker-start="url(#arr-blue)" marker-end="url(#arr-blue)" data-links="ui-monaco app-chat" />
    <path d="M 454 442 L 392 442" class="arch-edge edge-green" marker-end="url(#arr-green)" data-links="ui-monaco app-agent" />
    <path d="M 392 562 L 454 562" class="arch-edge edge-green" marker-end="url(#arr-green)" data-links="ui-monaco app-workspace" />
    <path d="M 454 580 L 392 580" class="arch-edge edge-blue" marker-end="url(#arr-blue)" data-links="ui-monaco app-workspace" />

    <!-- Chat <-> Agent Tool Runner -->
    <path d="M 549 362 L 549 394" class="arch-edge edge-blue" marker-start="url(#arr-blue)" marker-end="url(#arr-blue)" data-links="app-chat app-agent" />

    <!-- Application Layer <-> Storage Layer -->
    <path d="M 644 314 L 708 314" class="arch-edge edge-green" marker-start="url(#arr-green)" marker-end="url(#arr-green)" data-links="app-chat db-localstorage" />
    <path d="M 644 442 L 708 442" class="arch-edge edge-green" marker-start="url(#arr-green)" marker-end="url(#arr-green)" data-links="app-agent db-vfs" />
    <path d="M 644 556 L 708 468" class="arch-edge edge-green" marker-start="url(#arr-green)" marker-end="url(#arr-green)" data-links="app-workspace db-vfs" />
    <path d="M 708 574 L 644 574" class="arch-edge edge-blue" marker-end="url(#arr-blue)" data-links="app-workspace db-indexeddb" />

    <!-- Core <-> Local Runtime & Bridges -->
    <!-- Chat <-> Ollama (/api/chat NDJSON stream) routed cleanly above localStorage -->
    <path d="M 644 278 L 670 278 L 670 258 L 876 258 L 876 294 L 912 294" class="arch-edge edge-blue" marker-start="url(#arr-blue)" marker-end="url(#arr-blue)" data-links="app-chat srv-ollama" />
    <!-- localStorage <-> Host Bridge (session sync) -->
    <path d="M 830 330 L 876 330 L 876 472 L 912 472" class="arch-edge edge-green" marker-start="url(#arr-green)" marker-end="url(#arr-green)" data-links="db-localstorage srv-host" />
    <!-- VFS <-> Host Bridge (file IO & git diff) -->
    <path d="M 830 452 L 866 452 L 866 492 L 912 492" class="arch-edge edge-green" marker-start="url(#arr-green)" marker-end="url(#arr-green)" data-links="db-vfs srv-host" />
    <!-- CodeChat IDE Core (xterm.js) <-> WebSocket PTY Bridge -->
    <path d="M 860 392 L 912 392" class="arch-edge edge-blue" marker-start="url(#arr-blue)" marker-end="url(#arr-blue)" data-links="ui-monaco srv-pty" />

    <!-- Local Runtime <-> External Host Disk & Git -->
    <path d="M 1020 520 L 1020 556" class="arch-edge edge-orange" marker-start="url(#arr-orange)" marker-end="url(#arr-orange)" data-links="srv-host ext-disk" />
    <!-- Static FS Access direct link from IndexedDB to Disk -->
    <path d="M 830 598 L 912 598" class="arch-edge edge-orange" marker-start="url(#arr-orange)" marker-end="url(#arr-orange)" data-links="db-indexeddb ext-disk" />
  </g>

  <!-- ══════════ Interactive Component Nodes ══════════ -->

  <!-- Top Controls -->
  <g class="arch-node" data-node="cmd-keymap" tabindex="0" role="button" aria-label="Commands and Keymap">
    <rect x="308" y="72" width="156" height="72" rx="5" class="arch-box box-cyan" />
    <text x="386" y="102" class="arch-box-title">Commands &amp;</text>
    <text x="386" y="120" class="arch-box-title">Keymap</text>
    <text x="386" y="135" class="arch-box-sub">Ctrl+P · Menus</text>
  </g>

  <g class="arch-node" data-node="settings-themes" tabindex="0" role="button" aria-label="Settings UI and settings.json">
    <rect x="492" y="72" width="156" height="72" rx="5" class="arch-box box-cyan" />
    <text x="570" y="102" class="arch-box-title">Settings UI &amp;</text>
    <text x="570" y="120" class="arch-box-title">settings.json</text>
    <text x="570" y="135" class="arch-box-sub">Themes · Models</text>
  </g>

  <g class="arch-node" data-node="layout-shell" tabindex="0" role="button" aria-label="Layout, Tabs and Window Shell">
    <rect x="676" y="72" width="156" height="72" rx="5" class="arch-box box-green-bright" />
    <text x="754" y="102" class="arch-box-title">Layout, Tabs &amp;</text>
    <text x="754" y="120" class="arch-box-title">Window Shell</text>
    <text x="754" y="135" class="arch-box-sub">Resizers · Toasts</text>
  </g>

  <!-- Left Targets -->
  <g class="arch-node" data-node="target-static" tabindex="0" role="button" aria-label="Static Web App">
    <rect x="32" y="266" width="170" height="96" rx="5" class="arch-box box-rose" />
    <text x="117" y="302" class="arch-box-title">Static Web App</text>
    <text x="117" y="320" class="arch-box-sub">GitHub Pages</text>
    <text x="117" y="337" class="arch-box-sub">FS Access API</text>
  </g>

  <g class="arch-node" data-node="target-dev" tabindex="0" role="button" aria-label="Vite Dev Server">
    <rect x="32" y="394" width="170" height="96" rx="5" class="arch-box box-rose" />
    <text x="117" y="430" class="arch-box-title">Vite Dev Server</text>
    <text x="117" y="448" class="arch-box-sub">Local &amp; Tailnet</text>
    <text x="117" y="465" class="arch-box-sub">Same-Origin Proxies</text>
  </g>

  <g class="arch-node" data-node="target-electron" tabindex="0" role="button" aria-label="Electron Desktop">
    <rect x="32" y="522" width="170" height="96" rx="5" class="arch-box box-rose" />
    <text x="117" y="558" class="arch-box-title">Electron Desktop</text>
    <text x="117" y="576" class="arch-box-sub">Loopback :17654</text>
    <text x="117" y="593" class="arch-box-sub">Frameless Shell</text>
  </g>

  <!-- Center UI Layer: Vertical Bar -->
  <g class="arch-node" data-node="ui-monaco" tabindex="0" role="button" aria-label="Monaco and Workbench UI">
    <rect x="310" y="266" width="80" height="352" rx="5" class="arch-box box-cream" />
    <text x="358" y="442" class="arch-box-title arch-vertical" transform="rotate(90 358 442)">Monaco Editor &amp; Workbench UI</text>
    <text x="336" y="442" class="arch-box-sub arch-vertical" transform="rotate(90 336 442)">Explorer · Search · SCM · Previews · xterm</text>
  </g>

  <!-- Center Application Layer -->
  <g class="arch-node" data-node="app-chat" tabindex="0" role="button" aria-label="AI Chat and Context">
    <rect x="456" y="266" width="186" height="96" rx="5" class="arch-box box-green" />
    <text x="549" y="302" class="arch-box-title">AI Chat &amp; Context</text>
    <text x="549" y="320" class="arch-box-sub">Multi-Tab · NDJSON</text>
    <text x="549" y="337" class="arch-box-sub">Pins · @Mentions · Images</text>
  </g>

  <g class="arch-node" data-node="app-agent" tabindex="0" role="button" aria-label="Agent Tool Runner">
    <rect x="456" y="394" width="186" height="96" rx="5" class="arch-box box-green" />
    <text x="549" y="430" class="arch-box-title">Agent Tool Runner</text>
    <text x="549" y="448" class="arch-box-sub">Read · Search · Edit</text>
    <text x="549" y="465" class="arch-box-sub">Progress Loop Guard</text>
  </g>

  <g class="arch-node" data-node="app-workspace" tabindex="0" role="button" aria-label="Workspace and File Ops">
    <rect x="456" y="522" width="186" height="96" rx="5" class="arch-box box-green" />
    <text x="549" y="558" class="arch-box-title">Workspace &amp; File Ops</text>
    <text x="549" y="576" class="arch-box-sub">Multi-Root Tree</text>
    <text x="549" y="593" class="arch-box-sub">Auto-Save · Git Diffs</text>
  </g>

  <!-- Center Storage Layer: Cylindrical DBs -->
  <!-- Cylinder 1: localStorage -->
  <g class="arch-node" data-node="db-localstorage" tabindex="0" role="button" aria-label="localStorage">
    <path d="M 710 284 L 710 348 A 59 13 0 0 0 828 348 L 828 284 Z" class="arch-cyl-body" />
    <ellipse cx="769" cy="284" rx="59" ry="13" class="arch-cyl-top" />
    <text x="769" y="317" class="arch-box-title">localStorage</text>
    <text x="769" y="335" class="arch-box-sub">Settings &amp; Chats</text>
  </g>

  <!-- Cylinder 2: In-Memory VFS -->
  <g class="arch-node" data-node="db-vfs" tabindex="0" role="button" aria-label="In-Memory VFS">
    <path d="M 710 412 L 710 476 A 59 13 0 0 0 828 476 L 828 412 Z" class="arch-cyl-body" />
    <ellipse cx="769" cy="412" rx="59" ry="13" class="arch-cyl-top" />
    <text x="769" y="445" class="arch-box-title">In-Memory VFS</text>
    <text x="769" y="463" class="arch-box-sub">Models &amp; Buffers</text>
  </g>

  <!-- Cylinder 3: IndexedDB -->
  <g class="arch-node" data-node="db-indexeddb" tabindex="0" role="button" aria-label="IndexedDB">
    <path d="M 710 540 L 710 604 A 59 13 0 0 0 828 604 L 828 540 Z" class="arch-cyl-body" />
    <ellipse cx="769" cy="540" rx="59" ry="13" class="arch-cyl-top" />
    <text x="769" y="573" class="arch-box-title">IndexedDB</text>
    <text x="769" y="591" class="arch-box-sub">Dir Handles</text>
  </g>

  <!-- Right Group: Local Runtime & Bridges -->
  <g class="arch-node" data-node="srv-ollama" tabindex="0" role="button" aria-label="Local Ollama Daemon">
    <rect x="914" y="266" width="212" height="74" rx="5" class="arch-box box-indigo" />
    <text x="1020" y="295" class="arch-box-title">Ollama Daemon (:11434)</text>
    <text x="1020" y="313" class="arch-box-sub">/api/chat NDJSON · /api/tags</text>
    <text x="1020" y="328" class="arch-box-sub">num_ctx · Thinking · Tools</text>
  </g>

  <g class="arch-node" data-node="srv-pty" tabindex="0" role="button" aria-label="WebSocket PTY Bridge">
    <rect x="914" y="356" width="212" height="74" rx="5" class="arch-box box-indigo" />
    <text x="1020" y="385" class="arch-box-title">WebSocket PTY Bridge</text>
    <text x="1020" y="403" class="arch-box-sub">node-pty Login Shell</text>
    <text x="1020" y="418" class="arch-box-sub">Dev &amp; Electron Only</text>
  </g>

  <g class="arch-node" data-node="srv-host" tabindex="0" role="button" aria-label="Host FS and Git Bridge">
    <rect x="914" y="446" width="212" height="74" rx="5" class="arch-box box-indigo" />
    <text x="1020" y="475" class="arch-box-title">Host FS &amp; Git Bridge</text>
    <text x="1020" y="493" class="arch-box-sub">Confined $HOME · Git Diffs</text>
    <text x="1020" y="508" class="arch-box-sub">Dev &amp; Electron Only</text>
  </g>

  <!-- Bottom-Right External Storage -->
  <g class="arch-node" data-node="ext-disk" tabindex="0" role="button" aria-label="Host Filesystem and Git Repo">
    <rect x="914" y="558" width="212" height="84" rx="5" class="arch-box box-amber" />
    <text x="1020" y="590" class="arch-box-title">Host Filesystem &amp; Git</text>
    <text x="1020" y="608" class="arch-box-sub">Workspace Repo · .git</text>
    <text x="1020" y="625" class="arch-box-sub">~/.codechat/sessions.json</text>
  </g>
</svg>`
}

export interface ArchitectureModal {
  open: () => void
  close: () => void
  toggle: () => void
  readonly isOpen: boolean
}

export function createArchitectureModal(triggerButton: HTMLElement | null): ArchitectureModal {
  let overlay: HTMLElement | null = null
  let selectedId: string | null = null
  let returnFocus: HTMLElement | null = null

  function syncTrigger(): void {
    if (!triggerButton) return
    const isOpen = overlay !== null
    triggerButton.classList.toggle('is-active', isOpen)
    triggerButton.setAttribute('aria-pressed', String(isOpen))
  }

  function renderInspector(nodeId: string | null): void {
    if (!overlay) return
    const inspector = overlay.querySelector<HTMLElement>('.arch-inspector')
    if (!inspector) return

    const info = nodeId ? ARCH_NODES[nodeId] : null
    if (!info) {
      inspector.innerHTML = `<span class="arch-inspector-hint">${DEFAULT_HINT}</span>`
      return
    }

    const modulesHtml = info.modules.map((m) => `<code>${m}</code>`).join('')
    inspector.innerHTML =
      `<div class="arch-inspector-head">` +
        `<strong class="arch-inspector-title">${info.title}</strong>` +
        `<span class="arch-inspector-layer">${info.layer}</span>` +
        `<span class="arch-inspector-mods">${modulesHtml}</span>` +
      `</div>` +
      `<p class="arch-inspector-desc">${info.summary} <span class="arch-inspector-flow">${info.flows[0]}</span></p>`
  }

  function highlightNode(nodeId: string | null): void {
    if (!overlay) return
    const svg = overlay.querySelector('.arch-svg')
    if (!svg) return

    svg.classList.toggle('has-focus', nodeId !== null)
    svg.querySelectorAll<SVGGElement>('.arch-node').forEach((el) => {
      el.classList.toggle('is-focused', el.dataset.node === nodeId)
    })
    svg.querySelectorAll<SVGElement>('[data-links]').forEach((el) => {
      const links = (el.dataset.links ?? '').split(' ')
      el.classList.toggle('is-linked', nodeId !== null && links.includes(nodeId))
    })
    renderInspector(nodeId)
  }

  function close(): void {
    if (!overlay) return
    overlay.remove()
    overlay = null
    selectedId = null
    document.removeEventListener('keydown', onKeyDown, true)
    syncTrigger()
    returnFocus?.focus()
    returnFocus = null
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
    }
  }

  function open(): void {
    if (overlay) return
    returnFocus = document.activeElement as HTMLElement | null

    const el = document.createElement('div')
    el.className = 'overlay arch-overlay'
    el.innerHTML =
      `<div class="arch-modal" role="dialog" aria-modal="true" aria-labelledby="arch-modal-title">` +
        `<div class="arch-modal-head">` +
          `<div class="arch-modal-title-wrap">` +
            `<h2 class="arch-modal-title" id="arch-modal-title">CodeChat Architecture</h2>` +
            `<span class="arch-modal-sub">Client-first browser IDE with local Ollama inference &amp; optional dev/Electron host bridges</span>` +
          `</div>` +
          `<div class="arch-head-right">` +
            `<div class="arch-legend" aria-label="Flow legend">` +
              `<span class="arch-leg-item"><i class="arch-leg-dot is-blue"></i>Stream / Read</span>` +
              `<span class="arch-leg-item"><i class="arch-leg-dot is-green"></i>Write / Sync</span>` +
              `<span class="arch-leg-item"><i class="arch-leg-dot is-cyan"></i>Control</span>` +
              `<span class="arch-leg-item"><i class="arch-leg-dot is-orange"></i>Disk / Git</span>` +
            `</div>` +
            `<button class="mini-btn arch-close-btn" type="button" title="Close (Esc)" aria-label="Close architecture modal">` +
              `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4 4l8 8M12 4l-8 8"/></svg>` +
            `</button>` +
          `</div>` +
        `</div>` +
        `<div class="arch-modal-body">${buildDiagramSvg()}</div>` +
        `<div class="arch-inspector" aria-live="polite"><span class="arch-inspector-hint">${DEFAULT_HINT}</span></div>` +
      `</div>`

    el.addEventListener('click', (e) => {
      if (e.target === el) {
        close()
        return
      }
      const target = e.target as Element
      if (target.closest('.arch-close-btn')) {
        close()
        return
      }
      const node = target.closest<SVGGElement>('.arch-node')
      if (node?.dataset.node) {
        selectedId = selectedId === node.dataset.node ? null : node.dataset.node
        highlightNode(selectedId)
      } else if (target.closest('.arch-modal-body')) {
        selectedId = null
        highlightNode(null)
      }
    })

    el.addEventListener('mouseover', (e) => {
      if (selectedId) return
      const node = (e.target as Element).closest<SVGGElement>('.arch-node')
      if (node?.dataset.node) highlightNode(node.dataset.node)
    })

    el.addEventListener('mouseout', (e) => {
      if (selectedId) return
      const node = (e.target as Element).closest<SVGGElement>('.arch-node')
      const next = (e.relatedTarget as Element | null)?.closest?.('.arch-node')
      if (node && next !== node) highlightNode(null)
    })

    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      const node = (e.target as Element).closest<SVGGElement>('.arch-node')
      if (!node?.dataset.node) return
      e.preventDefault()
      selectedId = selectedId === node.dataset.node ? null : node.dataset.node
      highlightNode(selectedId)
    })

    document.body.appendChild(el)
    overlay = el
    document.addEventListener('keydown', onKeyDown, true)
    syncTrigger()
    el.querySelector<HTMLButtonElement>('.arch-close-btn')?.focus()
  }

  function toggle(): void {
    if (overlay) close()
    else open()
  }

  triggerButton?.addEventListener('click', toggle)

  return {
    open,
    close,
    toggle,
    get isOpen() {
      return overlay !== null
    },
  }
}
