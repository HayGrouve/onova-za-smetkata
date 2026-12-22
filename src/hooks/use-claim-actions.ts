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

/**
 * Claim-page actions for one seat. A tap shows on the receipt at once and is
 * never dropped: Convex sends taps in order and holds them while there is no
 * connection. Every action resolves to `true` once saved; a refused one is
 * taken back, with a toast that says why. `slow` is true while a tap has been
 * waiting for longer than people expect.
 */
export function useClaimActions({
  seatId,
  sessionToken,
}: {
  seatId: Id<'participants'>
  sessionToken?: string
}) {
  const takeUnit = useMutation(api.assignments.takeUnit).withOptimisticUpdate(
    (store, args) => claimOptimistically(store, { kind: 'take', ...args }),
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
  const leaveUnit = useMutation(api.assignments.leaveUnit).withOptimisticUpdate(
    (store, { participantId, itemId, unitIndex }) =>
      claimOptimistically(store, {
        kind: 'leave',
        unit: { itemId, unitIndex },
        participantId,
      }),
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

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setPending((count) => count + 1)
    try {
      await action()
      return true
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
      return false
    } finally {
      setPending((count) => count - 1)
    }
  }

  function asItemIds(itemIds: string[]) {
    return itemIds as Id<'items'>[]
  }

  function asUnit(unit: UnitRef) {
    return { itemId: unit.itemId as Id<'items'>, unitIndex: unit.unitIndex }
  }

  return {
    slow,
    take: (itemIds: string[]) =>
      run(() =>
        takeUnit({
          itemIds: asItemIds(itemIds),
          participantId: seatId,
          sessionToken,
        }),
      ),
    release: (itemIds: string[]) =>
      run(() =>
        releaseUnit({
          itemIds: asItemIds(itemIds),
          participantId: seatId,
          sessionToken,
        }),
      ),
    share: (itemIds: string[], withIds: string[], unit?: UnitRef) =>
      run(() =>
        shareUnit({
          itemIds: asItemIds(itemIds),
          participantId: seatId,
          withParticipantIds: withIds as Id<'participants'>[],
          unit: unit ? asUnit(unit) : undefined,
          sessionToken,
        }),
      ),
    join: (unit: UnitRef) =>
      run(() =>
        joinUnit({ ...asUnit(unit), participantId: seatId, sessionToken }),
      ),
    /** `fromSeatId`: another of this phone's seats gives the Unit back. */
    leave: (unit: UnitRef, fromSeatId: string = seatId) =>
      run(() =>
        leaveUnit({
          ...asUnit(unit),
          participantId: fromSeatId as Id<'participants'>,
          sessionToken,
        }),
      ),
  }
}
