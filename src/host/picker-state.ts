export function isHostPickerOpen(): boolean {
  const el = document.getElementById('host-open')
  return !!el && !el.classList.contains('is-hidden')
}
