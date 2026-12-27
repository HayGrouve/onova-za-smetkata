import { useMutation } from 'convex/react'
import { useEffect } from 'react'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { isSessionOver } from '#/lib/guest-flow-session/guest-flow-session.ts'
import type { StoredGuestSession } from '#/lib/guest-flow-session/guest-flow-session.ts'

const HEARTBEAT_INTERVAL_MS = 30_000

/**
 * Keeps the Guest session alive while the page is open: a check-in on mount,
 * every 30 s, and as soon as the phone is back — asleep in the bank app its
 * timers stop, and the session may have lapsed meanwhile.
 */
export function useGuestSessionHeartbeat(
  session: StoredGuestSession | null,
  onSessionLost: () => void,
) {
  const heartbeat = useMutation(api.guestSessions.heartbeat)

  useEffect(() => {
    if (!session) return
    const active = session

    let cancelled = false
    let checkingIn = false
    let askedAgain = false

    /**
     * One check-in at a time. Asked again meanwhile, it checks in once more
     * afterwards: an answer from before the phone slept says nothing about now.
     */
    async function ping() {
      if (checkingIn) {
        askedAgain = true
        return
      }
      checkingIn = true
      let over = false
      try {
        await heartbeat({
          billId: active.billId as Id<'bills'>,
          participantId: active.participantId as Id<'participants'>,
          sessionToken: active.sessionToken,
        })
      } catch (error) {
        // A server hiccup or a rate limit passes: the next check-in retries.
        over = isSessionOver(error)
      }
      checkingIn = false
      if (cancelled) return
      if (over) {
        onSessionLost()
      } else if (askedAgain) {
        askedAgain = false
        void ping()
      }
    }

    function pingWhenBack() {
      if (document.visibilityState === 'visible') void ping()
    }

    void ping()
    const intervalId = window.setInterval(() => {
      void ping()
    }, HEARTBEAT_INTERVAL_MS)
    document.addEventListener('visibilitychange', pingWhenBack)

    return () => {
      cancelled = true
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', pingWhenBack)
    }
  }, [session, heartbeat, onSessionLost])
}
