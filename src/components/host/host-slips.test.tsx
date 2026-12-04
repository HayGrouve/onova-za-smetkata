// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostSlip } from './host-slips.tsx'
import type { HostSlipModel } from './host-slips.tsx'
import { formatEur } from '#/lib/format-currency.ts'
import { HOST_SLIP_COPY as C } from '#/lib/money-back-copy.ts'
import type { Id } from '../../../convex/_generated/dataModel'

vi.mock('convex/react', () => ({
  useMutation: () => vi.fn(),
}))

vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm: vi.fn().mockResolvedValue(false) }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

afterEach(cleanup)

const seat = (id: string, label: string) => ({
  id,
  label,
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
      renderSlip(slip({ myMoneyBack: { open: [...open], returned: [] } }))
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

  it('puts „Потвърди“ above the overpay buttons while a transfer is Sent', () => {
    renderSlip(
      slip({
        status: 'pending',
        pending: {
          requestId: 'r1' as Id<'combinedPaymentRequests'>,
          totalCents: 330,
          payerId: 'bobi',
          payerLabel: 'Боби',
        },
        myMoneyBack: { open: [part('maria', 'Мария', 220)], returned: [] },
      }),
    )
    const confirm = screen.getByRole('button', {
      name: C.confirm(formatEur(330)),
    })
    const [giveBack] = giveBackButtons()
    expect(
      confirm.compareDocumentPosition(giveBack) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('offers „Отмени връщането“ on the sender’s Slip once given back', () => {
    renderSlip(
      slip({
        myMoneyBack: { open: [], returned: [part('maria', 'Мария', 330)] },
      }),
    )
    expect(screen.getByTestId('slip-returned').textContent).toContain(
      C.returned(formatEur(330), 'Боби', 'Мария'),
    )
    expect(screen.getByRole('button', { name: C.undoRefund })).toBeTruthy()
    expect(giveBackButtons()).toHaveLength(0)
  })

  it('has no undo and no „Върнах ги“ when read-only', () => {
    renderSlip(
      slip({
        myMoneyBack: {
          open: [part('bobi', 'Боби', 50)],
          returned: [part('maria', 'Мария', 330)],
        },
      }),
      true,
    )
    expect(screen.queryByRole('button', { name: C.undoRefund })).toBeNull()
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
    expect(screen.getByTestId('slip-returned-note').textContent).toBe(
      C.coveredReturned(formatEur(330), 'Боби'),
    )
    expect(screen.getByTestId('slip-overpaid-note').textContent).toBe(
      C.coveredOverpaid('Ани', formatEur(120), 'Мария'),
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

  it.each([
    ['its money all went back', 330, true],
    ['it never got any', 0, false],
  ])('a seat with a Share of 0 owes nothing when %s', (_, paidCents, shown) => {
    renderSlip(
      slip({
        status: 'empty',
        totals: { owedCents: 0, paidCents: 0, balanceCents: 0, status: 'paid' },
        paidCents,
      }),
    )
    expect(screen.queryByTestId('slip-owes-nothing') !== null).toBe(shown)
    expect(screen.getByTestId('slip-subtitle').textContent).toBe(
      shown ? '' : C.nothingYet,
    )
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

  it('keeps each label with its figure, net of refunds', () => {
    renderSlip(
      slip({
        paidCents: 1210,
        sentCents: 1210,
        myMoneyBack: { open: [part('bobi', 'Боби', 880)], returned: [] },
      }),
    )
    const figures = [
      ...screen
        .getByTestId('slip-subtitle')
        .querySelectorAll('.whitespace-nowrap'),
    ].map((node) => node.textContent)
    expect(figures).toEqual([C.paid(formatEur(330)), C.share(formatEur(330))])
  })
})
