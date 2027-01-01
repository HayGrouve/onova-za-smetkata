// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { HostBillView } from './host-bill-view.tsx'
import { setTableQrChoice } from '#/lib/table-qr.ts'
import { COMBINED_PAYMENT_MESSAGES } from '../../../shared/combined-payment-messages.ts'
import type { Id } from '../../../convex/_generated/dataModel'

/** What `combinedPayments.listPendingForBill` answers. */
let waiting: unknown[] | undefined = []
let paymentDetails: 'loading' | 'configured' | 'unconfigured' = 'configured'
const mutate = vi.hoisted(() =>
  vi.fn((_name: string, _args: unknown): Promise<unknown> =>
    Promise.resolve(null),
  ),
)
vi.mock('convex/react', () => ({
  useMutation:
    (ref: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
      mutate(getFunctionName(ref), args),
  useQuery: (query: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(query) === 'bills:get' ? data : waiting,
}))
const confirm = vi.hoisted(() => vi.fn())
const shareOrCopyText = vi.hoisted(() => vi.fn())
vi.mock('#/lib/bill-share.ts', () => ({ shareOrCopyText }))
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
  }),
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
let active: Array<{ participantId: string }> = []
vi.mock('#/hooks/use-active-seats.ts', () => ({ useActiveSeats: () => active }))
vi.mock('#/components/bills/payment-settings-provider.tsx', () => ({
  usePaymentSettings: () => ({ settings: null, status: paymentDetails }),
  usePaymentSettingsSheet: () => ({ openPaymentSettings: vi.fn() }),
}))
vi.mock('#/components/host-onboarding/host-onboarding-provider.tsx', () => ({
  useHostOnboarding: () => ({
    shareJoinLink: vi.fn(),
    noteNoWayToPayShown: () => () => {},
  }),
}))
vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm, choose: vi.fn() }),
}))

beforeEach(() => {
  // A phone that once folded the dock keeps the key; folding is gone.
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (key === 'onova-dock-collapsed' ? '1' : null),
    setItem() {},
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('scrollTo', () => {})
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }))
})
afterEach(() => {
  cleanup()
  waiting = []
  active = []
  vi.clearAllMocks()
  paymentDetails = 'configured'
  setTableQrChoice('bill', null)
  vi.unstubAllGlobals()
})

type Props = ComponentProps<typeof HostBillView>

const data = {
  bill: {
    _id: 'bill',
    status: 'draft',
    date: Date.UTC(2026, 11, 4),
    restaurantName: 'Механа',
    hostParticipantId: 'host',
    shareToken: 'link',
  },
  participants: ['host', 'Ани', 'Боби'].map((id, sortOrder) => ({
    _id: id,
    name: id === 'host' ? 'Цвети' : id,
    sortOrder,
  })),
  items: [
    {
      _id: 'beer',
      name: 'Бира',
      quantity: 3,
      sortOrder: 0,
      unitPriceCents: 300,
    },
  ],
  assignments: ['Ани', 'Ани', 'Боби'].map((participantId, unitIndex) => ({
    _id: `a${unitIndex}`,
    itemId: 'beer',
    participantId,
    unitIndex,
  })),
  payments: [],
} as unknown as Props['data']

const view = (phase: Props['phase']) => (
  <HostBillView billId={'bill' as Id<'bills'>} data={data} phase={phase} />
)
const lineName = () =>
  // By label: a role query names every button on the page, slowly.
  screen
    .getByLabelText(/^Бира, /)
    .getAttribute('aria-label')
    ?.replace(/^.*свободни/, 'свободни')

it('the seat picked on „Маса“ is one of the holders on „Плащане“, never „твои“', () => {
  const page = render(view('table'))
  fireEvent.click(screen.getByText('Виж редовете'))
  fireEvent.click(screen.getAllByLabelText(/^Избери Ани/)[0])
  expect(lineName()).toBe('свободни 0 от 3, за Ани 2, взето и от Боби')

  page.rerender(view('settle'))
  fireEvent.click(screen.getByText('Редове и суми'))
  expect(lineName()).toBe('свободни 0 от 3, взето от Ани, Боби')
})

const assemble: Props['assemble'] = {
  title: 'Механа',
  body: 'редове',
  primary: { label: 'Покажи QR кода', onClick: vi.fn(), ready: true },
  blockers: [],
}
const aniPays = {
  _id: 'request-Ани',
  payerParticipantId: 'Ани',
  coveredParticipantIds: [],
  totalCents: 600,
  transferInitiatedAt: 1,
}

/** Hidden on a phone, by itself or by what it sits in. */
const hiddenOnPhone = (element: HTMLElement) =>
  element.closest('[class~="max-md:hidden"], [class~="hidden"]') !== null

