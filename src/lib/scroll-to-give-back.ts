/** Marks a „Върнах ги“ button so the close-blocked dialog can lead to it. */
export const GIVE_BACK_ATTR = 'data-give-back'

/** Marks the row with the free Units: it offers „Раздели поравно“. */
export const SPLIT_REST_ATTR = 'data-split-rest'

/** Set for about a second on the button the dialog led to. */
export const GIVE_BACK_FLASH_ATTR = 'data-flash'
const FLASH_MS = 1200

function outline(button: HTMLElement) {
  button.setAttribute(GIVE_BACK_FLASH_ATTR, '')
  window.setTimeout(() => {
    button.removeAttribute(GIVE_BACK_FLASH_ATTR)
  }, FLASH_MS)
}

/**
 * After „Покажи“: bring the first slip with „Върнах ги“ into view and outline
 * its button for a moment. With reduced motion it jumps instead of gliding.
 */
export function scrollToFirstGiveBack(triesLeft = 20): void {
  // A wide screen has the slips twice and shows one copy.
  const button = [
    ...document.querySelectorAll<HTMLElement>(`[${GIVE_BACK_ATTR}]`),
  ].find((candidate) => candidate.getClientRects().length > 0)
  if (!button) {
    // Coming back from the QR code they render a frame or two later.
    if (triesLeft > 0) {
      window.requestAnimationFrame(() => scrollToFirstGiveBack(triesLeft - 1))
    }
    return
  }
  const reduceMotion = window.matchMedia(
    '(prefers-reduced-motion: reduce)',
  ).matches
  button.scrollIntoView({
    block: 'center',
    behavior: reduceMotion ? 'auto' : 'smooth',
  })
  button.focus({ preventScroll: true })
  outline(button)
}

/**
 * After „Покажи“ switched to „Маса“: outline „Раздели поравно“ once it is
 * on screen (the switch renders it a frame or two later).
 */
export function flashSplitRest(triesLeft = 20): void {
  const button = document.querySelector<HTMLElement>(`[${SPLIT_REST_ATTR}]`)
  if (button) {
    outline(button)
    return
  }
  if (triesLeft > 0) {
    window.requestAnimationFrame(() => flashSplitRest(triesLeft - 1))
  }
}
