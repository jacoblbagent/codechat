import { languageFor, languageLabel, fileIcon, createModelFor } from '../monaco/monaco'
import { copyText } from '../clipboard'
import { renderMarkdown } from '../markdown'
import { toast } from '../ui'
import { isNarrow, setSidebarOpen, closeDrawers } from '../layout'
import { CLOSE_TAB_CHORD, SAVE_CHORD } from '../constants'
import type { MenuEntry } from '../types'
import type { TabsDeps, Workspace } from './types'
import type { monaco } from '../monaco/monaco'
import {
  DIFF_PREFIX,
  HTML_PREVIEW_PREFIX,
  MARKDOWN_PATH_RE,
  HTML_PATH_RE,
  PREVIEW_PREFIX,
} from './constants'

export const tabState = {
  openTabs: [] as string[],
  activePath: null as string | null,
}

let deps: TabsDeps | null = null

export function initTabs(d: TabsDeps): void {
  deps = d
}

const els = () => deps!.elements
const workspace = (): Workspace => deps!.workspace
const models = () => deps!.models
const editor = () => deps!.editor

/* ═══ Id helpers ═══ */

export const isPreviewId = (tabId: string): boolean => tabId.startsWith(PREVIEW_PREFIX) || tabId.startsWith(HTML_PREVIEW_PREFIX)
export const isHtmlPreviewId = (tabId: string): boolean => tabId.startsWith(HTML_PREVIEW_PREFIX)
export const isDiffId = (tabId: string): boolean => tabId.startsWith(DIFF_PREFIX)
export const isSpecialId = (tabId: string): boolean => isPreviewId(tabId) || isDiffId(tabId)

export const previewSource = (tabId: string): string => {
  if (tabId.startsWith(PREVIEW_PREFIX)) return tabId.slice(PREVIEW_PREFIX.length)
  if (tabId.startsWith(HTML_PREVIEW_PREFIX)) return tabId.slice(HTML_PREVIEW_PREFIX.length)
  if (tabId.startsWith(DIFF_PREFIX)) {
    const rest = tabId.slice(DIFF_PREFIX.length + 2)
    return rest
  }
  return tabId
}

export const diffTabInfo = (tabId: string): { staged: boolean; path: string } => ({
  staged: tabId.charAt(DIFF_PREFIX.length) === 's',
  path: tabId.slice(DIFF_PREFIX.length + 2),
})

export const isMarkdownPath = (filePath: string): boolean => MARKDOWN_PATH_RE.test(filePath)
export const isHtmlPath = (filePath: string): boolean => HTML_PATH_RE.test(filePath)

/* ═══ Models ═══ */

function modelFor(path: string, content: string): monaco.editor.ITextModel {
  return createModelFor(models(), path, content)
}

/* ═══ Tab lifecycle ═══ */

const lazyLoading = new Set<string>()

export function openFile(path: string, keepFocus = false, revealInTree = true): void {
  deps!.closeSettings()
  deps!.closeSettingsJson()
  closeDrawers()
  hidePreviews()
  const file = workspace().get(path)
  if (!file) {
    toast(`No such file: ${path}`, 'err')
    return
  }
  if (file.lazy) {
    if (lazyLoading.has(path)) return
    lazyLoading.add(path)
    workspace().ensureLoaded(path)
      .catch((err) => toast(`Could not read ${path}: ${(err as Error).message}`, 'err'))
      .finally(() => lazyLoading.delete(path))
      .then(() => openFile(path, keepFocus, revealInTree))
    return
  }
  if (file.binary) {
    toast(`${file.name} is a binary file — not shown in the editor`, 'err')
    return
  }

  if (!tabState.openTabs.includes(path)) tabState.openTabs.push(path)
  tabState.activePath = path

  if (revealInTree) workspace().reveal(path)

  const model = modelFor(path, file.content)
  if (model.getValue() !== file.content) model.setValue(file.content)
  editor().setModel(model)
  els().welcome.classList.add('is-hidden')

  editor().updateOptions({ tabSize: languageFor(path) === 'python' ? 4 : 2 })
  els().sbIndent.textContent = `Spaces: ${languageFor(path) === 'python' ? 4 : 2}`
  els().sbLang.textContent = languageLabel(languageFor(path))

  renderTabs()
  deps!.renderTree()
  deps!.getChat()?.setActiveFile()
  if (!keepFocus) editor().focus()
  if (isNarrow()) setSidebarOpen(false)
}