it('a waiting payment shows in every phase, even on a phone that once folded the dock, and on „Маса“ and „Плащане“ it is the only step', () => {
  waiting = [aniPays]
  const confirmIt = COMBINED_PAYMENT_MESSAGES.confirm
  for (const phase of ['assemble', 'table', 'settle'] as const) {
    cleanup()
    render(
      <HostBillView
        billId={'bill' as Id<'bills'>}
        data={data}
        phase={phase}
        assemble={assemble}
      />,
    )
    // One „Потвърди“ per transfer.
    for (const name of [confirmIt, 'Не виждам превода']) {
      const buttons = screen.getAllByRole('button', { name })
      expect(buttons).toHaveLength(1)
      expect(hiddenOnPhone(buttons[0])).toBe(false)
    }
    for (const name of ['Напомни в чата', 'Приключи', 'Те са мои']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
  }
})

it('„Маса“ goes on loading until it is known whether a payment waits, so the QR never gives way to the lines', () => {
  waiting = undefined
  const page = render(view('table'))
  const qr = () => screen.queryByRole('region', { name: 'QR код' })
  expect(screen.getByText('Зареждане.')).toBeTruthy()
  expect(qr()).toBeNull()

  waiting = [aniPays]
  page.rerender(view('table'))
  expect(qr()).toBeNull()
  expect(lineName()).toContain('Ани')
})

it('„Покажи QR кода“, „Виж редовете“ and „QR“ each take the keyboard to what they open', () => {
  const page = (phase: Props['phase']) => (
    <HostBillView
      billId={'bill' as Id<'bills'>}
      data={data}
      phase={phase}
      assemble={assemble}
    />
  )
  const { rerender } = render(page('assemble'))
  const tap = (name: string) =>
    fireEvent.click(screen.getAllByRole('button', { name })[0])
  const focused = () => document.activeElement?.getAttribute('aria-label')
  tap('Покажи QR кода')
  rerender(page('table'))
  expect(focused()).toBe('QR код')
  tap('Виж редовете')
  expect(focused()).toBe('Бележка')
  tap('Покажи QR кода')
  expect(focused()).toBe('QR код')
})

it('with adding off and nobody on the bill the next step is adding people, not the link', () => {
  const onAddPeople = vi.fn()
  render(
    <HostBillView
      billId={'bill' as Id<'bills'>}
      data={{
        ...data,
        bill: { ...data.bill, guestsMayAdd: false },
        participants: data.participants.slice(0, 1),
        assignments: [],
      }}
      phase="table"
      onAddPeople={onAddPeople}
    />,
  )
  expect(screen.queryByText(/избери име/)).toBeNull()
  const variant = (name: string) =>
    screen.getByRole('button', { name }).getAttribute('data-variant')
  expect(variant('Сподели линка')).toBe('outline')
  expect(variant('Добави хората')).toBe('default')
  fireEvent.click(screen.getByRole('button', { name: 'Добави хората' }))
  expect(onAddPeople).toHaveBeenCalledTimes(1)
})

it('says Guests cannot transfer money only once it is known that there is neither Revolut nor IBAN', () => {
  const warning = () => screen.queryByText('Няма как да ти преведат')
  for (const [status, shown] of [
    ['loading', false],
    ['configured', false],
    ['unconfigured', true],
  ] as const) {
    cleanup()
    paymentDetails = status
    render(view('table'))
    expect(warning() !== null).toBe(shown)
  }
})

/** Ани has one beer of three and paid for it; `extra` changes the bill. */
const aniPaid = (extra: Partial<Props['data']> = {}) =>
  ({
    ...data,
    assignments: data.assignments.slice(0, 1),
    payments: [
      { _id: 'p1', participantId: 'Ани', amountCents: 300, paidAt: 1 },
    ],
    ...extra,
  }) as Props['data']

const viewOf = (bill: Props['data'], phase: Props['phase'] = 'table') => (
  <HostBillView
    billId={'bill' as Id<'bills'>}
    data={bill}
    phase={phase}
    onPhase={vi.fn()}
  />
)
const show = (...args: Parameters<typeof viewOf>) => render(viewOf(...args))
/** Past the moment a button that just came up waits. */
const settle = () => act(() => vi.advanceTimersByTime(800))
const tap = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
    await Promise.resolve()
  })
}
const dockText = () =>
  screen.getByTestId('dock-text').textContent.replaceAll('\u00a0', ' ')

