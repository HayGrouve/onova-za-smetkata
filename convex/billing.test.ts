// @vitest-environment edge-runtime
import Stripe from 'stripe'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from './_generated/api'
import { HOST_IDENTITY, setupConvex } from './test.setup'
import type { TestConvex } from './test.setup'

const WEBHOOK_SECRET = 'whsec_test_secret'
const DAY_MS = 86_400_000

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function hostWithStripeCustomer(t: TestConvex, customerId = 'cus_1') {
  const host = t.withIdentity(HOST_IDENTITY)
  await host.mutation(api.users.ensureCurrent, {})
  await t.run(async (ctx) => {
    const user = await ctx.db
      .query('users')
      .withIndex('by_clerkSubject', (q) =>
        q.eq('clerkSubject', HOST_IDENTITY.subject),
      )
      .unique()
    if (!user) throw new Error('Host was not created')
    await ctx.db.patch('users', user._id, { stripeCustomerId: customerId })
  })
  return host
}

function subscription(status: string, overrides = {}) {
  const now = Date.now()
  return {
    id: 'sub_1',
    status,
    currentPeriodEnd: now + 30 * DAY_MS,
    cancelAtPeriodEnd: false,
    endedAt: null,
    ...overrides,
  }
}

function deliver(t: TestConvex, event: object, secret = WEBHOOK_SECRET) {
  const payload = JSON.stringify(event)
  const signature = new Stripe(
    'sk_test_unused',
  ).webhooks.generateTestHeaderString({ payload, secret })
  return t.fetch('/stripe/webhook', {
    method: 'POST',
    body: payload,
    headers: { 'stripe-signature': signature },
  })
}

const subscriptionUpdated = {
  id: 'evt_1',
  type: 'customer.subscription.updated',
  data: { object: { id: 'sub_1', customer: 'cus_1' } },
}

describe('Stripe billing and webhooks', () => {
  it('verifies webhook secret and signature, ignores unrelated events, and deduplicates deliveries', async () => {
    // Closed until a signing secret is configured.
    const tClosed = setupConvex()
    expect((await deliver(tClosed, subscriptionUpdated)).status).toBe(503)

    // With secret: rejects forged signature, ignores non-subscription events, and dedupes valid ones.
    vi.useFakeTimers()
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', WEBHOOK_SECRET)
    const t = setupConvex()

    expect((await deliver(t, subscriptionUpdated, 'whsec_forged')).status).toBe(
      400,
    )
    expect(
      (
        await deliver(t, {
          id: 'evt_2',
          type: 'product.updated',
          data: { object: { id: 'prod_1' } },
        })
      ).status,
    ).toBe(200)
    expect(
      await t.run((ctx) => ctx.db.query('processedWebhookEvents').collect()),
    ).toHaveLength(0)

    expect((await deliver(t, subscriptionUpdated)).status).toBe(200)
    expect((await deliver(t, subscriptionUpdated)).status).toBe(200)

    const { events, scheduled } = await t.run(async (ctx) => ({
      events: await ctx.db.query('processedWebhookEvents').collect(),
      scheduled: await ctx.db.system.query('_scheduled_functions').collect(),
    }))
    expect(events.map((event) => event.eventId)).toEqual(['evt_1'])
    expect(scheduled).toHaveLength(1)
    expect(scheduled[0].args).toEqual([{ customerId: 'cus_1' }])
  })

  it('grants Pro while billing is off, reflects synced subscriptions when on, and ignores stale syncs', async () => {
    const t = setupConvex()
    const host = await hostWithStripeCustomer(t)
    const nowMs = Date.now()

    expect(await host.query(api.billing.status, { nowMs })).toMatchObject({
      enabled: false,
      tier: 'pro',
    })

    vi.stubEnv('BILLING_ENABLED', 'true')
    expect(await host.query(api.billing.status, { nowMs })).toMatchObject({
      enabled: true,
      tier: 'free',
      hasBillingAccount: true,
    })

    await t.mutation(internal.billing.applySubscription, {
      stripeCustomerId: 'cus_1',
      subscription: subscription('active', { cancelAtPeriodEnd: true }),
      fetchedAt: nowMs,
    })
    expect(await host.query(api.billing.status, { nowMs })).toMatchObject({
      tier: 'pro',
      subscriptionStatus: 'active',
      cancelAtPeriodEnd: true,
    })

    // Newer canceled state wins, and an older out-of-order active sync does not overwrite it.
    await t.mutation(internal.billing.applySubscription, {
      stripeCustomerId: 'cus_1',
      subscription: subscription('canceled', { endedAt: nowMs - 1000 }),
      fetchedAt: nowMs + 1000,
    })
    await t.mutation(internal.billing.applySubscription, {
      stripeCustomerId: 'cus_1',
      subscription: subscription('active'),
      fetchedAt: nowMs - 5000,
    })
    expect(await host.query(api.billing.status, { nowMs })).toMatchObject({
      tier: 'free',
      subscriptionStatus: 'canceled',
    })
  })

  it('blocks duplicate checkout for active subscribers and rate-limits syncAfterCheckout to 10/hour', async () => {
    const t = setupConvex()
    const host = await hostWithStripeCustomer(t)
    await t.mutation(internal.billing.applySubscription, {
      stripeCustomerId: 'cus_1',
      subscription: subscription('active'),
      fetchedAt: Date.now(),
    })

    await expect(
      host.mutation(internal.billing.beginCheckout, {}),
    ).rejects.toMatchObject({ data: { code: 'ALREADY_SUBSCRIBED' } })

    const sync = () =>
      host.action(api.billingStripe.syncAfterCheckout, { sessionId: 'cs_1' })
    for (let call = 0; call < 10; call++) {
      await expect(sync()).rejects.toThrow('STRIPE_SECRET_KEY')
    }
    await expect(sync()).rejects.toThrow('Твърде много заявки')
  })

  it('retries a failed webhook sync up to the attempt cap and then gives up', async () => {
    const scheduledSyncs = (t: TestConvex) =>
      t.run(async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect()).map(
          (job) => job.args[0] as object,
        ),
      )

    const t1 = setupConvex()
    await expect(
      t1.action(internal.billingStripe.syncCustomer, { customerId: 'cus_1' }),
    ).rejects.toThrow()
    expect(await scheduledSyncs(t1)).toEqual([
      { customerId: 'cus_1', attempt: 1 },
    ])

    const t2 = setupConvex()
    await expect(
      t2.action(internal.billingStripe.syncCustomer, {
        customerId: 'cus_1',
        attempt: 4,
      }),
    ).rejects.toThrow()
    expect(await scheduledSyncs(t2)).toEqual([])
  })
})
