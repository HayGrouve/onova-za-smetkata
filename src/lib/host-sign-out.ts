import { useSyncExternalStore } from 'react'

/** „Изход“ is under way on this page; another tab's or an ended session's is not. */
let leaving = false
const listeners = new Set<() => void>()

function setLeaving(next: boolean) {
  leaving = next
  for (const listener of listeners) listener()
}

/**
 * „Изход“: signs out and lands on the landing page. Clerk reports the Host
 * signed out before it gets there, and until then `useRequireHostAuth` must
 * not take it for an ended session. False when the sign-out failed.
 */
export async function signOutToHome(
  signOut: () => Promise<unknown>,
  goHome: () => Promise<unknown>,
): Promise<boolean> {
  setLeaving(true)
  try {
    await signOut()
    await goHome()
    return true
  } catch {
    return false
  } finally {
    setLeaving(false)
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useIsSigningOut(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => leaving,
    () => false,
  )
}
