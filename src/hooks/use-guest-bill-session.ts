import { useNavigate } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { useGuestSessionHeartbeat } from '#/hooks/use-guest-session-heartbeat.ts'
import {
  claimPageGate,
  mySeatIds as resolveMySeatIds,
  seatMergedInto,
} from '#/lib/guest-flow-session/guest-flow-session.ts'
import type { FlowOutcome } from '#/lib/guest-flow-session/guest-flow-session.ts'
import { localSeatStore } from '#/lib/guest-flow-session/local-seat-store.ts'
import { useGuestFlowSession } from '#/lib/guest-flow-session/use-guest-flow-session.ts'
import { buildParticipantLabels } from '#/lib/participant-labels.ts'

/**
 * Guest flow session for the claim and pay pages: loads the bill for the stored
 * guest session, keeps it alive, and sends the guest back to join when it is lost.
 */
export function useGuestBillSession(
  billId: Id<'bills'>,
  shareTokenFromUrl: string,
) {
  const navigate = useNavigate()
  const flow = useGuestFlowSession(billId)

  /** Bumped when the flow moves this phone to another seat (a merge). */
  const [storeVersion, setStoreVersion] = useState(0)
  const storedSession = useMemo(
    () => (storeVersion >= 0 ? localSeatStore.read(billId) : null),
    [billId, storeVersion],
  )
  const shareToken = storedSession?.shareToken ?? shareTokenFromUrl

  const data = useQuery(
    api.bills.getForGuest,
    shareToken
      ? {
          billId,
          shareToken,
          sessionToken: storedSession?.sessionToken,
        }
      : 'skip',
  )
  const pendingCover = useQuery(
    api.combinedPayments.getPendingCoverForGuest,
    storedSession
      ? { billId, sessionToken: storedSession.sessionToken }
      : 'skip',
  )

  const follow = useCallback(
    (outcome: FlowOutcome) => {
      if (outcome.to === 'picker') return
      if (outcome.notice) {
        // News, not an error; long enough to read „Ако си ти, …“.
        toast(outcome.message, { duration: 10_000 })
      } else if (outcome.message) {
        toast.error(outcome.message)
      }
      if (outcome.to === 'claim') {
        // The flow moved this phone onto another seat: stay, on that seat.
        setStoreVersion((version) => version + 1)
        return
      }
      void navigate({
        to: '/bills/$billId/join',
        params: { billId },
        search: { t: outcome.shareToken },
      })
    },
    [billId, navigate],
  )

  const handleSessionLost = useCallback(() => {
    follow(flow.sessionLost(shareToken))
  }, [flow, follow, shareToken])

  useGuestSessionHeartbeat(
    data?.bill.status === 'final' ? null : storedSession,
    handleSessionLost,
  )

  const gate = claimPageGate({
    session: storedSession,
    shareTokenFromUrl,
    billData: data,
  })
  const leaveReason = gate.status === 'leave' ? gate.reason : null

  const labels = useMemo(
    () => (data ? buildParticipantLabels(data.participants) : {}),
    [data],
  )

  useEffect(() => {
    if (!leaveReason) return
    const merged =
      leaveReason === 'seat-removed' && data && storedSession
        ? seatMergedInto(
            data.seatMerges,
            storedSession.participantId,
            data.participants,
          )
        : null
    follow(
      flow.leaveClaimPage(
        leaveReason,
        shareToken,
        merged
          ? {
              ...merged,
              intoName: labels[merged.intoId] ?? '',
              // The server moved this phone's session onto the kept seat.
              heldHere:
                data?.mySeatIds.some((id) => id === merged.intoId) ?? false,
            }
          : undefined,
      ),
    )
    // Once per reason: the bill updating meanwhile must not toast again.
  }, [flow, follow, leaveReason, shareToken])

  const participantId =
    gate.status === 'ready' ? (gate.participantId as Id<'participants'>) : null

  const mySeatIds = useMemo(
    () =>
      data && participantId
        ? (resolveMySeatIds(data, participantId) as Id<'participants'>[])
        : [],
    [data, participantId],
  )

  function handleSwitchIdentity() {
    if (gate.status !== 'ready') return
    follow(
      flow.switchIdentity(gate.session, (_name, putBack) => {
        // „Не съм Иван“ took the phone's own seat off the bill: a mistap is
        // one tap from undone (the server keeps it for a short while).
        toast('Махнахме те от масата.', {
          duration: 8_000,
          action: {
            label: 'Върни',
            onClick: () => void putBack().then(goBackToSeat),
          },
        })
      }),
    )
  }

  function goBackToSeat(outcome: FlowOutcome) {
    if (outcome.to === 'claim') {
      void navigate({
        to: '/bills/$billId/claim',
        params: { billId },
        search: { t: shareToken },
        replace: true,
      })
    } else if (outcome.to === 'picker') {
      toast.error(outcome.message)
    }
  }

  return {
    gate,
    data,
    pendingCover,
    shareToken,
    storedSession: gate.status === 'ready' ? gate.session : storedSession,
    participantId,
    mySeatIds,
    readOnly: data?.bill.status === 'final',
    labels,
    handleSwitchIdentity,
  }
}
