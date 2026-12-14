export function copyText(text: string): Promise<boolean> {
  const legacy = (): boolean => {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0'
    document.body.appendChild(area)
    area.select()
    area.setSelectionRange(0, area.value.length)

    let copySucceeded = false
    try {
      copySucceeded = document.execCommand('copy')
    } catch {
      copySucceeded = false
    }
    area.remove()

    return copySucceeded
  }

  const write = navigator.clipboard?.writeText
  if (!write) return Promise.resolve(legacy())
  try {
    return write.call(navigator.clipboard, text).then(
      () => true,
      () => legacy(),
    )
  } catch {
    return Promise.resolve(legacy())
  }
}