it('once everybody who took something paid, „Те са мои“ takes exactly the Units on screen and can be undone', async () => {
  vi.useFakeTimers()
  try {
    show(aniPaid())
    const button = () => screen.getByRole('button', { name: 'Те са мои' })
    expect(dockText()).toBe(
      'Ани плати. Боби още нищо не взе. Остават 2 бройки за 6,00 €: 2 × Бира',
    )
    // It may stand where „Потвърди“ just was: not tappable at once.
    expect(button()).toHaveProperty('disabled', true)
    settle()
    expect(button().getAttribute('data-variant')).toBe('outline')

    await tap('Те са мои')
    const units = [
      { itemId: 'beer', unitIndex: 1 },
      { itemId: 'beer', unitIndex: 2 },
    ]
    expect(mutate).toHaveBeenLastCalledWith('assignments:takeLeftovers', {
      billId: 'bill',
      units,
    })
    mutate.mockResolvedValueOnce({ kept: 0 })
    await tap('Отмени: 2 бройки са твои')
    expect(mutate).toHaveBeenLastCalledWith('assignments:undoLeftovers', {
      billId: 'bill',
      units,
    })
  } finally {
    vi.useRealTimers()
  }
})

it('keeps saying who owes while „Отмени“ is up', async () => {
  vi.useFakeTimers()
  try {
    const page = show(aniPaid())
    settle()
    await tap('Те са мои')
    // Боби sits down meanwhile and takes a beer of his own.
    const later = aniPaid({
      items: [{ ...data.items[0], quantity: 4 }],
      assignments: [
        ...data.assignments,
        { ...data.assignments[2], unitIndex: 3 },
      ].map((row, index) => ({
        ...row,
        participantId: ['Ани', 'host', 'host', 'Боби'][index],
      })) as Props['data']['assignments'],
    })
    page.rerender(viewOf(later))
    expect(screen.getByLabelText('Отмени: 2 бройки са твои')).toBeTruthy()
    expect(dockText()).toBe('Чакаме Боби, 3,00 €')
    // The sum is at the end: nothing may cut the text there.
    const dock = screen.getByTestId('dock-text')
    expect(dock.querySelector('[class*="line-clamp"], .truncate')).toBeNull()
    expect(dock.closest('[class*="line-clamp"], .truncate')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it('„Те са мои“ is the red button only when everybody took something', () => {
  const variant = () =>
    screen
      .getByRole('button', { name: 'Те са мои' })
      .getAttribute('data-variant')
  // Боби has nothing, and no phone of his is there.
  const page = show(aniPaid())
  expect(variant()).toBe('outline')
  page.rerender(
    viewOf(aniPaid({ participants: data.participants.slice(0, 2) })),
  )
  expect(variant()).toBe('default')
  expect(dockText()).toMatch(/^Ани плати. Остават/)
})

it('closes from „Маса“ once nothing is free and nobody owes, after saying who paid what', async () => {
  vi.useFakeTimers()
  try {
    confirm.mockResolvedValueOnce(true)
    show(
      aniPaid({
        assignments: data.assignments.map((row, index) => ({
          ...row,
          participantId: index === 0 ? 'Ани' : 'host',
        })) as Props['data']['assignments'],
      }),
    )
    settle()
    await tap('Приключи')
    const [question] = confirm.mock.calls[0] as [
      { rows: Array<{ label: string; value: string }> },
    ]
    expect(
      question.rows.map(({ label, value }) =>
        `${label}: ${value}`.replaceAll('\u00a0', ' '),
      ),
    ).toEqual(['Ани: платени 3,00 €', 'Боби: нищо не взе', 'Ти: 6,00 €'])
    expect(mutate).toHaveBeenCalledWith('bills:finalize', { billId: 'bill' })
  } finally {
    vi.useRealTimers()
  }
})

it('sends one reminder naming everybody who owes; a closed share sheet is no error', async () => {
  vi.useFakeTimers()
  try {
    for (const phase of ['table', 'settle'] as const) {
      cleanup()
      vi.clearAllMocks()
      setTableQrChoice('bill', 'folded')
      show(data, phase)
      settle()
      shareOrCopyText.mockRejectedValueOnce(
        Object.assign(new Error('closed'), { name: 'AbortError' }),
      )
      await tap('Напомни в чата')
      const [text] = shareOrCopyText.mock.calls[0] as [string]
      expect(text.replaceAll('\u00a0', ' ')).toContain(
        'Ани 6,00 €, Боби 3,00 €',
      )
      expect(toast.error).not.toHaveBeenCalled()
      shareOrCopyText.mockRejectedValueOnce(new Error('denied'))
      await tap('Напомни в чата')
      expect(toast.error).toHaveBeenCalledTimes(1)
    }
  } finally {
    vi.useRealTimers()
  }
})
