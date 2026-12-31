// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import { useMutation, useQuery } from 'convex/react'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CombinedPaymentBanner,
  PAYMENTS_WAITING_COPY,
} from './combined-payment-banner.tsx'
import { SeatsProvider } from '#/components/receipt/seats.tsx'
import { COMBINED_PAYMENT_MESSAGES } from '../../../shared/combined-payment-messages.ts'
import type { Doc, Id } from '../../../convex/_generated/dataModel'

vi.mock('convex/react', () => ({ useMutation: vi.fn(), useQuery: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm: vi.fn() }),
}))

const NAMES = ['Ани', 'Боби', 'Вики', 'Гери']
const participants = NAMES.map((name, sortOrder) => ({
  _id: name,
  name,
  sortOrder,
})) as unknown as Doc<'participants'>[]

let pending: Array<Record<string, unknown>> = []
const answer = vi.fn(() => Promise.resolve(null))

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(useMutation).mockReturnValue(
    answer as unknown as ReturnType<typeof useMutation>,
  )
  vi.mocked(useQuery).mockImplementation(((
    query: Parameters<typeof getFunctionName>[0],
  ) =>
    getFunctionName(query) === 'bills:get'
      ? { participants }
      : pending) as unknown as typeof useQuery)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

const tree = () => (
  <SeatsProvider participants={participants} hostParticipantId={undefined}>
    <CombinedPaymentBanner billId={'bill' as Id<'bills'>} />
  </SeatsProvider>
)

function renderWaiting(count: number, sentAt: Record<string, number> = {}) {
  const waiting = (names: string[]) =>
    names.map((name) => ({
      _id: `request-${name}`,
      payerParticipantId: name,
      coveredParticipantIds: [],
      totalCents: 330,
      method: 'cash',
      transferInitiatedAt: sentAt[name] ?? NAMES.indexOf(name),
    }))
  pending = waiting(NAMES.slice(0, count))
  const view = render(tree())
  settle()
  return {
    /** The server's list now, in its own order (seats picked first, first). */
    now: (names: string[]) => {
      pending = waiting(names)
      view.rerender(tree())
    },
  }
}

/** Past the moment in which a payment that just appeared takes no tap. */
const settle = () => act(() => vi.advanceTimersByTime(1_000))

const confirms = () =>
  screen.getAllByRole('button', { name: COMBINED_PAYMENT_MESSAGES.confirm })

