import { useEffect, useMemo, useRef, useState } from 'react'
import { createKeptValue } from '#/lib/kept-value.ts'
import { createSeenSums, sumBefore, unitsSeen } from '#/lib/seen-sum.ts'
import type { SeenSum } from '#/lib/seen-sum.ts'

const seenSums = createSeenSums(createKeptValue('onova-guest-seen-sums'))

function useSumNow(
  assignments: Parameters<typeof unitsSeen>[0],
  seatIds: readonly string[],
  cents: number,
): SeenSum {
  return useMemo(
    () => ({ units: unitsSeen(assignments, seatIds), cents }),
    [assignments, seatIds, cents],
  )
}

/**
 * On the claim page: remembers the sum the Guest's own taps led to. One the
 * Host moved is left for the Pay step to tell.
 */
export function useRememberSum({
  billId,
  assignments,
  seatIds,
  cents,
  saving,
}: {
  billId: string
  assignments: Parameters<typeof unitsSeen>[0]
  seatIds: readonly string[]
  cents: number
  /** A tap of this phone is on its way: the sum may still move. */
  saving: boolean
}) {
  const now = useSumNow(assignments, seatIds, cents)
  const ownTap = useRef(false)
  useEffect(() => {
    if (saving) {
      ownTap.current = true
      return
    }
    if (ownTap.current || seenSums.read(billId)?.units !== now.units) {
      seenSums.write(billId, now)
    }
    ownTap.current = false
  }, [billId, now, saving])
}

/**
 * On the Pay step: what the same Units came to when this Guest last saw them,
 * if that has changed since, also while they look at it. Otherwise null.
 */
export function useSumBefore({
  billId,
  assignments,
  seatIds,
  cents,
}: {
  billId: string
  assignments: Parameters<typeof unitsSeen>[0]
  seatIds: readonly string[]
  cents: number
}): number | null {
  const now = useSumNow(assignments, seatIds, cents)
  const [seen, setSeen] = useState(() => seenSums.read(billId) ?? now)
  // Other Units: another sum is no news, and the next change counts from here.
  if (seen.units !== now.units) setSeen(now)
  useEffect(() => {
    seenSums.write(billId, now)
  }, [billId, now])
  return sumBefore(seen, now)
}
