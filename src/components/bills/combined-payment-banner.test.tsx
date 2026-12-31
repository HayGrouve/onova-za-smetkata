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
  cleanup()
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
  it('shows a single payment alone, opens all in a dialog when multiple wait, and keeps it closed after emptying', () => {
    renderWaiting(1)
    expect(confirms()).toHaveLength(1)
    expect(screen.queryByText(/^Още/)).toBeNull()

    const { now } = renderWaiting(4)
    expect(confirms()).toHaveLength(1)
    expect(screen.getByText(/^Ани/)).toBeTruthy()
    expect(screen.queryByText(/^Боби/)).toBeNull()

    fireEvent.click(screen.getByText(PAYMENTS_WAITING_COPY.more(3)))
    const list = within(screen.getByRole('dialog'))
    expect(
      list.getAllByRole('button', { name: COMBINED_PAYMENT_MESSAGES.confirm }),
    ).toHaveLength(4)

    // Closing the last payment closes the list; new payments do not reopen it.
    now([])
    expect(screen.queryByRole('dialog')).toBeNull()
    now(['Вики', 'Гери'])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('cuts long names never the money (transfer and cash, dock and list), and summarizes >2 covered seats', () => {
    for (const [method, money] of [
      [undefined, 'отбеляза превод 1234,50 €'],
      ['cash', 'ще даде 1234,50 € в брой'],
    ] as const) {
      cleanup()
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
    }

    cleanup()
    pending = [
      {
        _id: 'a',
        payerParticipantId: 'Ани',
        coveredParticipantIds: ['Боби', 'Вики', 'Гери', 'Гост'],
        totalCents: 330,
      },
    ]
    render(tree())
    expect(screen.getByText(/и още 2$/).textContent).toMatch(
      /и за Боби, Вики и още 2$/,
    )
  })

  it('pins the earliest-sent payment on screen even when a newer arrival claims an older timestamp', () => {
    renderWaiting(2, { Ани: 20, Боби: 10 })
    expect(screen.getByText(/^Боби/)).toBeTruthy()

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

  it('guards dock taps right after confirm shift, withdrawal, or initial pop-up', async () => {
    // Double tap does not confirm the payment that moves up.
    const afterConfirm = renderWaiting(2)
    await act(async () => {
      fireEvent.click(confirms()[0])
      await Promise.resolve()
    })
    afterConfirm.now(['Боби'])
    fireEvent.click(confirms()[0])
    expect(answer).toHaveBeenCalledTimes(1)
    settle()
    fireEvent.click(confirms()[0])
    expect(answer).toHaveBeenCalledTimes(2)

    // Withdrawal of the payment on screen guards the replacement until settled.
    answer.mockClear()
    const afterWithdraw = renderWaiting(2)
    afterWithdraw.now(['Боби'])
    fireEvent.click(confirms()[0])
    expect(answer).not.toHaveBeenCalled()
    settle()
    fireEvent.click(confirms()[0])
    expect(answer).toHaveBeenCalledWith({
      billId: 'bill',
      requestId: 'request-Боби',
    })

    // First payment popping up takes no immediate tap.
    answer.mockClear()
    const fromEmpty = renderWaiting(0)
    fromEmpty.now(['Ани'])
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
})
