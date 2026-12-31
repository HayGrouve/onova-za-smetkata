import { useNavigate } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  canResume,
  seatMergedInto,
  takenSeats,
} from '#/lib/guest-flow-session/guest-flow-session.ts'
import type { FlowOutcome } from '#/lib/guest-flow-session/guest-flow-session.ts'
import {
  useLostPayments,
  useMarkedSeatIds,
} from '#/hooks/use-guest-transfers.ts'
import { useActiveSeats } from '#/hooks/use-active-seats.ts'
import {
  joinNoticeStore,
  localSeatStore,
} from '#/lib/guest-flow-session/local-seat-store.ts'
import { useGuestFlowSession } from '#/lib/guest-flow-session/use-guest-flow-session.ts'
import { buildParticipantLabels } from '#/lib/participant-labels.ts'
import { GUEST_FLOW_MESSAGES } from '../../shared/guest-flow-messages.ts'

/** The join page: resume this phone's seat, or let the Guest pick one. */
export function useGuestJoinFlow(billId: Id<'bills'>, shareToken: string) {
  const navigate = useNavigate()
  const flow = useGuestFlowSession(billId)
  const markedSeatIds = useMarkedSeatIds(billId)
  // The seats this phone remembers, or marked a payment for: the server tells
  // what became of them (Host merges), and nothing about the rest of the table.
  const rememberedSeatIds = useMemo(() => {
    const stored = localSeatStore.read(billId)
    const seatIds = [
      ...(stored && canResume(stored, shareToken)
        ? [stored.participantId, ...(stored.coveredParticipantIds ?? [])]
        : []),
      ...markedSeatIds,
    ]
    return seatIds.length > 0 ? [...new Set(seatIds)] : undefined
  }, [billId, shareToken, markedSeatIds])
  const data = useQuery(api.bills.getForGuest, {
    billId,
    shareToken,
    seatIds: rememberedSeatIds,
  })
  const lostPayments = useLostPayments(
    billId,
    data,
    data?.bill.status === 'final',
  )
  const activeSeats = useActiveSeats(billId, shareToken)
  const [joining, setJoining] = useState(false)
  /**
   * News about this phone's seat (a Host merge, a freed seat), shown above
   * the names until the Guest picks one; a toast would be gone too soon.
   */
  const [notice, setNotice] = useState(() => joinNoticeStore.read(billId))
  function showNotice(message: string, seatId?: string) {
    joinNoticeStore.write(billId, message, seatId)
    setNotice(seatId === undefined ? { message } : { message, seatId })
  }
  function clearNotice() {
    joinNoticeStore.clear(billId)
    setNotice(null)
  }
  const [resuming, setResuming] = useState(() =>
    canResume(localSeatStore.read(billId), shareToken),
  )
  /**
   * Resume once per visit. The seat list updates as soon as the resume claim
   * lands; re-running then would cancel it and claim again, so every page
   * load used to spend several claims of the per-phone rate limit.
   */
  const resumeStartedRef = useRef(false)
  const unmountedRef = useRef(false)
  useEffect(() => {
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
    }
  }, [])

  /** Bumped when the resume let go of the stored seat, so it counts as taken again. */
  const [storeVersion, setStoreVersion] = useState(0)
  const storedSession = useMemo(
    () => localSeatStore.read(billId),
    [billId, activeSeats, storeVersion],
  )
  const taken = useMemo(
    () => takenSeats(activeSeats, storedSession?.participantId),
    [activeSeats, storedSession?.participantId],
  )
  // The seat the Host freed is already on the other phone: say so, without
  // asking this one to pick it again.
  const shownNotice =
    notice?.message === GUEST_FLOW_MESSAGES.seatFreedByHost &&
    notice.seatId !== undefined &&
    taken.has(notice.seatId)
      ? GUEST_FLOW_MESSAGES.seatFreedByHostTaken
      : (notice?.message ?? null)
  const gate: 'loading' | 'ready' =
    data === undefined || activeSeats === undefined || resuming
      ? 'loading'
      : 'ready'

  /**
   * True when the page is about to change: the join page keeps „Влизаме…“.
   * `seatId` is the seat a notice is about.
   */
  function follow(outcome: FlowOutcome, seatId?: string): boolean {
    if (outcome.to === 'claim') {
      if (outcome.message && outcome.notice) {
        toast(outcome.message, { duration: 10_000 })
      }
      // Replace: Back from the claim page must not land on join, which would
      // resume and bounce forward again.
      void navigate({
        to: '/bills/$billId/claim',
        params: { billId },
        search: { t: shareToken },
        replace: true,
      })
      return true
    }
    if (outcome.message) {
      if (outcome.notice) showNotice(outcome.message, seatId)
      else toast.error(outcome.message)
    }
    return false
  }

  useEffect(() => {
    if (data === undefined || activeSeats === undefined) return
    if (resumeStartedRef.current) return
    resumeStartedRef.current = true
    // A phone back on the link after the Host merged its seat away takes the
    // kept seat when it is free, as on the claim page.
    const stored = localSeatStore.read(billId)
    const merged = stored
      ? seatMergedInto(data.seatMerges, stored.participantId, data.participants)
      : null
    void flow
      .resume(shareToken, {
        merged: merged
          ? {
              ...merged,
              intoName: buildParticipantLabels(data.participants)[
                merged.intoId
              ],
              intoHost: merged.intoId === data.hostParticipantId,
            }
          : undefined,
        bill: data,
      })
      .then((outcome) => {
        if (unmountedRef.current) return
        if (outcome) follow(outcome, stored?.participantId)
        if (outcome?.to !== 'claim') {
          // A seat let go is someone else's now: count it as taken again.
          setStoreVersion((version) => version + 1)
          setResuming(false)
        }
      })
  }, [data, activeSeats, flow, navigate, shareToken])

  /**
   * Take the Guest's own seat and open the claim page straight away. Stays
   * „joining“ until the claim page takes over, so nothing is tapped twice.
   */
  async function join(participantId: Id<'participants'>) {
    if (taken.has(participantId)) {
      toast.error(GUEST_FLOW_MESSAGES.nameTaken)
      return
    }
    setJoining(true)
    let leaving = false
    try {
      leaving = follow(await flow.pickSeat(shareToken, participantId))
      if (leaving) clearNotice()
    } finally {
      if (!leaving && !unmountedRef.current) setJoining(false)
    }
  }

  /**
   * Add the Guest's own seat and open the claim page. When the name is
   * already on the bill, returns that seat (null for the Host's) for the page
   * to ask „Ти ли си…?“.
   */
  async function addSelf(
    name: string,
  ): Promise<{ sameName: Id<'participants'> | null } | null> {
    setJoining(true)
    let leaving = false
    try {
      const outcome = await flow.addSelf(shareToken, name)
      if (outcome.to === 'same-name') {
        return {
          sameName: outcome.participantId as Id<'participants'> | null,
        }
      }
      leaving = follow(outcome)
      // Only a seat taken ends the news; a refused name keeps it in view.
      if (outcome.to === 'claim') clearNotice()
      return null
    } finally {
      if (!leaving && !unmountedRef.current) setJoining(false)
    }
  }

  return {
    gate,
    data,
    takenSeats: taken,
    notice: shownNotice,
    lostPayments,
    joining,
    join,
    addSelf,
    isOwnPendingName: flow.isOwnPendingName,
  }
}
