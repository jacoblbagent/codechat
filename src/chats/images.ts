import { MAX_IMAGE_EDGE, MAX_PENDING_IMAGES } from './constants'
import type { ImageAttachment, ChatSession, ImageStagerDeps } from './types'

export function dataUrlToBase64(dataUrl: string): string {
  const commaIndex = dataUrl.indexOf(',')
  return commaIndex < 0 ? '' : dataUrl.slice(commaIndex + 1)
}

export function downscaleImage(file: File): Promise<ImageAttachment> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(objectUrl)
      const longest = Math.max(image.naturalWidth, image.naturalHeight)
      const scale = longest > MAX_IMAGE_EDGE ? MAX_IMAGE_EDGE / longest : 1
      const targetWidth = Math.max(1, Math.round(image.naturalWidth * scale))
      const targetHeight = Math.max(1, Math.round(image.naturalHeight * scale))
      const canvas = document.createElement('canvas')
      canvas.width = targetWidth
      canvas.height = targetHeight
      const context = canvas.getContext('2d')
      if (!context) { reject(new Error('Canvas is unavailable')); return }
      context.drawImage(image, 0, 0, targetWidth, targetHeight)
      resolve({ name: file.name || 'image', mime: 'image/jpeg', dataUrl: canvas.toDataURL('image/jpeg', 0.85) })
    }
    image.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error('Could not read that image file')) }
    image.src = objectUrl
  })
}

export function createImageStager(deps: ImageStagerDeps) {
  function renderStrip(session: ChatSession): void {
    const strip = deps.imageStrip
    strip.replaceChildren()
    for (const image of session.images) {
      const chip = document.createElement('figure')
      chip.className = 'img-chip'
      const el = document.createElement('img')
      el.src = image.dataUrl
      el.alt = image.name
      el.title = image.name
      const removeButton = document.createElement('button')
      removeButton.type = 'button'
      removeButton.className = 'img-chip-x'
      removeButton.title = 'Remove image'
      removeButton.setAttribute('aria-label', 'Remove image')
      removeButton.textContent = '×'
      removeButton.addEventListener('click', () => {
        session.images = session.images.filter((otherImage) => otherImage !== image)
        renderStrip(session)
        deps.persist()
      })
      chip.append(el, removeButton)
      strip.appendChild(chip)
    }
    strip.hidden = session.images.length === 0
  }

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
        const image = await downscaleImage(file)
        session.images.push(image)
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
