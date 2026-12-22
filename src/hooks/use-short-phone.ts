import { useCallback, useSyncExternalStore } from 'react'

/** As the `short:` variant in styles.css. */
const SHORT_PX = 640

/** A phone too short for the page as it is; for what CSS cannot move. */
export function useShortPhone(maxHeightPx: number = SHORT_PX): boolean {
  const media = `(max-height: ${maxHeightPx}px) and (max-width: 767px)`
  const subscribe = useCallback(
    (onChange: () => void) => {
      const query = window.matchMedia(media)
      query.addEventListener('change', onChange)
      return () => query.removeEventListener('change', onChange)
    },
    [media],
  )
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(media).matches,
    () => false,
  )
}
