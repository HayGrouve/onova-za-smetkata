// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from './_generated/api'
import { FREE_BILLS_PER_MONTH, FREE_OCR_PER_MONTH } from './lib/hostTier'
import type { Id } from './_generated/dataModel'
import {
  HOST_IDENTITY,
  hostTakesUnits,
  joinAsGuest,
  seedBill,
  setupConvex,
  uploadFile,
  startBill,
} from './test.setup'
import type { TestConvex } from './test.setup'

const OTHER_HOST = { subject: 'user_other', name: 'Друг' }

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function userIdFor(t: TestConvex, subject: string) {
  return await t.run(async (ctx) => {
    const user = await ctx.db
      .query('users')
      .withIndex('by_clerkSubject', (q) => q.eq('clerkSubject', subject))
      .unique()
    return user?._id ?? null
  })
}

/** Every row and file in the deployment, counted per table. */
async function countEverything(t: TestConvex) {
  return await t.run(async (ctx) => {
    const tables = [
      'users',
      'bills',
      'billReceipts',
      'participants',
      'items',
      'itemAssignments',
      'payments',
      'guestSessions',
      'combinedPaymentRequests',
      'receiptScans',
      'quickScans',
      'paymentSettings',
      'friendGroups',
      'hostOnboarding',
      'rateLimitBuckets',
    ] as const
    const counts: Record<string, number> = {}
    for (const table of tables) {
      counts[table] = (await ctx.db.query(table).collect()).length
    }
    counts.files = (await ctx.db.system.query('_storage').collect()).length
    return counts
  })
}

/** A Host with everything the app stores about one: bills, guests, money, settings, photos. */
async function seedFullHost(
  t: TestConvex,
  identity: { subject: string; name?: string },
) {
  const bill = await seedBill(t, {
    hostIdentity: identity,
    guests: ['Ани', 'Боби'],
    items: [{ name: 'Бира', unitPriceCents: 300, quantity: 2 }],
  })
  await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
  const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
  await t.mutation(api.combinedPayments.recordTransfer, {
    billId: bill.billId,
    sessionToken: ani.sessionToken,
    otherParticipantIds: [],
  })
  await bill.host.mutation(api.payments.add, {
    billId: bill.billId,
    participantId: bill.seats['Боби'],
    amountCents: 300,
  })
  await bill.host.mutation(api.paymentSettings.save, {
    revolutUsername: 'someone',
    iban: 'BG80BNBG96611020345678',
  })
  await bill.host.mutation(api.friendGroups.create, {
    name: 'Петък',
    memberNames: ['Ани', 'Боби'],
  })
  const second = await bill.host.mutation(api.bills.create, {})

  const userId = await userIdFor(t, identity.subject)
  if (!userId) throw new Error('seedFullHost: the Host has no user row')
  await t.run(async (ctx) => {
    const photo = () =>
      ctx.storage.store(new Blob(['receipt'], { type: 'image/jpeg' }))
    const receipt = await photo()
    const receiptId = await ctx.db.insert('billReceipts', {
      billId: bill.billId,
      storageId: receipt,
      createdAt: Date.now(),
    })
    await ctx.db.insert('receiptScans', {
      billId: bill.billId,
      receiptId,
      storageId: receipt,
      status: 'done',
      createdAt: Date.now(),
    })
    // A second receipt photo, not scanned yet.
    await ctx.db.insert('billReceipts', {
      billId: bill.billId,
      storageId: await photo(),
      createdAt: Date.now(),
    })
    await ctx.db.insert('quickScans', {
      ownerId: userId,
      storageId: await photo(),
      status: 'done',
      createdAt: Date.now(),
    })
    await ctx.db.insert('hostOnboarding', {
      userId,
      lifecycle: 'completed',
      paymentCheckpointDismissed: true,
      version: 1,
      updatedAt: Date.now(),
    })
    await ctx.db.insert('rateLimitBuckets', {
      key: `checkout:${identity.subject}`,
      windowStart: Date.now(),
      count: 1,
    })
  })
  return { userId, billIds: [bill.billId, second] as Id<'bills'>[] }
}

