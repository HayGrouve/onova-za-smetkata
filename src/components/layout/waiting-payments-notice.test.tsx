// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  WAITING_NOTICE_COPY,
  WaitingPaymentsNotice,
} from './waiting-payments-notice.tsx'
import { HostAuthContext } from '#/hooks/use-host-auth.ts'

let location = { pathname: '/', searchStr: '' }
let waiting: Array<{ billId: string; restaurantName: string; names: string[] }>
const asked = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location }),
  Link: ({
    params,
    search,
    children,
  }: {
    params: { billId: string }
    search: { step: number }
    children: ReactNode
  }) => <a href={`/bills/${params.billId}?step=${search.step}`}>{children}</a>,
}))
vi.mock('convex/react', () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useQuery: (_: unknown, args: unknown) => {
    if (args === 'skip') return undefined
    asked()
    return waiting
  },
}))

beforeEach(() => {
  waiting = [
    { billId: 'b1', restaurantName: 'Механа', names: ['Ани', 'Боби'] },
    { billId: 'b2', restaurantName: '', names: ['Вики'] },
  ]
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function open(pathname: string, searchStr = '', isSignedIn = true) {
  location = { pathname, searchStr }
  render(
    <HostAuthContext.Provider value={{ isLoaded: true, isSignedIn }}>
      <WaitingPaymentsNotice />
    </HostAuthContext.Provider>,
  )
  return screen.queryByRole('link')
}

describe('WaitingPaymentsNotice', () => {
  it.each(['/', '/bills/b9', '/bills/b9/summary', '/abonament', '/quick-bill'])(
    'on %s names the bill and how many wait, and leads to it',
    (pathname) => {
      const link = open(pathname)
      expect(link?.getAttribute('href')).toBe('/bills/b1?step=4')
      expect(link?.textContent).toContain('Механа')
      expect(link?.textContent).toContain(
        WAITING_NOTICE_COPY.who(['Ани', 'Боби']),
      )
      expect(link?.textContent).toContain(WAITING_NOTICE_COPY.moreBills(1))
    },
  )

  it('on a bill that waits shows only the other one', () => {
    expect(open('/bills/b1')?.getAttribute('href')).toBe('/bills/b2?step=4')
    cleanup()
    waiting = waiting.slice(0, 1)
    expect(open('/bills/b1')).toBeNull()
  })

  it.each([
    ['/bills/b1/join', '?t=x', true],
    ['/bills/b1/claim', '?t=x', true],
    ['/bills/b1/pay', '?t=x', true],
    ['/quick-bill', '?view=seats', true],
    ['/quick-bill', '?view=turn&seat=s1', true],
    ['/', '', false],
  ])('on %s%s (signed in: %s) shows and asks nothing', (path, search, auth) => {
    expect(open(path, search, auth)).toBeNull()
    expect(asked).not.toHaveBeenCalled()
  })

  it('keeps its live region while nothing waits, so the news is read out', () => {
    waiting = []
    open('/')
    expect(screen.getByRole('status').textContent).toBe('')
  })
})
