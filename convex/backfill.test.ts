// @vitest-environment edge-runtime
import { convexTest } from 'convex-test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { internal } from './_generated/api'
import schema from './schema'
import { modules } from './test.setup'

describe('refreshing the stored list summaries', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('refreshes every bill once, past what one transaction may read', async () => {
    vi.useFakeTimers()
    // A tenth of Convex's 4096 index ranges, so 120 bills stand for 1200.
    const billCount = 120
    const t = convexTest({
      schema,
      modules,
      transactionLimits: { databaseQueries: 410 },
    })
    await t.run(async (ctx) => {
      const ownerId = await ctx.db.insert('users', {
        clerkSubject: 'user_host',
      })
      for (let index = 0; index < billCount; index++) {
        const billId = await ctx.db.insert('bills', {
          ownerId,
          restaurantName: `Механа ${index}`,
          date: 0,
          status: 'draft',
          createdAt: index,
          updatedAt: index,
          // The count from before `listFreeUnitCount`, which a refresh removes.
          listUnassignedItemCount: 9,
        })
        await ctx.db.insert('items', {
          billId,
          name: 'Бира',
          unitPriceCents: index + 1,
          quantity: 2,
          sortOrder: 0,
        })
      }
    })

    const first = await t.mutation(
      internal.backfill.refreshBillListSummaries,
      {},
    )
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    const { bills, followUps } = await t.run(async (ctx) => ({
      bills: await ctx.db.query('bills').collect(),
      followUps: await ctx.db.system.query('_scheduled_functions').collect(),
    }))
    expect(
      bills.map((bill) => ({
        total: bill.listBillTotalCents,
        freeUnits: bill.listFreeUnitCount,
        oldCount: bill.listUnassignedItemCount,
        waiting: bill.listWaitingSeats,
        updatedAt: bill.updatedAt,
      })),
    ).toEqual(
      Array.from({ length: billCount }, (_, index) => ({
        total: (index + 1) * 2,
        freeUnits: 2,
        oldCount: undefined,
        waiting: [],
        // A refresh is not an edit: the history keeps its order.
        updatedAt: index,
      })),
    )
    expect(first.patched).toBeLessThan(billCount)
    expect(followUps.every((run) => run.state.kind === 'success')).toBe(true)
    // No batch repeats: as many runs as the bills need, and no more.
    expect(followUps).toHaveLength(Math.ceil(billCount / first.patched) - 1)
  })
})
