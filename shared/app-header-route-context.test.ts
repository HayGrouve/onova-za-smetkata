import { describe, expect, it } from 'vitest'
import {
  isGuestPage,
  isGuestRouteContext,
  resolveAppHeaderRouteContext,
} from './app-header-route-context'

describe('app-header-route-context', () => {
  it('resolves route contexts across Host, Guest, and subscription pages', () => {
    expect(resolveAppHeaderRouteContext('/abonament', '', undefined)).toBe(
      'subscription',
    )
    expect(resolveAppHeaderRouteContext('/', '', undefined)).toBe('home')
    expect(resolveAppHeaderRouteContext('/login', '', undefined)).toBe('login')
    expect(
      resolveAppHeaderRouteContext('/bills/bill_1/join', '', 'bill_1'),
    ).toBe('guestJoin')
    expect(
      resolveAppHeaderRouteContext('/bills/bill_1/claim', '', 'bill_1'),
    ).toBe('guestClaim')
    expect(
      resolveAppHeaderRouteContext('/bills/bill_1/pay', '?t=abc', 'bill_1'),
    ).toBe('guestPay')
    expect(
      resolveAppHeaderRouteContext(
        '/bills/bill_1/claim',
        '?mode=host',
        'bill_1',
      ),
    ).toBe('hostClaim')
    expect(
      resolveAppHeaderRouteContext('/bills/bill_1/summary', '', 'bill_1'),
    ).toBe('summary')
    expect(resolveAppHeaderRouteContext('/bills/bill_1', '', 'bill_1')).toBe(
      'editor',
    )
  })

  it('keeps Clerk off Guest share-link pages and on Host pages (including ?mode=host)', () => {
    expect(isGuestRouteContext('guestJoin')).toBe(true)
    expect(isGuestRouteContext('guestClaim')).toBe(true)
    expect(isGuestRouteContext('guestPay')).toBe(true)
    expect(isGuestRouteContext('hostClaim')).toBe(false)

    expect(isGuestPage('/bills/bill_1/join', '?t=abc')).toBe(true)
    expect(isGuestPage('/bills/bill_1/claim', '?t=abc')).toBe(true)
    expect(isGuestPage('/bills/bill_1/pay', '?t=abc')).toBe(true)
    expect(isGuestPage('/bills/bill_1/claim', '?mode=host')).toBe(false)
    expect(isGuestPage('/bills/bill_1', '')).toBe(false)
    expect(isGuestPage('/login', '?redirect=%2Fbills%2Fbill_1%2Fjoin')).toBe(
      false,
    )
    expect(isGuestPage('/quick-bill', '')).toBe(false)
  })
})
