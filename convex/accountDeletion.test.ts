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

const FORMER_KEYS = (userId: string) => [
  `usage:${userId}:bills:2026-12`,
  `usage:${userId}:ocr:2026-12`,
  `upload:${userId}`,
  `upload:quick:${userId}`,
  `ocr:user:${userId}`,
  `checkout:${userId}`,
]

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
    for (const key of FORMER_KEYS(userId)) {
      await ctx.db.insert('rateLimitBuckets', {
        key,
        windowStart: Date.now(),
        count: 1,
      })
    }
  })
  return { userId, billIds: [bill.billId, second] as Id<'bills'>[] }
}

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

describe('deleting a Host account (user.deleted)', () => {
  it('erases all Host rows, photos, and legacy counters, cancels Stripe billing, isolates others, and deduplicates webhooks', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const other = await seedFullHost(t, OTHER_HOST)
    const before = await countEverything(t)
    const host = await seedFullHost(t, HOST_IDENTITY)
    await giveLiveSubscription(t, host.userId)

    const first = await t.mutation(internal.accountDeletion.recordUserDeleted, {
      eventId: 'msg_delete_1',
      clerkSubject: HOST_IDENTITY.subject,
    })
    const duplicate = await t.mutation(
      internal.accountDeletion.recordUserDeleted,
      { eventId: 'msg_delete_1', clerkSubject: HOST_IDENTITY.subject },
    )
    const unknown = await t.mutation(
      internal.accountDeletion.recordUserDeleted,
      { eventId: 'msg_delete_2', clerkSubject: 'user_never_signed_in' },
    )
    expect([first, duplicate, unknown]).toEqual([true, false, true])
    expect(await userIdFor(t, HOST_IDENTITY.subject)).toBeNull()

    await t.finishAllScheduledFunctions(vi.runAllTimers)

    const { rateLimitBuckets: _left, ...after } = await countEverything(t)
    const { rateLimitBuckets: _kept, ...expected } = before
    expect(after).toEqual(expected)

    const keys = await t.run(async (ctx) =>
      (await ctx.db.query('rateLimitBuckets').collect()).map((row) => row.key),
    )
    expect(keys.filter((key) => key.includes(HOST_IDENTITY.subject))).toEqual([
      `deleted:${HOST_IDENTITY.subject}`,
    ])
    expect(keys.filter((key) => key.includes(host.userId))).toEqual([])
    expect(keys).toContain(`checkout:${OTHER_HOST.subject}`)
    expect(keys).toEqual(expect.arrayContaining(FORMER_KEYS(other.userId)))

    const leftBills = await t.run(async (ctx) =>
      (await ctx.db.query('bills').collect()).map((bill) => bill._id),
    )
    expect(leftBills.sort()).toEqual([...other.billIds].sort())
    expect(leftBills).not.toContain(host.billIds[0])
    expect(await endedCustomers(t)).toContain('cus_1')
  }, 20_000)

  it('blocks deleted Hosts (even never-seen ones) from recreating their row until cleanup expires the tombstone', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const host = t.withIdentity(HOST_IDENTITY)
    await seedFullHost(t, HOST_IDENTITY)
    await t.mutation(internal.accountDeletion.recordUserDeleted, {
      eventId: 'msg_delete_1',
      clerkSubject: HOST_IDENTITY.subject,
    })
    await t.mutation(internal.accountDeletion.recordUserDeleted, {
      eventId: 'msg_delete_2',
      clerkSubject: 'user_never_opened',
    })

    for (const call of [
      () => host.mutation(api.users.ensureCurrent, {}),
      () => host.mutation(api.bills.create, {}),
      () =>
        t
          .withIdentity({ subject: 'user_never_opened' })
          .mutation(api.users.ensureCurrent, {}),
    ]) {
      await expect(call()).rejects.toThrow('Изисква се вход')
    }
    expect(await userIdFor(t, HOST_IDENTITY.subject)).toBeNull()
    await t.withIdentity(OTHER_HOST).mutation(api.users.ensureCurrent, {})
    expect(await userIdFor(t, OTHER_HOST.subject)).not.toBeNull()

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
})

describe('Изтрий данните (deleteMyData) and cutover fallback', () => {
  it('requires auth, swaps the user row immediately, preserves new bills created mid-erase, drops legacy counters, and stops Stripe only when subscribed', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    await expect(
      t.mutation(api.accountDeletion.deleteMyData, {}),
    ).rejects.toThrow('Изисква се вход')

    const other = await seedFullHost(t, OTHER_HOST)
    const before = await countEverything(t)
    const host = await seedFullHost(t, HOST_IDENTITY)
    const authed = t.withIdentity(HOST_IDENTITY)

    await authed.mutation(api.accountDeletion.deleteMyData, {})
    const fresh = await userIdFor(t, HOST_IDENTITY.subject)
    expect(fresh).not.toBeNull()
    expect(fresh).not.toBe(host.userId)
    expect(await authed.query(api.paymentSettings.get, {})).toEqual({})

    // A bill started before the background erase runs belongs to the fresh Host and survives.
    const freshBill = await authed.mutation(api.bills.create, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    expect(await userIdFor(t, HOST_IDENTITY.subject)).toBe(fresh)
    expect(await homeBillIds(t, HOST_IDENTITY.subject)).toEqual([freshBill])
    expect(await homeBillIds(t, OTHER_HOST.subject)).toEqual(
      expect.arrayContaining(other.billIds),
    )
    expect(await endedCustomers(t)).toEqual([])

    const keys = await t.run(async (ctx) =>
      (await ctx.db.query('rateLimitBuckets').collect()).map((row) => row.key),
    )
    expect(keys.filter((key) => key.includes(host.userId))).toEqual([])
    expect(keys).toEqual(expect.arrayContaining(FORMER_KEYS(other.userId)))

    // Old settings, friend groups, and files are gone (only fresh user + freshBill + its Host seat added).
    const after = await countEverything(t)
    expect(after.paymentSettings).toBe(before.paymentSettings)
    expect(after.friendGroups).toBe(before.friendGroups)
    expect(after.files).toBe(before.files)

    // With a live Stripe subscription, deleteMyData schedules cancellation.
    await giveLiveSubscription(t, fresh!)
    await authed.mutation(api.accountDeletion.deleteMyData, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await endedCustomers(t)).toContain('cus_1')
  })

  it('does not reset monthly bill or OCR quota counters: they belong to the Акаунт', async () => {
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

  it('deleteHostData erases a Host by userId and is idempotent when the row is already gone', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const host = await seedFullHost(t, HOST_IDENTITY)
    const other = await seedFullHost(t, OTHER_HOST)

    await t.mutation(internal.accountDeletion.deleteHostData, {
      userId: host.userId,
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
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