export function closeTab(path: string): void {
  const idx = tabState.openTabs.indexOf(path)
  if (idx < 0) return
  const preview = isSpecialId(path)
  if (!preview && workspace().isDirty(path)) {
    const file = workspace().get(path)
    if (file) file.content = file.original
  }
  tabState.openTabs.splice(idx, 1)
  if (!preview) {
    const model = models().get(path)
    if (model && !model.isDisposed()) model.dispose()
    models().delete(path)
  } else if (tabState.activePath === path) {
    hidePreviews()
  }

  if (tabState.activePath === path) {
    const next = tabState.openTabs[idx] ?? tabState.openTabs[idx - 1] ?? null
    tabState.activePath = null
    if (next) activateTab(next, true)
    else {
      editor().setModel(null)
      hidePreviews()
      els().welcome.classList.remove('is-hidden')
      if (import.meta.env.DEV) deps!.renderRecentFolders()
      deps!.getChat()?.setActiveFile()
    }
  }
  renderTabs()
  deps!.renderTree()
}

/* ═══ Preview tabs ═══
   A read-only rendered view of a .md / .html file in the tab strip. The
   content is re-rendered from the workspace on every renderTabs pass, so
   edits to the source are reflected live. Code-block chrome is trimmed to
   just Copy. */

let previewBlocks: string[] = []
let previewRenderedFor: string | null = null
let previewRenderedContent: string | null = null

function refreshMarkdownPreview(force = false): void {
  const activeTabId = tabState.activePath
  if (!activeTabId || !isPreviewId(activeTabId)) return
  const sourcePath = previewSource(activeTabId)
  const content = workspace().get(sourcePath)?.content ?? ''
  if (!force && previewRenderedFor === sourcePath && previewRenderedContent === content) return
  const { html, blocks } = renderMarkdown(content)
  previewBlocks = blocks
  els().mdPreview.innerHTML = `<div class="msg-body md-preview-inner">${html}</div>`
  els().mdPreview.querySelectorAll('.cb-btn').forEach((buttonEl) => {
    if (buttonEl.getAttribute('data-act') !== 'copy') buttonEl.remove()
  })
  previewRenderedFor = sourcePath
  previewRenderedContent = content
}

export function hideMarkdownPreview(): void {
  els().mdPreview.classList.add('is-hidden')
  previewRenderedFor = null
  previewRenderedContent = null
}

let htmlRenderedFor: string | null = null
let htmlRenderedContent: string | null = null
let htmlPreviewUrl: string | null = null

function refreshHtmlPreview(force = false): void {
  const activeTabId = tabState.activePath
  if (!activeTabId || !isHtmlPreviewId(activeTabId)) return
  const sourcePath = previewSource(activeTabId)
  const content = workspace().get(sourcePath)?.content ?? ''
  if (!force && htmlRenderedFor === sourcePath && htmlRenderedContent === content) return
  const html = content.trim()
    ? content
    : `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:24px;background:#fafafa;color:#333;font:14px system-ui"><p><strong>${deps!.escapeHtml(sourcePath)}</strong> is empty or unavailable.</p></body></html>`
  const blobUrl = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
  if (htmlPreviewUrl) URL.revokeObjectURL(htmlPreviewUrl)
  htmlPreviewUrl = blobUrl
  els().htmlPreview.src = blobUrl
  htmlRenderedFor = sourcePath
  htmlRenderedContent = content
}

export function hideHtmlPreview(): void {
  els().htmlPreview.classList.add('is-hidden')
  if (htmlPreviewUrl) {
    URL.revokeObjectURL(htmlPreviewUrl)
    htmlPreviewUrl = null
  }
  els().htmlPreview.removeAttribute('src')
  htmlRenderedFor = null
  htmlRenderedContent = null
}

export function hidePreviews(): void {
  hideMarkdownPreview()
  hideHtmlPreview()
  deps!.hideDiffView()
}

export function refreshPreviewActive(force = false): void {
  if (tabState.activePath && isHtmlPreviewId(tabState.activePath)) refreshHtmlPreview(force)
  else refreshMarkdownPreview(force)
}

export function openMarkdownPreview(sourcePath: string): void {
  deps!.closeSettings()
  deps!.closeSettingsJson()
  closeDrawers()
  hidePreviews()
  const previewTabId = PREVIEW_PREFIX + sourcePath
  if (!tabState.openTabs.includes(previewTabId)) {
    const srcIdx = tabState.openTabs.indexOf(sourcePath)
    tabState.openTabs.splice(srcIdx < 0 ? tabState.openTabs.length : srcIdx + 1, 0, previewTabId)
  }
  tabState.activePath = previewTabId
  els().welcome.classList.add('is-hidden')
  els().mdPreview.classList.remove('is-hidden')
  workspace().reveal(sourcePath)
  els().sbLang.textContent = 'Markdown Preview'
  els().sbIndent.textContent = ''
  refreshMarkdownPreview(true)
  renderTabs()
  deps!.renderTree()
  deps!.getChat()?.setActiveFile()
  if (isNarrow()) setSidebarOpen(false)
}

