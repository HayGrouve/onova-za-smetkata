// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { afterEach, expect, it, vi } from 'vitest'
import {
  HostOnboardingProvider,
  useHostOnboarding,
} from './host-onboarding-provider.tsx'
import { NoWayToPay } from '#/components/host/table-qr.tsx'
import type { Id } from '../../../convex/_generated/dataModel'

const shareLink = vi.hoisted(() => vi.fn(() => Promise.resolve('shared')))
const called = vi.hoisted(() => [] as string[])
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
vi.mock('convex/react', () => ({
  useQuery: () => ({
    billCount: 1,
    lifecycle: 'active',
    guidedBillId: 'bill',
    paymentCheckpointDismissed: false,
  }),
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
