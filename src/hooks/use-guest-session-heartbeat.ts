import { useMutation } from 'convex/react'
import { useEffect } from 'react'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { isSessionOver } from '#/lib/guest-flow-session/guest-flow-session.ts'
import type { StoredGuestSession } from '#/lib/guest-flow-session/guest-flow-session.ts'

const HEARTBEAT_INTERVAL_MS = 30_000

export function useGuestSessionHeartbeat(
  session: StoredGuestSession | null,
  onSessionLost: () => void,
) {
  const heartbeat = useMutation(api.guestSessions.heartbeat)

  useEffect(() => {
    if (!session) return
    const active = session

    let cancelled = false

    async function ping() {
      try {
        await heartbeat({
          billId: active.billId as Id<'bills'>,
          participantId: active.participantId as Id<'participants'>,
          sessionToken: active.sessionToken,
        })
      } catch (error) {
        // A server hiccup or a rate limit passes: the next check-in retries.
        if (!cancelled && isSessionOver(error)) onSessionLost()
      }
    }

    void ping()
    const intervalId = window.setInterval(() => {
      void ping()
    }, HEARTBEAT_INTERVAL_MS)

    return () => {
      cancelled = true
      window.clearInterval(intervalId)
    }
  }, [session, heartbeat, onSessionLost])
}
