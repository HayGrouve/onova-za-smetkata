// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HostOnboardingProvider,
  useHostOnboarding,
} from './host-onboarding-provider.tsx'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'

const world = vi.hoisted(() => ({
  mutate: vi.fn<() => Promise<null>>(),
}))

vi.mock('convex/react', () => ({
  useMutation: () => world.mutate,
  useQuery: () => ({
    lifecycle: 'active',
    billCount: 1,
    paymentCheckpointDismissed: true,
  }),
}))
vi.mock('#/hooks/use-host-auth.ts', () => ({
  useHostAuth: () => ({ isSignedIn: true }),
}))
vi.mock('#/components/bills/payment-settings-provider.tsx', () => ({
  usePaymentSettings: () => ({ settings: null, status: 'configured' }),
}))
vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm: () => Promise.resolve(true) }),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
}))

const settled = vi.fn()

function Stop() {
  const { stopGuidance, guidanceOn } = useHostOnboarding()
  return (
    <button
      onClick={() =>
        void stopGuidance().then(
          () => settled('ok'),
          () => settled('rejected'),
        )
      }
    >
      {guidanceOn ? 'on' : 'off'}
    </button>
  )
}

const tapStop = () =>
  act(async () => {
    fireEvent.click(screen.getByRole('button'))
    await Promise.resolve()
  })

afterEach(cleanup)

describe('stopping the Напътствия', () => {
  it('says why it failed and leaves them on', async () => {
    const error = new Error('offline')
    world.mutate.mockRejectedValue(error)
    render(
      <HostOnboardingProvider>
        <Stop />
      </HostOnboardingProvider>,
    )
    await tapStop()
    expect(settled).toHaveBeenCalledExactlyOnceWith('ok')
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      getConvexErrorMessage(error),
    )
    expect(screen.getByRole('button').textContent).toBe('on')
  })
})
