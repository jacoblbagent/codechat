import { escapeHtml } from '../../lib/escape'
import { folderIcon } from '../../monaco'
import { recentHostFolders } from './recent-folders'

export function renderRecentFolders(): void {
  if (!import.meta.env.DEV) return
  const wrap = document.getElementById('welcome-recent')
  const rowEl = document.getElementById('welcome-recent-row')
  if (!wrap || !rowEl) return
  const list = recentHostFolders()
  if (!list.length) {
    wrap.classList.add('is-hidden')
    return
  }
  wrap.classList.remove('is-hidden')
  rowEl.innerHTML = ''
  for (const path of list) {
    const buttonEl = document.createElement('button')
    buttonEl.className = 'recent-btn'
    buttonEl.type = 'button'
    buttonEl.title = path
    const name = path.split('/').filter(Boolean).pop() || path
    buttonEl.innerHTML = `${folderIcon(false)}<span class="recent-name">${escapeHtml(name)}</span>`
    buttonEl.addEventListener('click', () => {
      if (!import.meta.env.DEV) return
      void import('./picker').then((picker) => picker.openHostFolder(path))
    })
    rowEl.appendChild(buttonEl)
  }
}
