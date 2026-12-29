import { useMutation } from 'convex/react'
import { useEffect, useState } from 'react'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { isSessionOver } from '#/lib/guest-flow-session/guest-flow-session.ts'
import type { StoredGuestSession } from '#/lib/guest-flow-session/guest-flow-session.ts'
import { GUEST_SESSION_TTL_MS } from '../../shared/validation/constants.ts'

const HEARTBEAT_INTERVAL_MS = 30_000
/** While nothing confirms the session, a failed check-in does not wait for the next. */
const RETRY_MS = 5_000
/** Offline a check-in just waits, with no error: past this the page says so. */
const SLOW_ANSWER_MS = 8_000

/**
 * What this phone knows about its session. `checked`: the server took a
 * check-in within the TTL. `checking`: asked, no answer yet. `unconfirmed`:
 * the check-in failed or goes unanswered, or the last one ran out.
 */
export type SessionCheck = 'checked' | 'checking' | 'unconfirmed'

/** The last check-in the server took, kept while the phone changes pages. */
let lastCheckIn: { sessionToken: string; at: number } | null = null

/** How long the last check-in still vouches for the session; 0 when it does not. */
function vouchedForMs(sessionToken: string | undefined): number {
  if (sessionToken === undefined || lastCheckIn?.sessionToken !== sessionToken)
    return 0
  return Math.max(0, lastCheckIn.at + GUEST_SESSION_TTL_MS - Date.now())
}

/**
 * Keeps the Guest session alive while the page is open: a check-in on mount,
 * every 30 s, and as soon as the phone is back — asleep in the bank app its
 * timers stop, and the session may have lapsed meanwhile. Also at once when
 * the server stops naming the phone's seat (`seatMissing`).
 *
 * Returns whether the server confirmed this session within its TTL, so a page
 * can hold back what a lapsed session must not act on. Only a check-in the
 * server took confirms it. One that fails changes nothing while the last good
 * one still holds; once that runs out, on a page left open too, the session
 * is unconfirmed until the next good one.
 */
export function useGuestSessionHeartbeat(
  session: StoredGuestSession | null,
  onSessionLost: () => void,
  seatMissing = false,
): SessionCheck {
  const heartbeat = useMutation(api.guestSessions.heartbeat)
  const sessionToken = session?.sessionToken
  const [known, setKnown] = useState<{ token?: string; check: SessionCheck }>(
    () => ({
      token: sessionToken,
      check: vouchedForMs(sessionToken) > 0 ? 'checked' : 'checking',
    }),
  )

  useEffect(() => {
    if (!session) return
    const active = session

    let cancelled = false
    let checkingIn = false
    let askedAgain = false
    let expiry: ReturnType<typeof setTimeout> | undefined
    let retry: ReturnType<typeof setTimeout> | undefined

    function show(check: SessionCheck) {
      setKnown((now) =>
        now.token === active.sessionToken && now.check === check
          ? now
          : { token: active.sessionToken, check },
      )
    }

    /** Shows the session as checked until its last check-in runs out. */
    function vouch(): boolean {
      clearTimeout(expiry)
      const left = vouchedForMs(active.sessionToken)
      if (left === 0) return false
      show('checked')
      expiry = setTimeout(() => show('unconfirmed'), left)
      return true
    }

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
      clearTimeout(retry)
      if (vouchedForMs(active.sessionToken) === 0) {
        clearTimeout(expiry)
        expiry = setTimeout(() => show('unconfirmed'), SLOW_ANSWER_MS)
      }
      const at = Date.now()
      const answer = await heartbeat({
        billId: active.billId as Id<'bills'>,
        participantId: active.participantId as Id<'participants'>,
        sessionToken: active.sessionToken,
      }).then(
        () => 'ok' as const,
        // A server hiccup or a rate limit passes: the next check-in retries.
        (error: unknown) => (isSessionOver(error) ? 'over' : 'failed'),
      )
      checkingIn = false
      if (cancelled) return
      if (answer === 'over') {
        lastCheckIn = null
        onSessionLost()
        return
      }
      if (answer === 'ok')
        lastCheckIn = { sessionToken: active.sessionToken, at }
      const vouched = vouch()
      if (!vouched && answer === 'failed') {
        show('unconfirmed')
        retry = setTimeout(() => void ping(), RETRY_MS)
      }
      // An answer to a question from before the phone slept proves nothing.
      if (askedAgain || (!vouched && answer === 'ok')) {
        askedAgain = false
        void ping()
      }
    }

    function pingWhenBack() {
      if (document.visibilityState !== 'visible') return
      // Its timers slept too: what they would have said is said now.
      if (!vouch()) {
        show('checking')
        // Also when a check-in from before is still out and `ping` only waits.
        expiry = setTimeout(() => show('unconfirmed'), SLOW_ANSWER_MS)
      }
      void ping()
    }

    vouch()
    void ping()
    const intervalId = window.setInterval(() => {
      void ping()
    }, HEARTBEAT_INTERVAL_MS)
    document.addEventListener('visibilitychange', pingWhenBack)

    return () => {
      cancelled = true
      window.clearInterval(intervalId)
      clearTimeout(expiry)
      clearTimeout(retry)
      document.removeEventListener('visibilitychange', pingWhenBack)
    }
  }, [session, heartbeat, onSessionLost, seatMissing])

  // Another session in the same page: nothing is known about it yet.
  return known.token === sessionToken ? known.check : 'checking'
}
