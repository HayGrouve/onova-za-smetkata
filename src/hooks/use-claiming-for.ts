import { useEffect, useState } from 'react'
import type { Id } from '../../convex/_generated/dataModel'

const KEY = 'onova-guest-claiming-for'

function read(billId: string): string | null {
  try {
    const [bill, seatId] = (sessionStorage.getItem(KEY) ?? '').split(':')
    return bill === billId ? seatId : null
  } catch {
    return null
  }
}

/**
 * Whose Units the next tap takes: the Guest's own, or a Covered seat's. Kept
 * for the visit, so a phone that reloads the page (or comes back from the Pay
 * step) does not quietly go on taking for the Guest.
 */
export function useClaimingFor(
  billId: string,
  ownId: Id<'participants'>,
  seatIds: Id<'participants'>[],
): [Id<'participants'>, (seatId: string) => void] {
  const [picked, setPicked] = useState(() => read(billId))
  useEffect(() => {
    if (picked === null) return
    try {
      sessionStorage.setItem(KEY, `${billId}:${picked}`)
    } catch {
      // No storage: it lasts as long as the page.
    }
  }, [billId, picked])
  return [seatIds.find((id) => id === picked) ?? ownId, setPicked]
}
