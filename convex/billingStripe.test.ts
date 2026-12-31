// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from './_generated/api'
import { HOST_IDENTITY, setupConvex } from './test.setup'
import type { TestConvex } from './test.setup'

type FakeSession = { id: string; customer: string; status: string }
type FakeSubscription = { id: string; customer: string; status: string }

/** Just enough of Stripe: one account's payment pages and subscriptions. */
const account = vi.hoisted(() => ({
  sessions: [] as FakeSession[],
  subscriptions: [] as FakeSubscription[],
  down: false,
}))

vi.mock('stripe', () => {
  const up = () => {
    if (account.down) throw new Error('Stripe is down')
  }
  const list = <T>(rows: T[]) => ({
    autoPagingToArray: () => {
      up()
      return Promise.resolve([...rows])
    },
  })
  const find = <T extends { id: string }>(rows: T[], id: string) => {
    up()
    const row = rows.find((one) => one.id === id)
    if (!row) throw new Error(`No such object: ${id}`)
    return row
  }
  class FakeStripe {
    checkout = {
      sessions: {
        create: ({ customer }: { customer: string }) => {
          up()
          const id = `cs_${account.sessions.length + 1}`
          account.sessions.push({ id, customer, status: 'open' })
          return Promise.resolve({ id, url: `https://pay.test/${id}` })
        },
        list: (query: { customer: string; status: string }) =>
          list(
            account.sessions.filter(
              (one) =>
                one.customer === query.customer && one.status === query.status,
            ),
          ),
        expire: (id: string) => {
          const session = find(account.sessions, id)
          if (session.status !== 'open') throw new Error('Not open')
          session.status = 'expired'
          return Promise.resolve(session)
        },
      },
    }
    subscriptions = {
      list: (query: { customer: string; status: string }) => {
        expect(query.status).toBe('all')
        return list(
          account.subscriptions.filter(
            (one) => one.customer === query.customer,
          ),
        )
      },
      cancel: (id: string) => {
        const subscription = find(account.subscriptions, id)
        if (['canceled', 'incomplete_expired'].includes(subscription.status)) {
          throw new Error('Already ended')
        }
        subscription.status = 'canceled'
        return Promise.resolve(subscription)
      },
    }
  }
  return { default: FakeStripe }
})

beforeEach(() => {
  account.sessions = []
  account.subscriptions = []
  account.down = false
  vi.useFakeTimers()
  vi.stubEnv('BILLING_ENABLED', 'true')
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_placeholder')
  vi.stubEnv('STRIPE_PRICE_MONTHLY', 'price_month')
  vi.stubEnv('STRIPE_PRICE_YEARLY', 'price_year')
  vi.stubEnv('APP_ORIGIN', 'https://smetkata.test')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function customerHost(t: TestConvex, subscriptionStatus?: string) {
  const host = t.withIdentity(HOST_IDENTITY)
  const userId = await host.mutation(api.users.ensureCurrent, {})
  await t.run((ctx) =>
    ctx.db.patch(userId, {
      stripeCustomerId: 'cus_1',
      ...(subscriptionStatus
        ? { subscriptionStatus, stripeSubscriptionId: 'sub_1' }
        : {}),
    }),
  )
  return host
}

const statuses = (rows: Array<{ id: string; status: string }>) =>
  Object.fromEntries(rows.map((row) => [row.id, row.status]))

describe('Stripe checkout and billing termination', () => {
  it('expires only the Host’s prior open Checkout sessions when opening a new one', async () => {
    const t = setupConvex()
    const host = await customerHost(t)
    account.sessions = [
      { id: 'cs_1', customer: 'cus_1', status: 'open' },
      { id: 'cs_2', customer: 'cus_1', status: 'complete' },
      { id: 'cs_3', customer: 'cus_2', status: 'open' },
    ]

    const { url } = await host.action(api.billingStripe.createCheckoutSession, {
      interval: 'month',
      withdrawalWaiver: true,
    })

    expect(url).toBe('https://pay.test/cs_4')
    expect(statuses(account.sessions)).toEqual({
      cs_1: 'expired',
      cs_2: 'complete',
      cs_3: 'open',
      cs_4: 'open',
    })
  })

  it('cancels all live subscriptions and open sessions on data erase regardless of local status, and retries on Stripe outage', async () => {
    const everyStatus: FakeSubscription[] = [
      { id: 'sub_active', customer: 'cus_1', status: 'active' },
      { id: 'sub_unpaid', customer: 'cus_1', status: 'unpaid' },
      { id: 'sub_paused', customer: 'cus_1', status: 'paused' },
      { id: 'sub_ended', customer: 'cus_1', status: 'incomplete_expired' },
      { id: 'sub_other', customer: 'cus_2', status: 'active' },
    ]

    for (const known of ['active', 'unpaid', undefined]) {
      const t = setupConvex()
      const host = await customerHost(t, known)
      account.subscriptions = structuredClone(everyStatus)
      account.sessions = [{ id: 'cs_1', customer: 'cus_1', status: 'open' }]

      await host.mutation(api.accountDeletion.deleteMyData, {})
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      expect(statuses(account.subscriptions)).toEqual({
        sub_active: 'canceled',
        sub_unpaid: 'canceled',
        sub_paused: 'canceled',
        sub_ended: 'incomplete_expired',
        sub_other: 'active',
      })
      expect(statuses(account.sessions)).toEqual({ cs_1: 'expired' })
    }

    // Transient Stripe outage schedules a retry that completes cancellation once Stripe recovers.
    const tRetry = setupConvex()
    account.subscriptions = structuredClone(everyStatus)
    account.down = true
    await expect(
      tRetry.action(internal.billingStripe.endCustomerBilling, {
        customerId: 'cus_1',
      }),
    ).rejects.toThrow('Stripe is down')

    account.down = false
    await tRetry.finishAllScheduledFunctions(vi.runAllTimers)
    expect(statuses(account.subscriptions)).toMatchObject({
      sub_active: 'canceled',
      sub_unpaid: 'canceled',
      sub_paused: 'canceled',
    })
  })
})
