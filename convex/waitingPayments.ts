import { v } from 'convex/values'
import { query } from './_generated/server'
import { getOptionalAuthUserId } from './lib/auth'
import { shownBillName } from '../shared/default-bill-name'

/**
 * Open bills looked at, the last touched first. A payment that lands touches
 * its bill, so what just came in is always among them; the rest is on home.
 */
export const WAITING_NOTICE_BILL_LIMIT = 20

/**
 * The Host's open bills with money that waits for „Потвърди“, for the notice
 * on every other Host screen. Reads only the bills themselves
 * (`listWaitingSeats`, written by `touchBill`), newest bill first, so the
 * order holds still while people keep claiming. It runs in the app shell, so
 * it answers signed-out callers with nothing instead of throwing.
 */
export const listForHost = query({
  args: {},
  returns: v.array(
    v.object({
      billId: v.id('bills'),
      restaurantName: v.string(),
      /** Whose Shares wait, Covered seats included. */
      names: v.array(v.string()),
    }),
  ),
  handler: async (ctx) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return []
    const drafts = await ctx.db
      .query('bills')
      .withIndex('by_ownerId_status_updatedAt', (q) =>
        q.eq('ownerId', userId).eq('status', 'draft'),
      )
      .order('desc')
      .take(WAITING_NOTICE_BILL_LIMIT)

    return drafts
      .filter((bill) => (bill.listWaitingSeats ?? []).length > 0)
      .sort((a, b) => b._creationTime - a._creationTime)
      .map((bill) => ({
        billId: bill._id,
        restaurantName: shownBillName(bill),
        names: (bill.listWaitingSeats ?? []).map(
          (seat) =>
            (bill.listGuestBalances ?? []).find(
              (guest) => guest.participantId === seat.participantId,
            )?.name ?? 'Участник',
        ),
      }))
  },
})