export function openHtmlPreview(sourcePath: string): void {
  deps!.closeSettings()
  deps!.closeSettingsJson()
  closeDrawers()
  hidePreviews()
  const htmlPreviewTabId = HTML_PREVIEW_PREFIX + sourcePath
  if (!tabState.openTabs.includes(htmlPreviewTabId)) {
    const srcIdx = tabState.openTabs.indexOf(sourcePath)
    tabState.openTabs.splice(srcIdx < 0 ? tabState.openTabs.length : srcIdx + 1, 0, htmlPreviewTabId)
  }
  tabState.activePath = htmlPreviewTabId
  els().welcome.classList.add('is-hidden')
  els().htmlPreview.classList.remove('is-hidden')
  workspace().reveal(sourcePath)
  els().sbLang.textContent = 'Browser Preview'
  els().sbIndent.textContent = ''
  refreshHtmlPreview(true)
  renderTabs()
  deps!.renderTree()
  deps!.getChat()?.setActiveFile()
  if (isNarrow()) setSidebarOpen(false)
}

export function activateTab(tabId: string, keepFocus = false, revealInTree = true): void {
  if (isDiffId(tabId)) {
    const { staged, path } = diffTabInfo(tabId)
    void deps!.openGitDiffTab(path, staged, keepFocus)
    return
  } else if (isPreviewId(tabId)) {
    if (isHtmlPreviewId(tabId)) openHtmlPreview(previewSource(tabId))
    else openMarkdownPreview(previewSource(tabId))
  } else openFile(tabId, keepFocus, revealInTree)
}

/* ═══ Tab strip render ═══ */

export function renderTabs(): void {
  els().tabs.innerHTML = ''
  for (const tabId of tabState.openTabs) {
    const preview = isSpecialId(tabId)
    const sourcePath = preview ? previewSource(tabId) : tabId
    const dirty = preview ? false : workspace().isDirty(sourcePath)
    const base = sourcePath.split('/').pop()!
    const previewLabel = isDiffId(tabId) ? 'Diff' : isHtmlPreviewId(tabId) ? 'Browser' : 'Preview'
    const tabEl = document.createElement('div')
    tabEl.className = `tab${tabId === tabState.activePath ? ' is-active' : ''}`
    tabEl.setAttribute('role', 'tab')
    tabEl.title = isDiffId(tabId) ? `Diff of ${sourcePath}` : preview ? `Rendered view of ${sourcePath}` : sourcePath
    tabEl.innerHTML =
      `<span class="tab-ico">${fileIcon(sourcePath)}</span>` +
      `<span class="name">${deps!.escapeHtml(preview ? `${base} (${previewLabel})` : base)}${dirty ? ' •' : ''}</span>` +
      `<span class="close" role="button" aria-label="Close ${deps!.escapeHtml(sourcePath)}">` +
      `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4 4l8 8M12 4l-8 8"/></svg></span>`

    tabEl.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.close')) {
        e.stopPropagation()
        closeTab(tabId)
        return
      }
      activateTab(tabId)
    })
    tabEl.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      openTabMenu(tabId, e.clientX, e.clientY)
    })
    tabEl.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault()
        closeTab(tabId)
      }
    })
    els().tabs.appendChild(tabEl)
  }
  if (tabState.activePath && isPreviewId(tabState.activePath)) refreshPreviewActive()
  deps!.scheduleSaveSession()
}

/* ═══ Tab context menu ═══ */

