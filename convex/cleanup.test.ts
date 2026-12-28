// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { CLEANUP_BATCH_SIZE } from './cleanup'
import crons from './crons'
import { GUEST_SESSION_TTL_MS } from '../shared/validation/constants'
import {
  hostTakesUnits,
  joinAsGuest,
  reserve,
  seedBill,
  setupConvex,
  setupConvexWithReadLimit,
  uploadFile,
} from './test.setup'

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

const photoIds = (t: ReturnType<typeof setupConvex>) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query('_storage').collect()).map((file) => file._id),
  )

afterEach(() => {
  vi.useRealTimers()
})

describe('the cleanup cron', () => {
  it('purges stale phones, buckets and scans and keeps what is still live', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Боби', 'Вики'],
      items: [{ name: 'Бира', unitPriceCents: 300, quantity: 3 }],
    })
    await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    const unsent = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Вики']],
    })
    const sent = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: bobi.sessionToken,
      otherParticipantIds: [],
    })
    const storageId = await t.run((ctx) =>
      ctx.storage.store(new Blob(['receipt'], { type: 'image/jpeg' })),
    )
    const old = Date.now() - 31 * DAY_MS
    await t.run(async (ctx) => {
      await ctx.db.insert('rateLimitBuckets', {
        key: 'claim:bill:stale',
        windowStart: Date.now() - 3 * HOUR_MS,
        count: 1,
      })
      await ctx.db.insert('rateLimitBuckets', {
        key: 'usage:user:bills:2026-01',
        windowStart: old,
        count: 4,
      })
      for (const status of ['processing', 'done'] as const) {
        await ctx.db.insert('receiptScans', {
          billId: bill.billId,
          storageId,
          status,
          createdAt: old,
        })
      }
    })

    // Вики keeps her phone awake; Ани and Боби go quiet past the TTL.
    const vicky = await joinAsGuest(t, bill, bill.seats['Вики'])
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS - 1_000)
    await t.mutation(api.guestSessions.heartbeat, {
      billId: bill.billId,
      ...vicky,
    })
    vi.setSystemTime(Date.now() + 2_000)
    const result = await t.mutation(internal.cleanup.run, {})

    expect(result).toMatchObject({ purgedSessions: 2, purgedScans: 2 })
    const left = await t.run(async (ctx) => ({
      sessions: (await ctx.db.query('guestSessions').collect()).map(
        (session) => session.sessionToken,
      ),
      bucketKeys: (await ctx.db.query('rateLimitBuckets').collect()).map(
        (bucket) => bucket.key,
      ),
      scans: (await ctx.db.query('receiptScans').collect()).length,
      unsent: (await ctx.db.get(unsent.requestId))?.status,
      sent: (await ctx.db.get(sent.requestId))?.status,
    }))
    expect(left.sessions).toEqual([vicky.sessionToken])
    expect(left.bucketKeys).toContain('usage:user:bills:2026-01')
    expect(left.bucketKeys).not.toContain('claim:bill:stale')
    expect(left.scans).toBe(0)
    expect(left.unsent).toBe('cancelled')
    expect(left.sent).toBe('pending')
  })

  it('signs a quiet phone off when all its requests are settled', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvexWithReadLimit(200)
    const bill = await seedBill(t)
    const seat = bill.seats['Ани']
    const { sessionToken } = await joinAsGuest(t, bill, seat)
    for (let batch = 0; batch < 3; batch++) {
      await t.run(async (ctx) => {
        const session = await ctx.db
          .query('guestSessions')
          .withIndex('by_sessionToken', (q) =>
            q.eq('sessionToken', sessionToken),
          )
          .unique()
        for (let index = 0; index < 100; index++) {
          await ctx.db.insert('combinedPaymentRequests', {
            billId: bill.billId,
            payerParticipantId: seat,
            payerAmountCents: 300,
            coveredAmountCents: 0,
            totalCents: 300,
            status: 'cancelled',
            guestSessionId: session!._id,
            createdAt: Date.now(),
          })
        }
      })
    }
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    await t.mutation(internal.guestSessions.endQuiet, {})
    expect(
      await t.run((ctx) => ctx.db.query('guestSessions').first()),
    ).toBeNull()
  })

  it('stale buckets behind thousands of live usage counters still go', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const now = Date.now()
    await t.run(async (ctx) => {
      for (let index = 0; index < 300; index++) {
        await ctx.db.insert('rateLimitBuckets', {
          key: `heartbeat:old-${index}`,
          windowStart: now - 20 * DAY_MS,
          count: 1,
        })
      }
      for (let index = 0; index < 2_100; index++) {
        await ctx.db.insert('rateLimitBuckets', {
          key: `usage:user-${index}:bills:2026-10`,
          windowStart: now - 3 * DAY_MS,
          count: 1,
        })
      }
      await ctx.db.insert('rateLimitBuckets', {
        key: 'usage:user-0:bills:2026-07',
        windowStart: now - 70 * DAY_MS,
        count: 3,
      })
    })

    await t.mutation(internal.cleanup.run, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    const keys = await t.run(async (ctx) =>
      (await ctx.db.query('rateLimitBuckets').collect()).map((row) => row.key),
    )
    expect(keys).toHaveLength(2_100)
    expect(keys.every((key) => key.endsWith(':2026-10'))).toBe(true)
  })

  it('works off a backlog bigger than one batch over follow-up runs', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const stale = Date.now() - 3 * HOUR_MS
    await t.run(async (ctx) => {
      for (let index = 0; index < CLEANUP_BATCH_SIZE * 2 + 50; index++) {
        await ctx.db.insert('rateLimitBuckets', {
          key: `heartbeat:token-${index}`,
          windowStart: stale,
          count: 1,
        })
      }
    })

    await t.mutation(internal.cleanup.run, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    expect(
      await t.run(
        async (ctx) =>
          (await ctx.db.query('rateLimitBuckets').collect()).length,
      ),
    ).toBe(0)
  })
})