describe('deleting a Host account', () => {
  it('erases every bill, setting, counter and photo of that Host and nothing else', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const other = await seedFullHost(t, OTHER_HOST)
    const before = await countEverything(t)
    const host = await seedFullHost(t, HOST_IDENTITY)

    const recorded = await t.mutation(
      internal.accountDeletion.recordUserDeleted,
      { eventId: 'msg_delete_1', clerkSubject: HOST_IDENTITY.subject },
    )
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    expect(recorded).toBe(true)
    expect(await userIdFor(t, HOST_IDENTITY.subject)).toBeNull()
    // Guest-side throttles are keyed by bill and phone, not by the Host;
    // they hold no personal data and the cleanup cron drops them within 2 h.
    const { rateLimitBuckets: _left, ...after } = await countEverything(t)
    const { rateLimitBuckets: _kept, ...expected } = before
    expect(after).toEqual(expected)
    const keys = await t.run(async (ctx) =>
      (await ctx.db.query('rateLimitBuckets').collect()).map((row) => row.key),
    )
    // Only the note that the Акаунт is gone, for a few minutes.
    expect(keys.filter((key) => key.includes(HOST_IDENTITY.subject))).toEqual([
      `deleted:${HOST_IDENTITY.subject}`,
    ])
    expect(keys).toContain(`checkout:${OTHER_HOST.subject}`)
    const leftBills = await t.run(async (ctx) =>
      (await ctx.db.query('bills').collect()).map((bill) => bill._id),
    )
    expect(leftBills.sort()).toEqual([...other.billIds].sort())
    expect(leftBills).not.toContain(host.billIds[0])
    // The first test here also loads every Convex module.
  }, 20_000)

  it('handles a repeated delivery once and ignores an unknown account', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    await seedFullHost(t, HOST_IDENTITY)

    const first = await t.mutation(internal.accountDeletion.recordUserDeleted, {
      eventId: 'msg_delete_1',
      clerkSubject: HOST_IDENTITY.subject,
    })
    const again = await t.mutation(internal.accountDeletion.recordUserDeleted, {
      eventId: 'msg_delete_1',
      clerkSubject: HOST_IDENTITY.subject,
    })
    const stranger = await t.mutation(
      internal.accountDeletion.recordUserDeleted,
      { eventId: 'msg_delete_2', clerkSubject: 'user_never_signed_in' },
    )
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    expect([first, again, stranger]).toEqual([true, false, true])
    expect(await userIdFor(t, HOST_IDENTITY.subject)).toBeNull()
  })
})

describe('counters kept by the Host’s row id, from an older version', () => {
  const FORMER_KEYS = (userId: string) => [
    `usage:${userId}:bills:2026-12`,
    `usage:${userId}:ocr:2026-12`,
    `upload:${userId}`,
    `upload:quick:${userId}`,
    `ocr:user:${userId}`,
    `checkout:${userId}`,
  ]

  it.each(['the Акаунт', 'the data'])('go with %s', async (what) => {
    vi.useFakeTimers()
    const t = setupConvex()
    const host = await seedFullHost(t, HOST_IDENTITY)
    const other = await seedFullHost(t, OTHER_HOST)
    await t.run(async (ctx) => {
      for (const id of [host.userId, other.userId]) {
        for (const key of FORMER_KEYS(id)) {
          await ctx.db.insert('rateLimitBuckets', {
            key,
            windowStart: Date.now(),
            count: 1,
          })
        }
      }
    })

    if (what === 'the Акаунт') {
      await t.mutation(internal.accountDeletion.recordUserDeleted, {
        eventId: 'msg_delete_1',
        clerkSubject: HOST_IDENTITY.subject,
      })
    } else {
      await t
        .withIdentity(HOST_IDENTITY)
        .mutation(api.accountDeletion.deleteMyData, {})
    }

    const keys = await t.run(async (ctx) =>
      (await ctx.db.query('rateLimitBuckets').collect()).map((row) => row.key),
    )
    expect(keys.filter((key) => key.includes(host.userId))).toEqual([])
    expect(keys).toEqual(expect.arrayContaining(FORMER_KEYS(other.userId)))
  })
})

