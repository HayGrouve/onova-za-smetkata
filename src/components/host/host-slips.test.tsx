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

describe('HostSlip', () => {
  it('sums sender overpayments with one „Върнах ги“ across own/covered seats, and hides refund actions when read-only', () => {
    for (const [open, whom] of [
      [[part('bobi', 'Боби', 50)], null],
      [[part('maria', 'Мария', 330)], 'Мария'],
      [
        [part('maria', 'Мария', 330), part('bobi', 'Боби', 50)],
        'себе си и Мария',
      ],
    ] as const) {
      cleanup()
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
    }

    cleanup()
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

  it('sums returned refunds with undo for only the newest one, drops „дял“ after refund, and keeps net figures inline', () => {
    // 1,50 € went back first, then 3,30 €: the undo takes the 3,30 €.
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
    expect(screen.getByTestId('slip-subtitle').textContent).toBe(
      C.paid(formatEur(220)),
    )

    cleanup()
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

  it('handles pending transfers, settled „Платено“ without undo, and „даде общо“ with/without open overpay', () => {
    // Pending transfer: the dock's banner confirms it; the Slip says it is marked.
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
    expect(screen.queryAllByRole('button', { name: /Потвърди/ })).toHaveLength(
      0,
    )
    expect(screen.getByTestId('slip-subtitle').textContent).toContain(
      C.transferMarked(formatEur(330)),
    )
    expect(giveBackButtons()).toHaveLength(1)

    // Paid slip leaves undoing to the seat sheet, and shows „даде общо“ when covering others.
    cleanup()
    renderSlip(slip({ sentCents: 550 }))
    expect(screen.queryAllByRole('button', { name: /Отмени/ })).toHaveLength(0)
    expect(screen.getByText(C.paidStamp)).toBeTruthy()
    expect(screen.getByTestId('slip-sent').textContent).toBe(
      C.gaveInAll(formatEur(550)),
    )
    expect(screen.getByTestId('slip-subtitle').textContent).not.toMatch(/5,50/)

    // While money is to go back, „даде общо“ yields to the red line and subtitle shows share.
    cleanup()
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

  it('on covered seats notes someone else’s money without buttons and says whose money paid', () => {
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
    expect(screen.getByTestId('slip-returned-note').textContent).toBe(
      'Върнати на Боби.',
    )
    expect(screen.getByTestId('slip-overpaid-note').textContent).toBe(
      'Ани даде повече за Мария. Връщаш ги на Ани.',
    )
    expect(screen.queryAllByRole('button', { name: /Отмени/ })).toHaveLength(0)
    expect(giveBackButtons()).toHaveLength(0)
    expect(screen.getByTestId('slip-owes-nothing').textContent).toBe(
      C.owesNothing,
    )
    expect(screen.queryByText(C.paidStamp)).toBeNull()
    expect(screen.getByTestId('slip-subtitle').textContent).toBe(
      C.paid(formatEur(0)),
    )

    cleanup()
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

  it('distinguishes Host, empty, refunded-to-zero, and 100%-discounted seats', () => {
    // Host seat never says „не дължи“.
    renderSlip(
      slip({
        status: 'host',
        totals: { owedCents: 0, paidCents: 0, balanceCents: 0, status: 'paid' },
        paidCents: 330,
      }),
    )
    expect(screen.queryByTestId('slip-owes-nothing')).toBeNull()

    // Share of 0 owes nothing only when money went back, not when it never got any.
    for (const [paidCents, shown] of [
      [330, true],
      [0, false],
    ] as const) {
      cleanup()
      renderSlip(
        slip({
          status: 'empty',
          units: 0,
          totals: {
            owedCents: 0,
            paidCents: 0,
            balanceCents: 0,
            status: 'paid',
          },
          paidCents,
        }),
      )
      expect(screen.queryByTestId('slip-owes-nothing') !== null).toBe(shown)
      expect(screen.getByTestId('slip-subtitle').textContent).toBe(
        shown ? '' : C.nothingYet,
      )
    }

    // 100% discount leaves what a Guest took on their slip.
    cleanup()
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

  it('„Напомни“ toasts on share failure but stays silent on AbortError', async () => {
    const tapRemind = async () => {
      cleanup()
      vi.clearAllMocks()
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

    vi.mocked(shareOrCopyText).mockRejectedValueOnce(new Error('denied'))
    await tapRemind()
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.success).not.toHaveBeenCalled()

    vi.mocked(shareOrCopyText).mockRejectedValueOnce(
      Object.assign(new Error('closed'), { name: 'AbortError' }),
    )
    await tapRemind()
    expect(shareOrCopyText).toHaveBeenCalledTimes(1)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('„Получих“ records the whole rest in one tap, without claiming how it came', async () => {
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