describe('the orphan upload sweep', () => {
  const store = (t: ReturnType<typeof setupConvex>) =>
    t.run((ctx) =>
      ctx.storage.store(new Blob(['photo'], { type: 'image/jpeg' })),
    )

  it('deletes uploads nothing held within an hour and keeps the rest', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    const ownerId = (await t.run((ctx) => ctx.db.get(bill.billId)))!.ownerId
    const orphan = await store(t)
    const onReceipt = await store(t)
    const onQuickScan = await store(t)
    const onReceiptScan = await store(t)
    await t.run(async (ctx) => {
      await ctx.db.insert('billReceipts', {
        billId: bill.billId,
        storageId: onReceipt,
        createdAt: Date.now(),
      })
      await ctx.db.insert('quickScans', {
        ownerId,
        storageId: onQuickScan,
        status: 'processing',
        createdAt: Date.now(),
      })
      await ctx.db.insert('receiptScans', {
        billId: bill.billId,
        storageId: onReceiptScan,
        status: 'done',
        createdAt: Date.now(),
      })
    })

    vi.setSystemTime(Date.now() + HOUR_MS + MINUTE_MS)
    const fresh = await store(t)
    const result = await t.mutation(internal.cleanup.sweepOrphanUploads, {})

    expect(result).toEqual({ deletedUploads: 1 })
    const left = await t.run(async (ctx) =>
      (await ctx.db.system.query('_storage').collect()).map((file) => file._id),
    )
    expect(left).not.toContain(orphan)
    expect(left).toEqual(
      expect.arrayContaining([onReceipt, onQuickScan, onReceiptScan, fresh]),
    )
  })

  it('keeps an unheld upload that is younger than an hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const storageId = await store(t)

    vi.setSystemTime(Date.now() + HOUR_MS - MINUTE_MS)
    await t.mutation(internal.cleanup.sweepOrphanUploads, {})

    expect(
      await t.run((ctx) => ctx.db.system.get('_storage', storageId)),
    ).not.toBeNull()
  })

  it('runs every hour', () => {
    expect(crons.crons['delete uploaded photos nothing kept']).toMatchObject({
      name: 'cleanup:sweepOrphanUploads',
      schedule: { type: 'interval', hours: 1 },
    })
  })

  it('never takes a photo attached in the last minute it may be', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    const uploadedAt = Date.now()
    const attached = await uploadFile(
      t,
      new Blob(['photo'], { type: 'image/jpeg' }),
    )
    const tooLate = await uploadFile(
      t,
      new Blob(['photo'], { type: 'image/jpeg' }),
    )
    const addReceipt = (storageId: typeof attached) =>
      bill.host.mutation(api.billReceipts.addReceipt, {
        billId: bill.billId,
        storageId,
      })

    vi.setSystemTime(uploadedAt + 10 * MINUTE_MS)
    await addReceipt(attached)
    // Past that minute a photo can no longer join a bill, so what the sweep
    // deletes 50 minutes later was nobody's and could not become anybody's.
    vi.setSystemTime(uploadedAt + 10 * MINUTE_MS + MINUTE_MS)
    await expect(addReceipt(tooLate)).rejects.toThrow('Снимката не е качена')

    for (let hour = 1; hour <= 80; hour++) {
      vi.setSystemTime(uploadedAt + hour * HOUR_MS + MINUTE_MS)
      await t.mutation(internal.cleanup.sweepOrphanUploads, {})
    }
    await t.mutation(internal.cleanup.sweepOrphanUploads, {
      fullBackfill: true,
    })
    expect(await photoIds(t)).toEqual([attached])
  })

  it('never takes a photo while it is still being read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    const ownerId = (await t.run((ctx) => ctx.db.get(bill.billId)))!.ownerId
    const reading: Id<'_storage'>[] = []
    for (const status of ['pending', 'processing'] as const) {
      const quick = await store(t)
      const onBill = await store(t)
      reading.push(quick, onBill)
      await t.run(async (ctx) => {
        await ctx.db.insert('quickScans', {
          ownerId,
          storageId: quick,
          status,
          createdAt: Date.now(),
        })
        // A scan from before bills held their photos: only the scan knows it.
        await ctx.db.insert('receiptScans', {
          billId: bill.billId,
          storageId: onBill,
          status,
          createdAt: Date.now(),
        })
      })
    }

    const uploadedAt = Date.now()
    for (let hour = 1; hour <= 5; hour++) {
      vi.setSystemTime(uploadedAt + hour * HOUR_MS + MINUTE_MS)
      expect(await t.mutation(internal.cleanup.sweepOrphanUploads, {})).toEqual(
        { deletedUploads: 0 },
      )
    }
    expect(await photoIds(t)).toEqual(reading)
  })

  it('works off more orphans than one batch over follow-up runs', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const bill = await seedBill(t)
    const kept = await store(t)
    await t.run((ctx) =>
      ctx.db.insert('billReceipts', {
        billId: bill.billId,
        storageId: kept,
        createdAt: Date.now(),
      }),
    )
    for (let index = 0; index < 250; index++) await store(t)

    vi.setSystemTime(Date.now() + 2 * DAY_MS)
    await t.mutation(internal.cleanup.sweepOrphanUploads, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    const left = await t.run(async (ctx) =>
      (await ctx.db.system.query('_storage').collect()).map((file) => file._id),
    )
    expect(left).toEqual([kept])
  })

  it('leaves uploads older than three days to the full backfill', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const old = await store(t)

    vi.setSystemTime(Date.now() + 4 * DAY_MS)
    const recentOrphan = await store(t)
    vi.setSystemTime(Date.now() + 2 * DAY_MS)
    const scheduled = await t.mutation(internal.cleanup.sweepOrphanUploads, {})
    expect(scheduled).toEqual({ deletedUploads: 1 })
    expect(
      await t.run((ctx) => ctx.db.system.get('_storage', recentOrphan)),
    ).toBeNull()
    expect(
      await t.run((ctx) => ctx.db.system.get('_storage', old)),
    ).not.toBeNull()

    const backfill = await t.mutation(internal.cleanup.sweepOrphanUploads, {
      fullBackfill: true,
    })
    expect(backfill).toEqual({ deletedUploads: 1 })
    expect(
      await t.run((ctx) => ctx.db.system.query('_storage').collect()),
    ).toEqual([])
  })
})
