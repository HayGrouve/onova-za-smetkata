import { useEffect, useMemo, useRef, useState } from 'react'
import { createKeptValue } from '#/lib/kept-value.ts'
import {
  createSeenSums,
  numberBefore,
  seenParts,
  sumBefore,
  unitsSeen,
} from '#/lib/seen-sum.ts'
import type { SeenSum, SumParts } from '#/lib/seen-sum.ts'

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
 * On the Pay step: what the big number was before the Host (or anyone but this
 * Guest) moved it. This phone's own seats count from when the Guest last saw
 * them, also on an earlier visit; people picked here from when they were.
 * Null when there is no news.
 */
export function useNumberBefore({
  billId,
  assignments,
  seatIds,
  owedCents,
  remainingCents,
  others,
  sentCents,
}: {
  billId: string
  assignments: Parameters<typeof unitsSeen>[0]
  seatIds: readonly string[]
  owedCents: number
  /** Of the same seats, what is still to pay. */
  remainingCents: number
  /** What each other person picked still owes. */
  others: SumParts
  /** Confirmed money this phone sent: after its own payment, count anew. */
  sentCents: number
}): number | null {
  const mine = useSumNow(assignments, seatIds, owedCents)
  const now: SumParts = { ...others, mine: remainingCents }
  const [seen, setSeen] = useState(() => {
    const before = sumBefore(seenSums.read(billId), mine) ?? owedCents
    const parts: SumParts = {
      ...now,
      mine: Math.max(0, remainingCents + before - owedCents),
    }
    return { sentCents, parts }
  })
  const parts = seen.sentCents === sentCents ? seenParts(seen.parts, now) : now
  if (
    seen.sentCents !== sentCents ||
    Object.keys(parts).join() !== Object.keys(seen.parts).join()
  ) {
    setSeen({ sentCents, parts })
  }
  useEffect(() => {
    seenSums.write(billId, mine)
  }, [billId, mine])
  return numberBefore(parts, now)
}
