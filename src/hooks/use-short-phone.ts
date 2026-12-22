import { useSyncExternalStore } from 'react'

/** The same screens as the `short:` variant in styles.css. */
const SHORT_PHONE = '(max-height: 640px) and (max-width: 767px)'

function subscribe(onChange: () => void) {
  const query = window.matchMedia(SHORT_PHONE)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

/** A phone too short for the page as it is; for what CSS cannot move. */
export function useShortPhone(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(SHORT_PHONE).matches,
    () => false,
  )
}
