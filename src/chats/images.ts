import { MAX_IMAGE_EDGE, MAX_PENDING_IMAGES } from './constants'
import type { ImageAttachment, ChatSession } from './types'

export function dataUrlToBase64(dataUrl: string): string {
  const i = dataUrl.indexOf(',')
  return i < 0 ? '' : dataUrl.slice(i + 1)
}

/** Read one image file, downscale to MAX_IMAGE_EDGE, return a JPEG data URL. */
export function downscaleImage(file: File): Promise<ImageAttachment> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      const longest = Math.max(img.naturalWidth, img.naturalHeight)
      const scale = longest > MAX_IMAGE_EDGE ? MAX_IMAGE_EDGE / longest : 1
      const w = Math.max(1, Math.round(img.naturalWidth * scale))
      const h = Math.max(1, Math.round(img.naturalHeight * scale))
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) { reject(new Error('Canvas is unavailable')); return }
      ctx.drawImage(img, 0, 0, w, h)
      resolve({ name: file.name || 'image', mime: 'image/jpeg', dataUrl: canvas.toDataURL('image/jpeg', 0.85) })
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image file')) }
    img.src = url
  })
}

export interface ImageStagerDeps {
  /** The session images are staged on — resolved at call time, so tab switches behave. */
  session(): ChatSession
  toast(message: string, kind?: 'ok' | 'err'): void
  /** Persist after images are staged or removed. */
  persist(): void
  /** The thumbnail strip element above the composer. */
  imageStrip: HTMLElement
}

/** Stages image attachments on the active session and renders the thumbnail strip. */
export function createImageStager(deps: ImageStagerDeps) {
  /** Refresh the thumbnail strip above the composer box. */
  function renderStrip(session: ChatSession): void {
    const strip = deps.imageStrip
    strip.replaceChildren()
    for (const img of session.images) {
      const chip = document.createElement('figure')
      chip.className = 'img-chip'
      const el = document.createElement('img')
      el.src = img.dataUrl
      el.alt = img.name
      el.title = img.name
      const x = document.createElement('button')
      x.type = 'button'
      x.className = 'img-chip-x'
      x.title = 'Remove image'
      x.setAttribute('aria-label', 'Remove image')
      x.textContent = '×'
      x.addEventListener('click', () => {
        session.images = session.images.filter((i) => i !== img)
        renderStrip(session)
        deps.persist()
      })
      chip.append(el, x)
      strip.appendChild(chip)
    }
    strip.hidden = session.images.length === 0
  }

  /** Read, downscale and stage image files on the active session. */
  async function attachFiles(files: File[]): Promise<void> {
    const session = deps.session()
    const room = MAX_PENDING_IMAGES - session.images.length
    if (room <= 0) {
      deps.toast(`You can stage up to ${MAX_PENDING_IMAGES} images`, 'err')
      return
    }
    let added = 0
    for (const file of files.slice(0, room)) {
      try {
        const img = await downscaleImage(file)
        session.images.push(img)
        added += 1
      } catch (err) {
        deps.toast(`${file.name || 'Image'}: ${(err as Error).message}`, 'err')
      }
    }
    if (added > 0) {
      renderStrip(session)
      deps.persist()
    }
    if (files.length > room) deps.toast(`Only ${room} image${room === 1 ? '' : 's'} could be staged`, 'err')
  }

  return { attachFiles, renderStrip }
}
