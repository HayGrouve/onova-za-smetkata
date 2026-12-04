/** Marks a „Върнах ги“ button so the close-blocked dialog can lead to it. */
export const GIVE_BACK_ATTR = 'data-give-back'

/** Set for about a second on the button the dialog led to. */
export const GIVE_BACK_FLASH_ATTR = 'data-flash'
const FLASH_MS = 1200

/**
 * After „Разбрах“: bring the first slip with „Върнах ги“ into view and outline
 * its button for a moment. With reduced motion it jumps instead of gliding.
 */
export function scrollToFirstGiveBack(): void {
  const button = document.querySelector<HTMLElement>(`[${GIVE_BACK_ATTR}]`)
  if (!button) return
  const reduceMotion = window.matchMedia(
    '(prefers-reduced-motion: reduce)',
  ).matches
  button.scrollIntoView({
    block: 'center',
    behavior: reduceMotion ? 'auto' : 'smooth',
  })
  button.focus({ preventScroll: true })
  button.setAttribute(GIVE_BACK_FLASH_ATTR, '')
  window.setTimeout(() => {
    button.removeAttribute(GIVE_BACK_FLASH_ATTR)
  }, FLASH_MS)
}