export function tabMenuEntries(path: string): MenuEntry[] {
  if (isSpecialId(path)) {
    const sourcePath = previewSource(path)
    const absolute = deps!.absolutePathFor(sourcePath)
    return [
      { label: 'Close', shortcut: CLOSE_TAB_CHORD, run: () => closeTab(path) },
      { label: 'Close Others', disabled: tabState.openTabs.length < 2, run: () => closeTabsExcept(path) },
      { label: 'Close All', run: () => closeTabsExcept(null) },
      { sep: true },
      { label: 'Open Source', run: () => openFile(sourcePath) },
      { sep: true },
      {
        label: 'Copy Path',
        title: absolute,
        run: () => deps!.copyToClipboard(absolute, `Copied ${absolute}`),
      },
    ]
  }
  const absolute = deps!.absolutePathFor(path)
  const previewOpen = tabState.openTabs.includes(PREVIEW_PREFIX + path)
  return [
    { label: 'Close', shortcut: CLOSE_TAB_CHORD, run: () => closeTab(path) },
    { label: 'Close Others', disabled: tabState.openTabs.length < 2, run: () => closeTabsExcept(path) },
    { label: 'Close All', run: () => closeTabsExcept(null) },
    { sep: true },
    {
      label: 'Save',
      shortcut: SAVE_CHORD,
      disabled: !workspace().isDirty(path),
      run: () => deps!.saveFromMenu(path),
    },
    ...(isMarkdownPath(path)
      ? [
        { sep: true } as const,
        {
          label: previewOpen ? 'Show Markdown Preview' : 'Render Markdown',
          title: `Open a rendered view of ${path} in a new tab`,
          run: () => openMarkdownPreview(path),
        },
      ]
      : []),
    ...(isHtmlPath(path)
      ? [
        { sep: true } as const,
        {
          label: 'Show in Browser',
          title: `Render ${path} in a browser preview tab`,
          run: () => openHtmlPreview(path),
        },
      ]
      : []),
    { sep: true },
    {
      label: 'Rename…',
      title: 'Rename this file',
      run: () => deps!.renameFromMenu(path),
    },
    {
      label: 'Copy Path',
      title: absolute,
      run: () => deps!.copyToClipboard(absolute, `Copied ${absolute}`),
    },
    {
      label: 'Copy Relative Path',
      title: path,
      run: () => deps!.copyToClipboard(path, `Copied ${path}`),
    },
    { sep: true },
    {
      label: 'Reveal in Explorer',
      run: () => {
        workspace().reveal(path)
        deps!.renderTree()
      },
    },
    { sep: true },
    {
      label: 'Delete File…',
      title: workspace().rootFor(path)?.root.handle ? `Delete ${absolute}` : 'Open a folder to delete files',
      disabled: !workspace().rootFor(path)?.root.handle,
      run: () => deps!.deleteFromMenu(path),
    },
  ]
}

export function openTabMenu(path: string, clickX: number, clickY: number): void {
  deps!.openMenu(tabMenuEntries(path), 'Tab actions', clickX, clickY)
}

export function closeTabsExcept(keep: string | null): void {
  for (const path of [...tabState.openTabs]) if (path !== keep) closeTab(path)
  if (keep && tabState.openTabs.includes(keep)) activateTab(keep)
}

export function remapPathEverywhere(from: string, toPath: string): void {
  const remapOne = (refPath: string): string =>
    refPath === from ? toPath : refPath.startsWith(`${from}/`) ? toPath + refPath.slice(from.length) : refPath
  const remapId = (tabId: string): string => {
    if (isPreviewId(tabId)) {
      const sourcePath = previewSource(tabId)
      const next = remapOne(sourcePath)
      return next === sourcePath ? tabId : tabId.slice(0, tabId.length - sourcePath.length) + next
    }
    if (isDiffId(tabId)) {
      const { staged, path } = diffTabInfo(tabId)
      const next = remapOne(path)
      return next === path ? tabId : `${DIFF_PREFIX}${staged ? 's' : 'u'}:${next}`
    }
    return remapOne(tabId)
  }
  tabState.openTabs = tabState.openTabs.map(remapId)
  if (tabState.activePath) tabState.activePath = remapId(tabState.activePath)
  for (const [modelKey, model] of [...models()]) {
    const next = remapOne(modelKey)
    if (next === modelKey) continue
    models().delete(modelKey)
    models().set(next, model)
  }
  previewRenderedFor = null
  previewRenderedContent = null
}

/* ═══ Wiring (called once at boot) ═══ */

export function installTabListeners(): void {
  els().mdPreview.addEventListener('click', (e) => {
    const buttonEl = (e.target as HTMLElement).closest<HTMLButtonElement>('.cb-btn[data-act="copy"]')
    if (!buttonEl) return
    const block = buttonEl.closest('.codeblock')
    const idx = Number(block?.getAttribute('data-block') ?? -1)
    const code = previewBlocks[idx]
    if (code == null) return
    void copyText(code).then((copied) => toast(copied ? 'Code copied' : 'Clipboard unavailable', copied ? 'ok' : 'err'))
  })

  els().tabs.addEventListener('wheel', (e) => {
    const delta = e.deltaX !== 0 ? e.deltaX : e.deltaY
    if (delta === 0) return
    e.preventDefault()
    els().tabs.scrollLeft += delta
  }, { passive: false })
}