describe('a tab still open after the Акаунт was deleted', () => {
  it('cannot bring the Host back while its token lasts', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const host = t.withIdentity(HOST_IDENTITY)
    await seedFullHost(t, HOST_IDENTITY)
    await t.mutation(internal.accountDeletion.recordUserDeleted, {
      eventId: 'msg_delete_1',
      clerkSubject: HOST_IDENTITY.subject,
    })

    for (const call of [
      () => host.mutation(api.users.ensureCurrent, {}),
      () => host.mutation(api.bills.create, {}),
    ]) {
      await expect(call()).rejects.toThrow('Изисква се вход')
    }
    expect(await userIdFor(t, HOST_IDENTITY.subject)).toBeNull()
    await t.withIdentity(OTHER_HOST).mutation(api.users.ensureCurrent, {})
    expect(await userIdFor(t, OTHER_HOST.subject)).not.toBeNull()

    // The note itself goes with the next cleanup.
    vi.setSystemTime(Date.now() + 3 * 60 * 60 * 1000)
    await t.mutation(internal.cleanup.run, {})
    const left = await t.run((ctx) =>
      ctx.db
        .query('rateLimitBuckets')
        .withIndex('by_key', (q) =>
          q.eq('key', `deleted:${HOST_IDENTITY.subject}`),
        )
        .first(),
    )
    expect(left).toBeNull()
  })

  it('also when the Host had never opened Сметката before', async () => {
    const t = setupConvex()
    await t.mutation(internal.accountDeletion.recordUserDeleted, {
      eventId: 'msg_delete_1',
      clerkSubject: HOST_IDENTITY.subject,
    })
    await expect(
      t.withIdentity(HOST_IDENTITY).mutation(api.users.ensureCurrent, {}),
    ).rejects.toThrow('Изисква се вход')
  })
})

/** What the Host's phone shows on Home: their bills, or null when signed out. */
async function homeBillIds(t: TestConvex, subject: string) {
  const userId = await userIdFor(t, subject)
  if (!userId) return []
  return await t.run(async (ctx) =>
    (
      await ctx.db
        .query('bills')
        .withIndex('by_ownerId_updatedAt', (q) => q.eq('ownerId', userId))
        .collect()
    ).map((bill) => bill._id),
  )
}

async function endedCustomers(t: TestConvex) {
  return await t.run(async (ctx) =>
    (await ctx.db.system.query('_scheduled_functions').collect())
      .filter((job) => job.name.includes('endCustomerBilling'))
      .map((job) => (job.args[0] as { customerId: string }).customerId),
  )
}

async function giveLiveSubscription(t: TestConvex, userId: Id<'users'>) {
  await t.run(async (ctx) => {
    await ctx.db.patch(userId, {
      plan: 'pro',
      stripeCustomerId: 'cus_1',
      stripeSubscriptionId: 'sub_1',
      subscriptionStatus: 'active',
    })
  })
}

