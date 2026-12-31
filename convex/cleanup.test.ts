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
  it('purges stale phones, unsent reservations, expired buckets and scans while keeping live rows and staying under read limits', async () => {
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

    // Quiet phone with hundreds of settled requests still signs off within a 200-read cap.
    const tLimited = setupConvexWithReadLimit(200)
    const limitedBill = await seedBill(tLimited)
    const seat = limitedBill.seats['Ани']
    const { sessionToken } = await joinAsGuest(tLimited, limitedBill, seat)
    for (let batch = 0; batch < 3; batch++) {
      await tLimited.run(async (ctx) => {
        const session = await ctx.db
          .query('guestSessions')
          .withIndex('by_sessionToken', (q) =>
            q.eq('sessionToken', sessionToken),
          )
          .unique()
        for (let index = 0; index < 100; index++) {
          await ctx.db.insert('combinedPaymentRequests', {
            billId: limitedBill.billId,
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
    await tLimited.mutation(internal.guestSessions.endQuiet, {})
    expect(
      await tLimited.run((ctx) => ctx.db.query('guestSessions').first()),
    ).toBeNull()
  })

  it('drains multi-batch stale bucket backlogs even behind thousands of live usage counters', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const now = Date.now()
    const backlogCount = CLEANUP_BATCH_SIZE * 2 + 50
    await t.run(async (ctx) => {
      for (let index = 0; index < backlogCount; index++) {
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
})

describe('the orphan upload sweep', () => {
  const store = (t: ReturnType<typeof setupConvex>) =>
    t.run((ctx) =>
      ctx.storage.store(new Blob(['photo'], { type: 'image/jpeg' })),
    )

  it('runs hourly, deletes unheld uploads after an hour, protects held/in-flight photos, and respects the attach deadline', async () => {
    expect(crons.crons['delete uploaded photos nothing kept']).toMatchObject({
      name: 'cleanup:sweepOrphanUploads',
      schedule: { type: 'interval', hours: 1 },
    })

    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    const ownerId = (await t.run((ctx) => ctx.db.get(bill.billId)))!.ownerId

    const orphan = await store(t)
    const onReceipt = await store(t)
    const onReceiptScanDone = await store(t)
    const reading: Id<'_storage'>[] = []
    await t.run(async (ctx) => {
      await ctx.db.insert('billReceipts', {
        billId: bill.billId,
        storageId: onReceipt,
        createdAt: Date.now(),
      })
      await ctx.db.insert('receiptScans', {
        billId: bill.billId,
        storageId: onReceiptScanDone,
        status: 'done',
        createdAt: Date.now(),
      })
    })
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
        await ctx.db.insert('receiptScans', {
          billId: bill.billId,
          storageId: onBill,
          status,
          createdAt: Date.now(),
        })
      })
    }

    // Younger than an hour: unheld orphan is still kept.
    vi.setSystemTime(Date.now() + HOUR_MS - MINUTE_MS)
    expect(await t.mutation(internal.cleanup.sweepOrphanUploads, {})).toEqual({
      deletedUploads: 0,
    })
    expect(await photoIds(t)).toContain(orphan)

    // Past an hour: orphan is deleted; held, in-flight, and fresh uploads stay.
    vi.setSystemTime(Date.now() + 2 * MINUTE_MS)
    const fresh = await store(t)
    expect(await t.mutation(internal.cleanup.sweepOrphanUploads, {})).toEqual({
      deletedUploads: 1,
    })
    const left = await photoIds(t)
    expect(left).not.toContain(orphan)
    expect(left).toEqual(
      expect.arrayContaining([onReceipt, onReceiptScanDone, fresh, ...reading]),
    )

    // Attach-deadline invariant: attached at minute 10 survives 80h + backfill; minute 11 is rejected and swept.
    const tAttach = setupConvex()
    const bill2 = await seedBill(tAttach)
    const uploadedAt = Date.now()
    const attached = await uploadFile(
      tAttach,
      new Blob(['photo'], { type: 'image/jpeg' }),
    )
    const tooLate = await uploadFile(
      tAttach,
      new Blob(['photo'], { type: 'image/jpeg' }),
    )
    const addReceipt = (storageId: typeof attached) =>
      bill2.host.mutation(api.billReceipts.addReceipt, {
        billId: bill2.billId,
        storageId,
      })

    vi.setSystemTime(uploadedAt + 10 * MINUTE_MS)
    await addReceipt(attached)
    vi.setSystemTime(uploadedAt + 11 * MINUTE_MS)
    await expect(addReceipt(tooLate)).rejects.toThrow('Снимката не е качена')

    for (let hour = 1; hour <= 80; hour++) {
      vi.setSystemTime(uploadedAt + hour * HOUR_MS + MINUTE_MS)
      await tAttach.mutation(internal.cleanup.sweepOrphanUploads, {})
    }
    await tAttach.mutation(internal.cleanup.sweepOrphanUploads, {
      fullBackfill: true,
    })
    expect(await photoIds(tAttach)).toEqual([attached])
  })

  it('leaves uploads older than 3 days to fullBackfill and drains multi-batch orphan backlogs', async () => {
    vi.useFakeTimers()
    // 1. Scheduled sweep only touches the 3-day window; fullBackfill catches older orphans.
    const t = setupConvex()
    const old = await store(t)
    vi.setSystemTime(Date.now() + 4 * DAY_MS)
    await store(t)
    vi.setSystemTime(Date.now() + 2 * DAY_MS)

    expect(await t.mutation(internal.cleanup.sweepOrphanUploads, {})).toEqual({
      deletedUploads: 1,
    })
    expect(await photoIds(t)).toEqual([old])

    expect(
      await t.mutation(internal.cleanup.sweepOrphanUploads, {
        fullBackfill: true,
      }),
    ).toEqual({ deletedUploads: 1 })
    expect(await photoIds(t)).toEqual([])

    // 2. More orphans than one batch drain over follow-up scheduled runs while keeping held photos.
    const tBatch = setupConvex()
    const bill = await seedBill(tBatch)
    const kept = await store(tBatch)
    await tBatch.run((ctx) =>
      ctx.db.insert('billReceipts', {
        billId: bill.billId,
        storageId: kept,
        createdAt: Date.now(),
      }),
    )
    for (let index = 0; index < 250; index++) await store(tBatch)

    vi.setSystemTime(Date.now() + 2 * DAY_MS)
    await tBatch.mutation(internal.cleanup.sweepOrphanUploads, {})
    await tBatch.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await photoIds(tBatch)).toEqual([kept])
  })
})
