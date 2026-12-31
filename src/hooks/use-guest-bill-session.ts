import { useNavigate } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import {
  useGuestTransfers,
  useMarkedSeatIds,
} from '#/hooks/use-guest-transfers.ts'
import { useGuestSessionHeartbeat } from '#/hooks/use-guest-session-heartbeat.ts'
import { getNotMeCopy } from '#/lib/destructive-action-copy.ts'
import {
  claimPageGate,
  mySeatIds as resolveMySeatIds,
  releaseRemovesSeat,
  seatMergedInto,
} from '#/lib/guest-flow-session/guest-flow-session.ts'
import type { FlowOutcome } from '#/lib/guest-flow-session/guest-flow-session.ts'
import {
  joinNoticeStore,
  localSeatStore,
} from '#/lib/guest-flow-session/local-seat-store.ts'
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
  const { confirm } = useConfirmAction()

  /**
   * Bumped whenever this page writes the stored session: the flow moving the
   * phone to another seat (a merge), or the Covered seats the server moved.
   */
  const [storeVersion, setStoreVersion] = useState(0)
  const storedSession = useMemo(
    () => (storeVersion >= 0 ? localSeatStore.read(billId) : null),
    [billId, storeVersion],
  )
  const shareToken = storedSession?.shareToken ?? shareTokenFromUrl

  const markedSeatIds = useMarkedSeatIds(billId)

  const data = useQuery(
    api.bills.getForGuest,
    shareToken
      ? {
          billId,
          shareToken,
          sessionToken: storedSession?.sessionToken,
          // What became of this phone's own seat (a Host merge). Covered seats
          // are not asked for: the server moves those in the session itself,
          // and asking would reload the bill each time they change.
          // A seat it marked a payment for is, until the payment arrives.
          seatIds: storedSession
            ? [...new Set([storedSession.participantId, ...markedSeatIds])]
            : undefined,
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
      if (outcome.to === 'join' && outcome.notice && outcome.message) {
        // News the join page shows above the names until a seat is picked.
        joinNoticeStore.write(billId, outcome.message)
      } else if (outcome.notice) {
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
      // Replace: Back from the join page must not land here, which would only
      // send the Guest to join again.
      void navigate({
        to: '/bills/$billId/join',
        params: { billId },
        search: { t: outcome.shareToken },
        replace: true,
      })
    },
    [billId, navigate],
  )

  const handleSessionLost = useCallback(() => {
    follow(flow.sessionLost(shareToken))
  }, [flow, follow, shareToken])

  const final = data?.bill.status === 'final'
  // The server no longer names this phone's seat: its session ended there.
  const seatMissing = Boolean(
    data &&
    !final &&
    storedSession &&
    !data.mySeatIds.some((id) => id === storedSession.participantId),
  )
  const sessionCheck = useGuestSessionHeartbeat(
    final ? null : storedSession,
    handleSessionLost,
    seatMissing,
  )

  const transfers = useGuestTransfers({
    billId,
    session: storedSession,
    bill: data,
    closed: final,
  })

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
      flow.leaveClaimPage(leaveReason, shareToken, {
        removedSeatId: storedSession?.participantId,
        merged: merged
          ? {
              ...merged,
              intoName: labels[merged.intoId] ?? '',
              intoHost: merged.intoId === data?.hostParticipantId,
              // The server moved this phone's session onto the kept seat.
              heldHere:
                data?.mySeatIds.some((id) => id === merged.intoId) ?? false,
            }
          : undefined,
      }),
    )
    // Once per reason: the bill updating meanwhile must not toast again.
  }, [flow, follow, leaveReason, shareToken])

  const participantId =
    gate.status === 'ready' ? (gate.participantId as Id<'participants'>) : null

  // The server moves Covered seats (a Host merge, a freed seat): the phone
  // remembers what it really covers, so the next resume asks for those.
  const serverCovers = useMemo(() => {
    if (!data || !participantId || data.mySeatIds[0] !== participantId) {
      return null
    }
    return data.mySeatIds.slice(1)
  }, [data, participantId])
  useEffect(() => {
    if (!serverCovers || !storedSession) return
    const stored = storedSession.coveredParticipantIds ?? []
    const same =
      stored.length === serverCovers.length &&
      stored.every((id, index) => id === serverCovers[index])
    if (same) return
    flow.rememberCoveredSeats(serverCovers)
    // Re-read the store, so the next bill update compares with what was saved.
    setStoreVersion((version) => version + 1)
  }, [flow, serverCovers, storedSession])

  const mySeatIds = useMemo(
    () =>
      data && participantId
        ? (resolveMySeatIds(data, participantId) as Id<'participants'>[])
        : [],
    [data, participantId],
  )

  /**
   * „Не съм Иван“. When that takes the seat off the bill, the page asks
   * first; otherwise the phone just lets go.
   */
  async function handleSwitchIdentity() {
    if (gate.status !== 'ready' || !data) return
    if (
      releaseRemovesSeat(data) &&
      !(await confirm(getNotMeCopy(labels[gate.participantId] ?? '')))
    ) {
      return
    }
    follow(flow.switchIdentity(gate.session))
  }

  return {
    gate,
    data,
    pendingCover,
    shareToken,
    storedSession: gate.status === 'ready' ? gate.session : storedSession,
    participantId,
    mySeatIds,
    readOnly: final,
    /**
     * Whether the server confirmed the session lately; a closed bill needs
     * none, and a seat it stopped naming is being asked about.
     */
    sessionCheck: final
      ? ('checked' as const)
      : seatMissing && sessionCheck === 'checked'
        ? ('checking' as const)
        : sessionCheck,
    labels,
    /** Payments this phone marked that may not have reached the server. */
    transfers,
    handleSwitchIdentity,
  }
}
