function legacyCopy(text: string): boolean {
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0'
  document.body.appendChild(area)
  area.select()
  area.setSelectionRange(0, area.value.length)

  let succeeded = false
  try {
    succeeded = document.execCommand('copy')
  } catch {
    succeeded = false
  }
  area.remove()

  return succeeded
}

export function copyText(text: string): Promise<boolean> {
  const clipboard = navigator.clipboard
  if (!clipboard?.writeText) {
    return Promise.resolve(legacyCopy(text))
  }

  return clipboard.writeText(text).then(
    () => true,
    () => legacyCopy(text),
  )
}