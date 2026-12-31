import { describe, expect, it } from 'vitest'
import {
  getEffectiveTier,
  FREE_BILLS_PER_MONTH,
  FREE_FRIEND_GROUPS,
  FREE_OCR_PER_MONTH,
  getFriendGroupLimit,
  getMonthlyBillLimit,
  getMonthlyOcrLimit,
} from './hostTier'
import type { UserBillingFields } from './hostTier'

const now = Date.UTC(2026, 6, 15, 12, 0, 0)
const user = (
  overrides: Partial<UserBillingFields> = {},
): UserBillingFields => ({
  plan: 'free',
  subscriptionStatus: undefined,
  currentPeriodEnd: undefined,
  graceUntil: undefined,
  ...overrides,
})

describe('hostTier', () => {
  it('returns free for default users and pro for active subscriptions', () => {
    expect(getEffectiveTier(user(), now)).toBe('free')
    expect(
      getEffectiveTier(
        user({ plan: 'pro', subscriptionStatus: 'active' }),
        now,
      ),
    ).toBe('pro')
  })

  it('keeps canceled Pro active until period end, then reverts to free', () => {
    expect(
      getEffectiveTier(
        user({
          plan: 'pro',
          subscriptionStatus: 'canceled',
          currentPeriodEnd: now + 86_400_000,
        }),
        now,
      ),
    ).toBe('pro')
    expect(
      getEffectiveTier(
        user({
          plan: 'pro',
          subscriptionStatus: 'canceled',
          currentPeriodEnd: now - 1,
        }),
        now,
      ),
    ).toBe('free')
  })

  it('keeps past_due Pro active only during graceUntil and enforces Free vs Pro limits', () => {
    expect(
      getEffectiveTier(
        user({
          plan: 'pro',
          subscriptionStatus: 'past_due',
          graceUntil: now + 86_400_000,
        }),
        now,
      ),
    ).toBe('pro')
    expect(
      getEffectiveTier(
        user({
          plan: 'pro',
          subscriptionStatus: 'past_due',
          graceUntil: now - 1,
        }),
        now,
      ),
    ).toBe('free')

    expect(getMonthlyBillLimit('free')).toBe(FREE_BILLS_PER_MONTH)
    expect(getMonthlyOcrLimit('free')).toBe(FREE_OCR_PER_MONTH)
    expect(getFriendGroupLimit('free')).toBe(FREE_FRIEND_GROUPS)
    expect(getMonthlyBillLimit('pro')).toBeNull()
    expect(getMonthlyOcrLimit('pro')).toBeNull()
    expect(getFriendGroupLimit('pro')).toBe(50)
  })
})