describe('payments waiting in the dock', () => {
  it('one shows alone, without a way to more', () => {
    renderWaiting(1)
    expect(confirms()).toHaveLength(1)
    expect(screen.queryByText(/^Още/)).toBeNull()
  })

  it('of four shows the first, and opens them all', () => {
    renderWaiting(4)
    expect(confirms()).toHaveLength(1)
    expect(screen.getByText(/^Ани/)).toBeTruthy()
    expect(screen.queryByText(/^Боби/)).toBeNull()

    fireEvent.click(screen.getByText(PAYMENTS_WAITING_COPY.more(3)))
    const list = within(screen.getByRole('dialog'))
    expect(
      list.getAllByRole('button', { name: COMBINED_PAYMENT_MESSAGES.confirm }),
    ).toHaveLength(4)
  })

  it.each([
    ['transfer', undefined, 'отбеляза превод 1234,50 €'],
    ['cash', 'cash', 'ще даде 1234,50 € в брой'],
  ])(
    'cuts long names, never the money (%s, dock and list)',
    (_, method, money) => {
      renderWaiting(2)
      const request = {
        payerParticipantId: 'Ани',
        coveredParticipantIds: ['Боби', 'Вики'],
        totalCents: 123_450,
        method,
      }
      pending = [
        { ...request, _id: 'a', transferInitiatedAt: 0 },
        { ...request, _id: 'b', transferInitiatedAt: 1 },
      ]
      cleanup()
      render(tree())
      fireEvent.click(screen.getByText(PAYMENTS_WAITING_COPY.more(1)))
      const [dock, ...list] = screen.getAllByText((_text, el) =>
        /^Ани .* и за Боби и Вики$/.test(el?.textContent ?? ''),
      )
      expect(list).toHaveLength(2)
      for (const line of [dock, ...list]) {
        expect(line.textContent.replace(/\s/g, ' ')).toContain(money)
      }
      for (let el: Element | null = dock; el; el = el.parentElement) {
        expect(el.className).not.toMatch(/truncate|line-clamp|overflow-hidden/)
      }
      const cut = [...dock.querySelectorAll('.truncate')]
      expect(cut.map((el) => el.textContent)).toEqual(['Ани', 'Боби', 'Вики'])
      expect(list[0].querySelector('.truncate')).toBeNull()
    },
  )

  it('for a whole table names two in the dock and counts the rest', () => {
    renderWaiting(1)
    pending = [
      {
        _id: 'a',
        payerParticipantId: 'Ани',
        coveredParticipantIds: ['Боби', 'Вики', 'Гери', 'Гост'],
        totalCents: 330,
      },
    ]
    cleanup()
    render(tree())
    expect(screen.getByText(/и още 2$/).textContent).toMatch(
      /и за Боби, Вики и още 2$/,
    )
  })

  it('a double tap does not confirm the payment that moves up', async () => {
    const { now } = renderWaiting(2)
    await act(async () => {
      fireEvent.click(confirms()[0])
      await Promise.resolve()
    })
    now(['Боби'])
    fireEvent.click(confirms()[0])
    expect(answer).toHaveBeenCalledTimes(1)
    settle()
    fireEvent.click(confirms()[0])
    expect(answer).toHaveBeenCalledTimes(2)
  })

  it('shows the one sent first, not the one whose seats were picked first', () => {
    renderWaiting(2, { Ани: 20, Боби: 10 })
    expect(screen.getByText(/^Боби/)).toBeTruthy()
  })

  it('a new payment never takes the place of the one on screen', () => {
    // Боби's list comes first from the server, and even claims an older time.
    const { now } = renderWaiting(1, { Боби: -5 })
    now(['Боби', 'Ани'])
    expect(screen.getByText(/^Ани/)).toBeTruthy()
    fireEvent.click(confirms()[0])
    expect(answer).toHaveBeenCalledWith({
      billId: 'bill',
      requestId: 'request-Ани',
    })
  })

  it('takes no tap right after the payment on screen was taken back', () => {
    const { now } = renderWaiting(2)
    now(['Боби'])
    fireEvent.click(confirms()[0])
    expect(answer).not.toHaveBeenCalled()
    settle()
    fireEvent.click(confirms()[0])
    expect(answer).toHaveBeenCalledWith({
      billId: 'bill',
      requestId: 'request-Боби',
    })
  })

  it('takes no tap right after a first payment pops up', () => {
    const { now } = renderWaiting(0)
    now(['Ани'])
    fireEvent.click(confirms()[0])
    expect(answer).not.toHaveBeenCalled()
  })

  it('in the open list, rows that moved take no tap at first', () => {
    const { now } = renderWaiting(3)
    fireEvent.click(screen.getByText(PAYMENTS_WAITING_COPY.more(2)))
    now(['Ани', 'Вики'])
    const row = () =>
      within(screen.getByRole('dialog')).getAllByRole('button', {
        name: COMBINED_PAYMENT_MESSAGES.confirm,
      })[1]
    fireEvent.click(row())
    expect(answer).not.toHaveBeenCalled()
    settle()
    fireEvent.click(row())
    expect(answer).toHaveBeenCalledTimes(1)
  })

  it('closes the list with the last payment; the next one opens nothing', () => {
    const { now } = renderWaiting(2)
    fireEvent.click(screen.getByText(PAYMENTS_WAITING_COPY.more(1)))
    now([])
    expect(screen.queryByRole('dialog')).toBeNull()
    now(['Вики', 'Гери'])
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
