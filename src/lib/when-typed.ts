/** The tap that ends the typing is handled first. */
export const TAP_MS = 300
/** Without a key for this long the Host is done, still in the field or not. */
export const QUIET_MS = 3_000

/**
 * Calls `done` once, when typing in `field` is over: soon after it is left, or
 * after some quiet seconds in it, never between two keys. Returns how to stop
 * waiting.
 */
export function whenTyped(
  field: HTMLElement,
  done: (how: 'left' | 'quiet') => void,
): () => void {
  let timer = 0
  const wait = (how: 'left' | 'quiet', ms: number) => {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      stop()
      done(how)
    }, ms)
  }
  const onInput = () => wait('quiet', QUIET_MS)
  const onBlur = () => wait('left', TAP_MS)
  const stop = () => {
    window.clearTimeout(timer)
    field.removeEventListener('input', onInput)
    field.removeEventListener('blur', onBlur)
  }
  field.addEventListener('input', onInput)
  field.addEventListener('blur', onBlur)
  onInput()
  return stop
}
