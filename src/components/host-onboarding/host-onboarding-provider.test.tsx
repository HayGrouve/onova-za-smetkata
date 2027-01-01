// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { afterEach, expect, it, vi } from 'vitest'
import {
  HostOnboardingProvider,
  useHostOnboarding,
} from './host-onboarding-provider.tsx'
import { NoWayToPay } from '#/components/host/table-qr.tsx'
import { writeQuickBill } from '#/lib/quick-bill-storage.ts'
import { createQuickBill } from '../../../shared/quick-bill.ts'
import type { Id } from '../../../convex/_generated/dataModel'

const shareLink = vi.hoisted(() => vi.fn(() => Promise.resolve('shared')))
const called = vi.hoisted(() => [] as string[])
const viewer = vi.hoisted(() => ({
  billCount: 1,
  lifecycle: 'active',
  guidedBillId: 'bill',
  paymentCheckpointDismissed: false,
}))
vi.mock('#/lib/share-link.ts', () => ({ shareLink }))
vi.mock('#/hooks/use-host-auth.ts', () => ({
  useHostAuth: () => ({ isSignedIn: true }),
}))
vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm: vi.fn() }),
}))
vi.mock('#/components/bills/payment-settings-provider.tsx', () => ({
  usePaymentSettings: () => ({
    settings: null,
    status: 'unconfigured',
    openPaymentSettings: vi.fn(),
  }),
}))
vi.mock('#/components/host-onboarding/payment-checkpoint-sheet.tsx', () => ({
  PaymentCheckpointSheet: ({ open }: { open: boolean }) =>
    open ? <p>Как да ти платят?</p> : null,
}))
vi.mock('#/components/host-onboarding/welcome-sheet.tsx', () => ({
  WelcomeSheet: ({ open }: { open: boolean }) =>
    open ? <p>Здравей!</p> : null,
}))
vi.mock('convex/react', () => ({
  useQuery: () => viewer,
  useMutation: (mutation: Parameters<typeof getFunctionName>[0]) => () => {
    called.push(getFunctionName(mutation))
    return Promise.resolve()
  },
}))

afterEach(cleanup)

function Share() {
  const { shareJoinLink } = useHostOnboarding()
  return (
    <button
      type="button"
      onClick={() => void shareJoinLink('bill' as Id<'bills'>, 'url', 'текст')}
    >
      Сподели линка
    </button>
  )
}

it('sharing asks how to be paid once, but never beside the line that already says it', async () => {
  const page = (lineOnScreen: boolean) => (
    <HostOnboardingProvider>
      {lineOnScreen ? <NoWayToPay /> : null}
      <Share />
    </HostOnboardingProvider>
  )
  const { rerender } = render(page(true))
  fireEvent.click(screen.getByText('Сподели линка'))
  await vi.waitFor(() =>
    expect(called).toEqual(['hostOnboarding:recordShared']),
  )
  expect(shareLink).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('Как да ти платят?')).toBeNull()

  // Not answered yet: from „Бележка“, without the line, it is still asked.
  rerender(page(false))
  await act(async () => fireEvent.click(screen.getByText('Сподели линка')))
  expect(await screen.findByText('Как да ти платят?')).toBeTruthy()
  expect(shareLink).toHaveBeenCalledTimes(1)
})

it('a first bill that went on as a Бърза сметка is not covered by the welcome', async () => {
  Object.assign(viewer, { billCount: 0, lifecycle: 'notStarted' })
  const now = Date.now()
  writeQuickBill({ bill: createQuickBill({ now }), scan: { phase: 'read' } })
  // Awaited: the sheet loads on its first use.
  const settle = (change: () => void) => act(async () => change())
  await settle(() =>
    render(<HostOnboardingProvider>Сметки</HostOnboardingProvider>),
  )
  expect(screen.queryByText('Здравей!')).toBeNull()

  await settle(() => writeQuickBill(null))
  expect(screen.queryByText('Здравей!')).not.toBeNull()
})