describe('Изтрий данните (deleteMyData)', () => {
  it('swaps the users row for a fresh one at once, then erases every bill, setting and row of that Host and nothing else', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const other = await seedFullHost(t, OTHER_HOST)
    const before = await countEverything(t)
    const host = await seedFullHost(t, HOST_IDENTITY)

    await t
      .withIdentity(HOST_IDENTITY)
      .mutation(api.accountDeletion.deleteMyData, {})
    const fresh = await userIdFor(t, HOST_IDENTITY.subject)
    expect(fresh).not.toBeNull()
    expect(fresh).not.toBe(host.userId)
    // The page that is still open goes on reading, with nothing left to show.
    expect(
      await t.withIdentity(HOST_IDENTITY).query(api.paymentSettings.get, {}),
    ).toEqual({})

    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const { rateLimitBuckets: _left, ...after } = await countEverything(t)
    const { rateLimitBuckets: _kept, ...expected } = before
    expect(after).toEqual({ ...expected, users: expected.users + 1 })
    expect(await userIdFor(t, HOST_IDENTITY.subject)).toBe(fresh)
    expect(await homeBillIds(t, OTHER_HOST.subject)).toEqual(
      expect.arrayContaining(other.billIds),
    )
  })

  it('leaves the same person a brand new Host whose new bills the eraser does not touch', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const old = await seedFullHost(t, HOST_IDENTITY)
    const host = t.withIdentity(HOST_IDENTITY)

    await host.mutation(api.accountDeletion.deleteMyData, {})
    // Before the background erase runs, the Host is back on Home and starts over.
    const freshBill = await host.mutation(api.bills.create, {})
    const freshUserId = await userIdFor(t, HOST_IDENTITY.subject)
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    expect(freshUserId).not.toBeNull()
    expect(freshUserId).not.toBe(old.userId)
    expect(await homeBillIds(t, HOST_IDENTITY.subject)).toEqual([freshBill])
    const { paymentSettings, friendGroups } = await countEverything(t)
    expect({ paymentSettings, friendGroups }).toEqual({
      paymentSettings: 0,
      friendGroups: 0,
    })
  })

  it('does not start the limits over: they belong to the Акаунт', async () => {
    vi.stubEnv('BILLING_ENABLED', 'true')
    vi.useFakeTimers()
    const t = setupConvex()
    const host = t.withIdentity(HOST_IDENTITY)
    for (let index = 0; index < FREE_BILLS_PER_MONTH; index++) {
      await startBill(host)
    }
    for (let index = 0; index < FREE_OCR_PER_MONTH; index++) {
      await host.mutation(api.quickScan.generateUploadUrl, {})
      const started = await host.mutation(api.quickScan.start, {
        storageId: await uploadFile(
          t,
          new Blob(['receipt'], { type: 'image/jpeg' }),
        ),
      })
      expect(started.ok).toBe(true)
    }
    const hostCounters = () =>
      t.run(async (ctx) =>
        (await ctx.db.query('rateLimitBuckets').collect())
          .filter((row) => row.key.includes(HOST_IDENTITY.subject))
          .map(({ key, count }) => ({ key, count })),
      )
    const before = await hostCounters()

    await host.mutation(api.accountDeletion.deleteMyData, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    expect(await hostCounters()).toEqual(before)
    await expect(host.mutation(api.bills.create, {})).rejects.toMatchObject({
      data: { code: 'QUOTA_BILLS' },
    })
    await expect(
      host.mutation(api.quickScan.generateUploadUrl, {}),
    ).rejects.toMatchObject({ data: { code: 'QUOTA_OCR' } })
  })

  it('cancels a live subscription by the id noted when the row went', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const host = await seedFullHost(t, HOST_IDENTITY)
    await giveLiveSubscription(t, host.userId)

    await t
      .withIdentity(HOST_IDENTITY)
      .mutation(api.accountDeletion.deleteMyData, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    expect(await endedCustomers(t)).toContain('cus_1')
  })

  it('asks Stripe nothing about a Host who never opened a payment page', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    await seedFullHost(t, HOST_IDENTITY)

    await t
      .withIdentity(HOST_IDENTITY)
      .mutation(api.accountDeletion.deleteMyData, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    expect(await endedCustomers(t)).toEqual([])
  })

  it('needs a signed in Host', async () => {
    const t = setupConvex()
    await expect(
      t.mutation(api.accountDeletion.deleteMyData, {}),
    ).rejects.toThrow('Изисква се вход')
  })
})

describe('the shared eraser', () => {
  it('a deleted account (user.deleted) also cancels its live subscription', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const host = await seedFullHost(t, HOST_IDENTITY)
    await giveLiveSubscription(t, host.userId)

    await t.mutation(internal.accountDeletion.recordUserDeleted, {
      eventId: 'msg_delete_1',
      clerkSubject: HOST_IDENTITY.subject,
    })
    expect(await userIdFor(t, HOST_IDENTITY.subject)).toBeNull()
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    expect(await endedCustomers(t)).toContain('cus_1')
  })

  it('deleteHostData still erases a Host by users id (cutover fallback), with or without the row', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const host = await seedFullHost(t, HOST_IDENTITY)
    const other = await seedFullHost(t, OTHER_HOST)

    await t.mutation(internal.accountDeletion.deleteHostData, {
      userId: host.userId,
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    // A second run for an id whose row is already gone is harmless.
    await t.mutation(internal.accountDeletion.deleteHostData, {
      userId: host.userId,
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    expect(await userIdFor(t, HOST_IDENTITY.subject)).toBeNull()
    const leftBills = await t.run(async (ctx) =>
      (await ctx.db.query('bills').collect()).map((bill) => bill._id),
    )
    expect(leftBills.sort()).toEqual([...other.billIds].sort())
  })
})
