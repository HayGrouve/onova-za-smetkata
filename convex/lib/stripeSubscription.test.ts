import { describe, expect, it } from 'vitest'
import { getEffectiveTier, PAST_DUE_GRACE_MS } from './hostTier'
import {
  billingFieldsFromSubscription,
  pickCurrentSubscription,
  toSubscriptionSnapshot,
} from './stripeSubscription'
import type {
  StripeSubscriptionLike,
  SubscriptionSnapshot,
} from './stripeSubscription'

const now = Date.UTC(2026, 9, 2, 12, 0, 0)
const nowSeconds = now / 1000
const DAY = 86_400
const noHistory = { subscriptionStatus: undefined, graceUntil: undefined }

function stripeSub(
  overrides: Partial<StripeSubscriptionLike> = {},
): StripeSubscriptionLike {
  return {
    id: 'sub_1',
    status: 'active',
    created: nowSeconds - 10 * DAY,
    cancel_at_period_end: false,
    ended_at: null,
    items: { data: [{ current_period_end: nowSeconds + 20 * DAY }] },
    ...overrides,
  }
}

const snap = (overrides: Partial<StripeSubscriptionLike> = {}) =>
  toSubscriptionSnapshot(stripeSub(overrides))

const tierAfterSync = (
  subscription: SubscriptionSnapshot | null,
  at = now,
  previous = noHistory,
) =>
  getEffectiveTier(
    billingFieldsFromSubscription(subscription, previous, now),
    at,
  )

describe('stripeSubscription', () => {
  it('pickCurrentSubscription prefers paying over newer ended and takes newest among equals', () => {
    const live = stripeSub({ id: 'sub_live' })
    const ended = stripeSub({
      id: 'sub_old',
      status: 'canceled',
      created: nowSeconds,
    })
    expect(pickCurrentSubscription([ended, live])?.id).toBe('sub_live')
    expect(
      pickCurrentSubscription([
        stripeSub({ id: 'a', status: 'canceled' }),
        stripeSub({ id: 'b', status: 'canceled', created: nowSeconds }),
      ])?.id,
    ).toBe('b')
    expect(pickCurrentSubscription([])).toBeNull()
  })

  it('grants Pro for active, trialing, and cancel-at-period-end, and revokes on ended or immediate cancel', () => {
    expect(tierAfterSync(snap())).toBe('pro')
    expect(tierAfterSync(snap({ status: 'trialing' }))).toBe('pro')

    const cancelling = billingFieldsFromSubscription(
      snap({ cancel_at_period_end: true }),
      noHistory,
      now,
    )
    expect(cancelling.cancelAtPeriodEnd).toBe(true)
    expect(getEffectiveTier(cancelling, now)).toBe('pro')
    expect(
      tierAfterSync(snap({ status: 'canceled', ended_at: nowSeconds - 60 })),
    ).toBe('free')
    expect(
      tierAfterSync(
        snap({ status: 'canceled', ended_at: nowSeconds }),
        now + 1,
      ),
    ).toBe('free')
  })

  it('preserves past_due grace window from first failure and resets incomplete/paused/unpaid/null to Free', () => {
    const pastDue = snap({ status: 'past_due' })
    const first = billingFieldsFromSubscription(pastDue, noHistory, now)
    expect(getEffectiveTier(first, now + PAST_DUE_GRACE_MS - 1)).toBe('pro')
    expect(getEffectiveTier(first, now + PAST_DUE_GRACE_MS + 1)).toBe('free')
    const later = billingFieldsFromSubscription(
      pastDue,
      { subscriptionStatus: 'past_due', graceUntil: first.graceUntil },
      now + 3 * DAY * 1000,
    )
    expect(later.graceUntil).toBe(first.graceUntil)

    for (const status of ['incomplete', 'paused', 'unpaid']) {
      expect(tierAfterSync(snap({ status }))).toBe('free')
    }
    expect(billingFieldsFromSubscription(null, noHistory, now).plan).toBe(
      'free',
    )
  })
})
