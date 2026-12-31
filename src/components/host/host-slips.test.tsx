// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostSlip } from './host-slips.tsx'
import type { HostSlipModel } from './host-slips.tsx'
import { shareOrCopyText } from '#/lib/bill-share.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { HOST_SLIP_COPY as C } from '#/lib/money-back-copy.ts'
import { COMBINED_PAYMENT_MESSAGES } from '../../../shared/combined-payment-messages.ts'
import type { Id } from '../../../convex/_generated/dataModel'

const mutate = vi.hoisted(() => vi.fn(() => Promise.resolve(null)))
vi.mock('convex/react', () => ({ useMutation: () => mutate }))

vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm: vi.fn().mockResolvedValue(false) }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

vi.mock('#/lib/bill-share.ts', () => ({ shareOrCopyText: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const seat = (id: string, label: string) => ({
  id,
  label,
  name: label,
  initials: label.slice(0, 1),
  hue: 0,
  isHost: false,
})

const part = (seatId: string, seatLabel: string, cents: number) => ({
  seatId,
  seatLabel,
  cents,
})

function slip(overrides: Partial<HostSlipModel> = {}): HostSlipModel {
  return {
    seat: seat('bobi', 'Боби'),
    status: 'paid',
    totals: { owedCents: 330, paidCents: 330, balanceCents: 0, status: 'paid' },
    units: 1,
    paidCents: 330,
    sentCents: 330,
    paidByLabel: null,
    myMoneyBack: null,
    othersOnMe: [],
    pending: null,
    ...overrides,
  }
}

function renderSlip(model: HostSlipModel, readOnly = false) {
  return render(
    <HostSlip
      billId={'bill1' as Id<'bills'>}
      slip={model}
      big
      readOnly={readOnly}
      restaurantName=""
      joinUrl={null}
      onOpen={() => {}}
    />,
  )
}

const giveBackButtons = () =>
  screen.queryAllByRole('button', { name: /^Върнах / })

describe('HostSlip money back', () => {
  it.each([
    ['only their own seat', [part('bobi', 'Боби', 50)], null],
    ['only a seat they paid for', [part('maria', 'Мария', 330)], 'Мария'],
    [
      'their own seat and others',
      [part('maria', 'Мария', 330), part('bobi', 'Боби', 50)],
      'себе си и Мария',
    ],
  ] as const)(
    'sums the sender’s money over %s, with one „Върнах ги“',
    (_, open, whom) => {
      renderSlip(
        slip({
          myMoneyBack: { open: [...open], returned: [], newestRefundCents: 0 },
        }),
      )
      const cents = open.reduce((sum, p) => sum + p.cents, 0)
      expect(screen.getByTestId('slip-overpaid').textContent).toContain(
        C.overpaid('Боби', formatEur(cents), whom),
      )
      expect(giveBackButtons()).toHaveLength(1)
      expect(giveBackButtons()[0].getAttribute('aria-label')).toBe(
        C.gaveBackAria(formatEur(cents), 'Боби'),
      )
    },
  )

  it('leaves „Потвърди“ to the banner while a transfer is Sent', () => {
    renderSlip(
      slip({
        status: 'pending',
        pending: {
          requestId: 'r1' as Id<'combinedPaymentRequests'>,
          totalCents: 330,
          payerId: 'bobi',
          payerLabel: 'Боби',
        },
        myMoneyBack: {
          open: [part('maria', 'Мария', 220)],
          returned: [],
          newestRefundCents: 0,
        },
      }),
    )
    // The dock's banner confirms the transfer; the Slip says it is marked.
    expect(screen.queryAllByRole('button', { name: /Потвърди/ })).toHaveLength(
      0,
    )
    expect(screen.getByTestId('slip-subtitle').textContent).toContain(
      C.transferMarked(formatEur(330)),
    )
    expect(giveBackButtons()).toHaveLength(1)
  })

  it('sums what went back, and the undo names only the newest refund', () => {
    // 1,50 € went back first, then 3,30 €: the undo takes the 3,30 €.
    renderSlip(
      slip({
        myMoneyBack: {
          open: [],
          returned: [part('maria', 'Мария', 480)],
          newestRefundCents: 330,
        },
      }),
    )
    expect(screen.getByTestId('slip-returned').textContent).toContain(
      C.returned(formatEur(480), 'Боби', 'Мария'),
    )
    expect(screen.getAllByRole('button', { name: /^Отмени/ })).toHaveLength(1)
    expect(
      screen.getByRole('button', { name: C.undoRefund(formatEur(330)) }),
    ).toBeTruthy()
    expect(giveBackButtons()).toHaveLength(0)
  })

  it('has no undo and no „Върнах ги“ when read-only', () => {
    renderSlip(
      slip({
        myMoneyBack: {
          open: [part('bobi', 'Боби', 50)],
          returned: [part('maria', 'Мария', 330)],
          newestRefundCents: 330,
        },
      }),
      true,
    )
    expect(screen.queryByRole('button', { name: /^Отмени/ })).toBeNull()
    expect(giveBackButtons()).toHaveLength(0)
  })

  it('only notes someone else’s money on a covered seat, with no buttons', () => {
    renderSlip(
      slip({
        seat: seat('maria', 'Мария'),
        totals: { owedCents: 0, paidCents: 0, balanceCents: 0, status: 'paid' },
        othersOnMe: [
          { toId: 'bobi', fromLabel: 'Боби', cents: 330, state: 'returned' },
          { toId: 'ani', fromLabel: 'Ани', cents: 120, state: 'open' },
        ],
      }),
    )
    // No amount: the sender's own Slip has the sum and the button.
    expect(screen.getByTestId('slip-returned-note').textContent).toBe(
      'Върнати на Боби.',
    )
    expect(screen.getByTestId('slip-overpaid-note').textContent).toBe(
      'Ани даде повече за Мария. Връщаш ги на Ани.',
    )
    expect(screen.queryAllByRole('button', { name: /Отмени/ })).toHaveLength(0)
    expect(giveBackButtons()).toHaveLength(0)
    // Owes nothing: said in words, not with a „Платено“ stamp.
    expect(screen.getByTestId('slip-owes-nothing').textContent).toBe(
      C.owesNothing,
    )
    expect(screen.queryByText(C.paidStamp)).toBeNull()
    // No „дял 0,00 €“ beside what it got.
    expect(screen.getByTestId('slip-subtitle').textContent).toBe(
      C.paid(formatEur(0)),
    )
  })

  it('says whose money paid a Covered seat', () => {
    renderSlip(
      slip({
        seat: seat('maria', 'Мария'),
        totals: {
          owedCents: 0,
          paidCents: 330,
          balanceCents: -330,
          status: 'paid',
        },
        paidByLabel: 'Боби',
        othersOnMe: [
          { toId: 'bobi', fromLabel: 'Боби', cents: 330, state: 'open' },
        ],
      }),
    )
    expect(screen.getByTestId('slip-subtitle').textContent).toBe(
      `платено от Боби ${formatEur(330)}`,
    )
  })

  it('never says „не дължи“ on the Host’s own seat', () => {
    renderSlip(
      slip({
        status: 'host',
        totals: { owedCents: 0, paidCents: 0, balanceCents: 0, status: 'paid' },
        paidCents: 330,
      }),
    )
    expect(screen.queryByTestId('slip-owes-nothing')).toBeNull()
  })

  it.each([
    ['its money all went back', 330, true],
    ['it never got any', 0, false],
  ])('a seat with a Share of 0 owes nothing when %s', (_, paidCents, shown) => {
    renderSlip(
      slip({
        status: 'empty',
        units: 0,
        totals: { owedCents: 0, paidCents: 0, balanceCents: 0, status: 'paid' },
        paidCents,
      }),
    )
    expect(screen.queryByTestId('slip-owes-nothing') !== null).toBe(shown)
    expect(screen.getByTestId('slip-subtitle').textContent).toBe(
      shown ? '' : C.nothingYet,
    )
  })

  it('a discount of 100% leaves what a Guest took on their slip', () => {
    renderSlip(
      slip({
        status: 'empty',
        units: 2,
        totals: { owedCents: 0, paidCents: 0, balanceCents: 0, status: 'paid' },
        paidCents: 0,
      }),
    )
    const subtitle = screen.getByTestId('slip-subtitle').textContent
    expect(subtitle).toContain(C.units(2))
    expect(subtitle).not.toContain(C.nothingYet)
  })

  it('leaves undoing a payment to the seat sheet', () => {
    renderSlip(slip())
    expect(screen.queryAllByRole('button', { name: /Отмени/ })).toHaveLength(0)
    expect(screen.getByText(C.paidStamp)).toBeTruthy()
  })

  it('says what was given in all when it paid for others too', () => {
    renderSlip(slip({ sentCents: 550 }))
    expect(screen.getByTestId('slip-sent').textContent).toBe(
      C.gaveInAll(formatEur(550)),
    )
    expect(screen.getByTestId('slip-subtitle').textContent).not.toMatch(/5,50/)
  })

  it('leaves „даде общо“ to the red line while money is to go back', () => {
    renderSlip(
      slip({
        paidCents: 220,
        sentCents: 550,
        totals: {
          owedCents: 220,
          paidCents: 220,
          balanceCents: 0,
          status: 'paid',
        },
        myMoneyBack: {
          open: [part('maria', 'Мария', 330)],
          returned: [],
          newestRefundCents: 0,
        },
      }),
    )
    expect(screen.queryByTestId('slip-sent')).toBeNull()
    expect(screen.getByTestId('slip-subtitle').textContent).toContain(
      C.share(formatEur(220)),
    )
  })

  it('drops „дял“ once the money went back', () => {
    renderSlip(
      slip({
        paidCents: 220,
        sentCents: 220,
        totals: {
          owedCents: 220,
          paidCents: 220,
          balanceCents: 0,
          status: 'paid',
        },
        myMoneyBack: {
          open: [],
          returned: [part('maria', 'Мария', 330)],
          newestRefundCents: 330,
        },
      }),
    )
    expect(screen.getByTestId('slip-subtitle').textContent).toBe(
      C.paid(formatEur(220)),
    )
  })

  it('keeps each label with its figure, net of refunds', () => {
    renderSlip(
      slip({
        paidCents: 1210,
        sentCents: 1210,
        myMoneyBack: {
          open: [part('bobi', 'Боби', 880)],
          returned: [],
          newestRefundCents: 0,
        },
      }),
    )
    const figures = [
      ...screen.getByTestId('slip-subtitle').querySelectorAll('.inline-block'),
    ].map((node) => node.textContent)
    expect(figures).toEqual([C.paid(formatEur(330)), C.share(formatEur(330))])
  })
})

describe('HostSlip „Напомни“', () => {
  const tapRemind = async () => {
    renderSlip(
      slip({
        status: 'owes',
        totals: {
          owedCents: 330,
          paidCents: 0,
          balanceCents: 330,
          status: 'unpaid',
        },
        paidCents: 0,
        sentCents: 0,
      }),
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: C.remind }))
      await Promise.resolve()
    })
  }

  it('says when the reminder went nowhere', async () => {
    vi.mocked(shareOrCopyText).mockRejectedValue(new Error('denied'))
    await tapRemind()
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('stays silent when the Host closes the share sheet', async () => {
    vi.mocked(shareOrCopyText).mockRejectedValue(
      Object.assign(new Error('closed'), { name: 'AbortError' }),
    )
    await tapRemind()
    expect(shareOrCopyText).toHaveBeenCalledTimes(1)
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('„Получих“', () => {
  it('records the whole rest in one tap, without claiming how it came', async () => {
    renderSlip(
      slip({
        status: 'owes',
        totals: {
          owedCents: 330,
          paidCents: 100,
          balanceCents: 230,
          status: 'partial',
        },
        paidCents: 100,
        sentCents: 100,
      }),
    )
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: C.receivedAria('Боби') }),
      )
      await Promise.resolve()
    })
    expect(mutate).toHaveBeenCalledExactlyOnceWith({
      billId: 'bill1',
      participantId: 'bobi',
      amountCents: 230,
      note: C.receivedNote,
    })
    expect(C.receivedNote).not.toBe(COMBINED_PAYMENT_MESSAGES.cashPaymentNote)
  })
})
