/** Marks a „Върнах ги“ button so the close-blocked dialog can lead to it. */
export const GIVE_BACK_ATTR = 'data-give-back'

/** After „Разбрах“: bring the first slip with „Върнах ги“ into view. */
export function scrollToFirstGiveBack(): void {
  const button = document.querySelector<HTMLElement>(`[${GIVE_BACK_ATTR}]`)
  if (!button) return
  button.scrollIntoView({ block: 'center', behavior: 'smooth' })
  button.focus({ preventScroll: true })
}
