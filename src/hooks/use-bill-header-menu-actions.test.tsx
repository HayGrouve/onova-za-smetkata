// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { CLOSE_BLOCKED_COPY } from '#/lib/destructive-action-copy.ts'
import type { ConfirmOptions } from '#/lib/destructive-action-copy.ts'
import { formatEur } from '#/lib/format-currency.ts'
import type { Id } from '../../convex/_generated/dataModel'
import { useBillHeaderMenuActions } from './use-bill-header-menu-actions.tsx'
import type { BillData } from './use-bill-header-menu-actions.tsx'

const { confirm, choose, navigate, flashSplitRest, sent } = vi.hoisted(() => ({
  confirm: vi.fn<(options: ConfirmOptions) => Promise<boolean>>(),
  choose: vi.fn(),
  navigate: vi.fn(() => Promise.resolve()),
  flashSplitRest: vi.fn(),
  sent: { requests: [] as unknown[] },
}))

vi.mock('convex/react', () => ({
  useMutation: () => vi.fn(),
  useQuery: () => sent.requests,
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))
vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm, choose }),
}))
vi.mock('#/components/host-onboarding/host-onboarding-provider.tsx', () => ({
  useHostOnboarding: () => ({ shareJoinLink: vi.fn() }),
}))
vi.mock('#/lib/scroll-to-give-back.ts', () => ({
  flashSplitRest,
  scrollToFirstGiveBack: vi.fn(),
}))

beforeEach(() => {
  vi.clearAllMocks()
  confirm.mockResolvedValue(true)
  sent.requests = []
})

const billId = 'bill' as Id<'bills'>

/** Three beers at 3 €; `takers` hold them one each, the rest are free. */
function billWith(takers: string[], paid: string[] = []) {
  return {
    bill: {
      _id: billId,
      status: 'draft',
      restaurantName: 'Механа',
      date: 0,
      hostParticipantId: 'host',
    },
    participants: ['host', 'Ани', 'Боби'].map((id, sortOrder) => ({
      _id: id,
      name: id === 'host' ? 'Цвети' : id,
      sortOrder,
    })),
    items: [{ _id: 'beer', name: 'Бира', unitPriceCents: 300, quantity: 3 }],
    assignments: takers.map((participantId, unitIndex) => ({
      itemId: 'beer',
      participantId,
      unitIndex,
    })),
    payments: paid.map((participantId) => ({
      participantId,
      amountCents: 300,
    })),
  } as unknown as BillData
}

async function tapFinalize(billData: BillData) {
  const { result } = renderHook(() =>
    useBillHeaderMenuActions({ billId, billData, unpaidCount: 0 }),
  )
  await act(async () => result.current.handleBillAction('finalizeBill'))
  return result.current
}

const reasons = () => confirm.mock.calls[0][0].reasons

it('says who owes, and the button only closes the dialog', async () => {
  const { closeBlocked } = await tapFinalize(
    billWith(['host', 'Ани', 'Боби'], ['Ани']),
  )
  expect(closeBlocked).toBe(true)
  expect(reasons()).toEqual([CLOSE_BLOCKED_COPY.owes('Боби', formatEur(300))])
  expect(navigate).not.toHaveBeenCalled()
})

it('names free Units first and leads to На масата', async () => {
  await tapFinalize(billWith(['Ани']))
  expect(reasons()).toEqual([
    CLOSE_BLOCKED_COPY.freeUnits(2),
    CLOSE_BLOCKED_COPY.owes('Ани', formatEur(300)),
  ])
  expect(navigate).toHaveBeenCalledWith(
    expect.objectContaining({ to: '/bills/$billId', search: { step: 3 } }),
  )
  expect(flashSplitRest).toHaveBeenCalledOnce()
})

it('stays on the page when the dialog is dismissed', async () => {
  confirm.mockResolvedValue(false)
  await tapFinalize(billWith(['Ани']))
  expect(navigate).not.toHaveBeenCalled()
})

it('names a waiting transfer once, also when it covers two seats', async () => {
  sent.requests = [
    {
      _id: 'request',
      totalCents: 600,
      payerParticipantId: 'Ани',
      coveredParticipantIds: ['Боби'],
    },
  ]
  await tapFinalize(billWith(['host', 'Ани', 'Боби']))
  expect(reasons()).toEqual([
    CLOSE_BLOCKED_COPY.waits('Ани'),
    CLOSE_BLOCKED_COPY.waits('Боби'),
    CLOSE_BLOCKED_COPY.confirmBelow(1),
  ])
})

it('goes on to closing once nothing blocks it', async () => {
  const { closeBlocked } = await tapFinalize(
    billWith(['host', 'Ани', 'Боби'], ['Ани', 'Боби']),
  )
  expect(closeBlocked).toBe(false)
  expect(confirm).not.toHaveBeenCalled()
})
