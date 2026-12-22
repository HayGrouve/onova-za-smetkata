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

function renderWaiting(count: number) {
  const waiting = (n: number) =>
    NAMES.slice(0, n).map((name) => ({
      _id: `request-${name}`,
      payerParticipantId: name,
      coveredParticipantIds: [],
      totalCents: 330,
      method: 'cash',
    }))
  const ui = () => (
    <SeatsProvider participants={participants} hostParticipantId={undefined}>
      <CombinedPaymentBanner billId={'bill' as Id<'bills'>} />
    </SeatsProvider>
  )
  pending = waiting(count)
  const view = render(ui())
  return {
    left: (names: string[]) => {
      pending = waiting(NAMES.length).filter((r) =>
        names.includes(r.payerParticipantId),
      )
      view.rerender(ui())
    },
  }
}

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

  it('a double tap does not confirm the payment that moves up', async () => {
    const { left } = renderWaiting(2)
    await act(async () => {
      fireEvent.click(confirms()[0])
      await Promise.resolve()
    })
    left(['Боби'])
    fireEvent.click(confirms()[0])
    expect(answer).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(1_000))
    fireEvent.click(confirms()[0])
    expect(answer).toHaveBeenCalledTimes(2)
  })
})
