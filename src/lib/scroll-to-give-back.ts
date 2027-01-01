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

/** A slow phone may take a while to open the other stage. */
const WAIT_MS = 3_000

/**
 * Bring the first one on screen into view and outline it for a moment, as
 * soon as it is there. With reduced motion it jumps instead of gliding.
 */
function leadTo(attribute: string, until = Date.now() + WAIT_MS): void {
  // A wide screen has the slips twice and shows one copy.
  const button = [
    ...document.querySelectorAll<HTMLElement>(`[${attribute}]`),
  ].find((candidate) => candidate.getClientRects().length > 0)
  if (!button) {
    if (Date.now() < until) {
      window.requestAnimationFrame(() => leadTo(attribute, until))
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
  outline(button)
  focusAfterDialog(button, until)
}

/** The dialog that led here gives focus back to its opener as it goes. */
function focusAfterDialog(button: HTMLElement, until: number): void {
  if (document.querySelector('[role="alertdialog"]') && Date.now() < until) {
    window.requestAnimationFrame(() => focusAfterDialog(button, until))
    return
  }
  window.setTimeout(() => button.focus({ preventScroll: true }))
}

/** After „Покажи“: the first slip with „Върнах ги“. */
export const scrollToFirstGiveBack = () => leadTo(GIVE_BACK_ATTR)

/** After „Покажи“: the row with the free Units („Раздели поравно“). */
export const scrollToFreeUnits = () => leadTo(SPLIT_REST_ATTR)
