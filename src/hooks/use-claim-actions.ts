import { useMutation } from 'convex/react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import { claimOptimistically } from '#/lib/optimistic-claim.ts'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { UnitRef } from '../../shared/claim-groups'

/** A tap still unsaved after this long says so on the Slip. */
const SLOW_AFTER_MS = 1_500

/** The Units a take saved; null once the server refused it. */
export type SavedTake = Promise<UnitRef[] | null>

/**
 * Claim-page actions for one seat. A tap shows on the receipt at once and is
 * never dropped: Convex sends taps in order and holds them while there is no
 * connection. A refused one is taken back, with a toast that says why (the
 * one place that does). `slow` is true while a tap has been waiting for
 * longer than people expect.
 */
export function useClaimActions({
  billId,
  seatId,
  sessionToken,
}: {
  billId: Id<'bills'>
  seatId: Id<'participants'>
  sessionToken?: string
}) {
  const takeUnit = useMutation(api.assignments.takeUnit).withOptimisticUpdate(
    (store, args) => claimOptimistically(store, { kind: 'take', ...args }),
  )
  const takeFreeUnits = useMutation(
    api.assignments.takeFreeUnits,
  ).withOptimisticUpdate((store, args) =>
    claimOptimistically(store, { kind: 'takeAll', ...args }),
  )
  const releaseUnit = useMutation(
    api.assignments.releaseUnit,
  ).withOptimisticUpdate((store, args) =>
    claimOptimistically(store, { kind: 'release', ...args }),
  )
  const shareUnit = useMutation(api.assignments.shareUnit).withOptimisticUpdate(
    (store, args) => claimOptimistically(store, { kind: 'share', ...args }),
  )
  const joinUnit = useMutation(api.assignments.joinUnit).withOptimisticUpdate(
    (store, { participantId, itemId, unitIndex }) =>
      claimOptimistically(store, {
        kind: 'join',
        unit: { itemId, unitIndex },
        participantId,
      }),
  )
  const leaveUnits = useMutation(
    api.assignments.leaveUnits,
  ).withOptimisticUpdate((store, args) =>
    claimOptimistically(store, { kind: 'leave', ...args }),
  )
  const [pending, setPending] = useState(0)
  const [slow, setSlow] = useState(false)
  const waiting = pending > 0

  useEffect(() => {
    if (!waiting) return
    const timer = window.setTimeout(() => setSlow(true), SLOW_AFTER_MS)
    return () => {
      window.clearTimeout(timer)
      setSlow(false)
    }
  }, [waiting])

  /** What the server answered, or null once it refused. */
  async function run<T>(
    action: () => Promise<T>,
  ): Promise<{ saved: T } | null> {
    setPending((count) => count + 1)
    try {
      return { saved: await action() }
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
      return null
    } finally {
      setPending((count) => count - 1)
    }
  }

  function group(itemIds: string[]) {
    return {
      itemIds: itemIds as Id<'items'>[],
      participantId: seatId,
      sessionToken,
    }
  }

  function asUnit(unit: UnitRef) {
    return { itemId: unit.itemId as Id<'items'>, unitIndex: unit.unitIndex }
  }

  function leave(units: UnitRef[], fromSeatId: string) {
    return run(() =>
      leaveUnits({
        billId,
        units: units.map(asUnit),
        participantId: fromSeatId as Id<'participants'>,
        sessionToken,
      }),
    )
  }

  return {
    slow,
    /** A tap is on its way to the server. */
    saving: waiting,
    take: async (itemIds: string[]): SavedTake => {
      const answer = await run(() => takeUnit(group(itemIds)))
      return answer && [answer.saved]
    },
    /** Every free Unit of the line, in one call. */
    takeAll: async (itemIds: string[]): SavedTake => {
      const answer = await run(() => takeFreeUnits(group(itemIds)))
      return answer && answer.saved
    },
    /**
     * „Отмени“, also tapped before the server answered: once the take is
     * saved, exactly its Units go back. A refused take has nothing to give
     * back, and Units this seat had before it stay.
     */
    undoTake: async (take: SavedTake) => {
      const units = await take
      if (units) await leave(units, seatId)
    },
    release: (itemIds: string[]) => run(() => releaseUnit(group(itemIds))),
    /** True once saved: a refused share keeps the people picked. */
    share: async (itemIds: string[], withIds: string[], unit?: UnitRef) =>
      (await run(() =>
        shareUnit({
          ...group(itemIds),
          withParticipantIds: withIds as Id<'participants'>[],
          unit: unit ? asUnit(unit) : undefined,
        }),
      )) !== null,
    join: (unit: UnitRef) =>
      run(() =>
        joinUnit({ ...asUnit(unit), participantId: seatId, sessionToken }),
      ),
    /** `fromSeatId`: another of this phone's seats gives the Unit back. */
    leave: (unit: UnitRef, fromSeatId: string = seatId) =>
      leave([unit], fromSeatId),
  }
}
