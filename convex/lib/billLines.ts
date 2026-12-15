import { ConvexError } from 'convex/values'
import { BILL_ITEMS_MAX } from '../../shared/validation/constants'

/**
 * Refuses a change that would take a bill past the most lines it can hold.
 * A bill already past it (from before the limit) can still swap or lose lines.
 */
export function assertLinesFit(linesNow: number, linesAfter: number): void {
  if (linesAfter > BILL_ITEMS_MAX && linesAfter > linesNow) {
    throw new ConvexError(`Максимум ${BILL_ITEMS_MAX} реда на сметка`)
  }
}
