// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WaitingPaymentsNotice } from './waiting-payments-notice.tsx'
import { HostAuthContext } from '#/hooks/use-host-auth.ts'

let location = { pathname: '/', searchStr: '' }
let waiting: Array<{ billId: string; restaurantName: string; names: string[] }>
const asked = vi.fn()
let failure: Error | null = null

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<object>()),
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
    if (failure) throw failure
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
  failure = null
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

function open(pathname: string, searchStr = '', isSignedIn = true) {
  cleanup()
  location = { pathname, searchStr }
  render(
    <HostAuthContext.Provider value={{ isLoaded: true, isSignedIn }}>
      <WaitingPaymentsNotice />
      <main>Страницата</main>
    </HostAuthContext.Provider>,
  )
  return screen.queryByRole('link')
}

describe('WaitingPaymentsNotice', () => {
  it('shows on other Host screens, links to step 4, and excludes the current waiting bill', () => {
    for (const pathname of [
      '/',
      '/bills/b9',
      '/bills/b9/summary',
      '/abonament',
      '/quick-bill',
    ]) {
      const link = open(pathname)
      expect(link?.getAttribute('href')).toBe('/bills/b1?step=4')
      expect(link?.textContent).toContain('Механа')
      expect(link?.textContent).toContain('2 души')
      expect(link?.textContent).toContain('и още 1 сметка')
    }

    // On a bill that waits, shows only the other waiting bill (or nothing if none).
    expect(open('/bills/b1')?.getAttribute('href')).toBe('/bills/b2?step=4')
    waiting = waiting.slice(0, 1)
    expect(open('/bills/b1')).toBeNull()
  })

  it('reads out one clean sentence across singular and plural people and bills', () => {
    for (const [names, count, text] of [
      [
        ['Ани'],
        2,
        'Ани чака потвърждение. Механа и още 1 сметка. Отвори сметката',
      ],
      [
        ['Ани', 'Боби'],
        1,
        '2 души чакат потвърждение. Механа. Отвори сметката',
      ],
      [
        ['Ани'],
        9,
        'Ани чака потвърждение. Механа и още 8 сметки. Отвори сметката',
      ],
    ] as const) {
      waiting = Array.from({ length: count }, (_, i) => ({
        billId: `b${i}`,
        restaurantName: 'Механа',
        names: [...names],
      }))
      open('/')
      expect(screen.getByRole('link', { name: text })).toBeTruthy()
    }
  })

  it('cuts only the names, never „чака“ or how many more bills', () => {
    waiting[0].names = ['Александра-Мария']
    open('/')
    for (const [text, cut] of [
      ['Александра-Мария', true],
      ['чака потвърждение', false],
      ['Механа', true],
      ['и още 1 сметка', false],
    ] as const) {
      expect(screen.getByText(text).className.includes('truncate')).toBe(cut)
    }
  })

  it('shows and queries nothing on guest routes, quick-bill guest views, or signed-out sessions', () => {
    for (const [path, search, auth] of [
      ['/bills/b1/join', '?t=x', true],
      ['/bills/b1/claim', '?t=x', true],
      ['/bills/b1/pay', '?t=x', true],
      ['/quick-bill', '?view=seats', true],
      ['/quick-bill', '?view=turn&seat=s1', true],
      ['/', '', false],
    ] as const) {
      expect(open(path, search, auth)).toBeNull()
      expect(asked).not.toHaveBeenCalled()
    }
  })

  it('keeps an empty live region when nothing waits, and leaves the page intact if the query fails', () => {
    waiting = []
    open('/')
    expect(screen.getByRole('status').textContent).toBe('')

    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    failure = new Error('Could not find public function')
    expect(open('/')).toBeNull()
    expect(screen.getByRole('main').textContent).toBe('Страницата')
  })
})
