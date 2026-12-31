import Stripe from 'stripe'
import { describe, expect, it } from 'vitest'
import {
  isSubscriptionSyncEvent,
  parseStripeEvent,
  verifyStripeSignature,
} from './stripeWebhook'

const secret = 'whsec_test_secret'
const payload = JSON.stringify({
  id: 'evt_1',
  type: 'customer.subscription.updated',
  data: { object: { id: 'sub_1', customer: 'cus_1' } },
})
const signedAt = 1_790_000_000

function stripeHeader(body: string, options: { secret?: string } = {}) {
  return new Stripe('sk_test_unused').webhooks.generateTestHeaderString({
    payload: body,
    secret: options.secret ?? secret,
    timestamp: signedAt,
  })
}

describe('stripeWebhook', () => {
  it('verifies Stripe signatures (including secret roll) and rejects tampering, wrong secret, missing header, and replays', async () => {
    const nowMs = signedAt * 1000
    const header = stripeHeader(payload)
    expect(
      await verifyStripeSignature({ payload, header, secret, nowMs }),
    ).toBe(true)
    expect(
      await verifyStripeSignature({
        payload,
        header: `${header},v1=${'0'.repeat(64)}`,
        secret,
        nowMs,
      }),
    ).toBe(true)

    expect(
      await verifyStripeSignature({
        payload: payload.replace('cus_1', 'cus_2'),
        header,
        secret,
        nowMs,
      }),
    ).toBe(false)
    expect(
      await verifyStripeSignature({
        payload,
        header: stripeHeader(payload, { secret: 'whsec_other' }),
        secret,
        nowMs,
      }),
    ).toBe(false)
    expect(
      await verifyStripeSignature({ payload, header: null, secret, nowMs }),
    ).toBe(false)
    expect(
      await verifyStripeSignature({
        payload,
        header,
        secret,
        nowMs: nowMs + 301_000,
      }),
    ).toBe(false)
  })

  it('parses Stripe events (plain, expanded, missing customer, invalid JSON) and filters sync events', () => {
    expect(parseStripeEvent(payload)).toEqual({
      id: 'evt_1',
      type: 'customer.subscription.updated',
      customerId: 'cus_1',
    })
    expect(
      parseStripeEvent(
        JSON.stringify({
          id: 'evt_2',
          type: 'checkout.session.completed',
          data: { object: { customer: { id: 'cus_9' } } },
        }),
      )?.customerId,
    ).toBe('cus_9')
    expect(
      parseStripeEvent(
        JSON.stringify({
          id: 'evt_3',
          type: 'product.created',
          data: { object: {} },
        }),
      )?.customerId,
    ).toBeNull()
    expect(parseStripeEvent('not json')).toBeNull()
    expect(parseStripeEvent('{"type":"x"}')).toBeNull()

    expect(isSubscriptionSyncEvent('invoice.payment_failed')).toBe(true)
    expect(isSubscriptionSyncEvent('customer.subscription.deleted')).toBe(true)
    expect(isSubscriptionSyncEvent('product.updated')).toBe(false)
  })
})
