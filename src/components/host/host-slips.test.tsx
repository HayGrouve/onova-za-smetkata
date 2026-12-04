// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostSlip, slipUndo } from './host-slips.tsx'
import type { HostSlipModel } from './host-slips.tsx'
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

function slip(overrides: Partial<HostSlipModel> = {}): HostSlipModel {
  return {
    seat: seat('bobi', 'Боби'),
    status: 'paid',
    totals: { owedCents: 330, paidCents: 330, balanceCents: 0, status: 'paid' },
    units: 1,
    paidCents: 330,
    sentCents: 330,
    moneyBack: { open: [], returned: [], kept: [] },
    lastRow: 'payment',
    waitingForMe: [],
    settledForMe: [],
    pending: null,
    ...overrides,
  }
}

function renderSlip(model: HostSlipModel) {
  return render(
    <HostSlip
      billId={'bill1' as Id<'bills'>}
      slip={model}
      big
      readOnly={false}
      restaurantName=""
      joinUrl={null}
      onOpen={() => {}}
    />,
  )
}

describe('slipUndo', () => {
  it.each([
    ['a refund, Share 0', 'empty', 'refund', 'refund'],
    ['a refund, still owes', 'owes', 'refund', 'refund'],
    ['kept money, Share 0', 'empty', 'kept', 'kept'],
    ['a payment on a paid seat', 'paid', 'payment', 'payment'],
    ['a payment while it still owes', 'owes', 'payment', null],
    ['the Host', 'host', 'refund', null],
    ['nothing recorded', 'empty', null, null],
  ] as const)('after %s', (_, status, lastRow, undo) => {
    expect(slipUndo({ status, lastRow })).toBe(undo)
  })
})

describe('HostSlip money back', () => {
  it('offers „Отмени връщането“ once the Share is 0 and the money went back', () => {
    renderSlip(
      slip({
        status: 'empty',
        totals: { owedCents: 0, paidCents: 0, balanceCents: 0, status: 'paid' },
        paidCents: 550,
        moneyBack: {
          open: [],
          returned: [{ toId: 'bobi', toLabel: 'Боби', cents: 550 }],
          kept: [],
        },
        lastRow: 'refund',
      }),
    )
    expect(
      screen.getByRole('button', { name: 'Отмени връщането' }),
    ).toBeTruthy()
  })

  it('shows „Върнах ги“ and „Задръж ги“ even while a transfer is Sent', () => {
    renderSlip(
      slip({
        status: 'pending',
        pending: {
          requestId: 'r1' as Id<'combinedPaymentRequests'>,
          totalCents: 330,
          payerId: 'bobi',
          payerLabel: 'Боби',
        },
        waitingForMe: [{ onSeatId: 'maria', onSeatLabel: 'Мария', cents: 220 }],
      }),
    )
    expect(
      screen.getByRole('button', { name: /^Върнах 2,20\s€ на Боби$/ }),
    ).toBeTruthy()
    expect(
      screen.getByRole('button', { name: /^Задръж 2,20\s€ от Боби$/ }),
    ).toBeTruthy()
  })

  it('says what was kept and offers to undo it', () => {
    renderSlip(
      slip({
        moneyBack: {
          open: [],
          returned: [],
          kept: [{ toId: 'bobi', toLabel: 'Боби', cents: 120 }],
        },
        lastRow: 'kept',
      }),
    )
    expect(screen.getByTestId('slip-kept').textContent).toMatch(
      /^Боби остави 1,20\s€ у теб\.$/,
    )
    expect(
      screen.getByRole('button', { name: 'Отмени задържането' }),
    ).toBeTruthy()
  })

  it('says what was sent when it paid for others too, on its own line', () => {
    renderSlip(slip({ sentCents: 550 }))
    expect(screen.getByTestId('slip-sent').textContent).toMatch(/5,50/)
    expect(screen.getByText(/^платени 3,30/).textContent).not.toMatch(/5,50/)
  })

  it('shows net paid after a refund, with the refund under it', () => {
    renderSlip(
      slip({
        totals: {
          owedCents: 330,
          paidCents: 330,
          balanceCents: 0,
          status: 'paid',
        },
        paidCents: 1210,
        sentCents: 1210,
        moneyBack: {
          open: [],
          returned: [{ toId: 'bobi', toLabel: 'Боби', cents: 880 }],
          kept: [],
        },
        lastRow: 'refund',
      }),
    )
    expect(screen.getByText(/^платени 3,30/)).toBeTruthy()
    expect(screen.queryByText(/12,10/)).toBeNull()
    expect(screen.getByTestId('slip-returned')).toBeTruthy()
  })

  it('names the sender in the give-back line, not „чака“', () => {
    renderSlip(
      slip({
        waitingForMe: [{ onSeatId: 'maria', onSeatLabel: 'Мария', cents: 330 }],
      }),
    )
    const line = screen.getByTestId('slip-waiting-back').textContent
    expect(line).toMatch(/^Боби .*3,30.* Мария\./)
    expect(line).not.toMatch(/Чака/i)
  })

  it('shows covered money given back on the sender’s Slip, with its undo', () => {
    renderSlip(
      slip({
        settledForMe: [
          {
            onSeatId: 'maria',
            onSeatLabel: 'Мария',
            cents: 330,
            kind: 'refund',
            undoable: true,
          },
          {
            onSeatId: 'vicky',
            onSeatLabel: 'Вики',
            cents: 120,
            kind: 'kept',
            undoable: false,
          },
        ],
      }),
    )
    const lines = screen.getAllByTestId('slip-settled-for-me')
    expect(lines).toHaveLength(2)
    expect(lines[0].textContent).toMatch(/3,30.*Мария/)
    expect(
      screen.getByRole('button', { name: 'Отмени връщането' }),
    ).toBeTruthy()
    expect(
      screen.queryByRole('button', { name: 'Отмени задържането' }),
    ).toBeNull()
  })
})
