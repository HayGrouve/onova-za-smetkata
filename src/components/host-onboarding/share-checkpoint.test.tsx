// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  HostOnboardingProvider,
  useHostOnboarding,
} from './host-onboarding-provider.tsx'
import { HOST_ONBOARDING_PAYMENT_CHECKPOINT as C } from '../../../shared/host-onboarding-messages.ts'
import type { Id } from '../../../convex/_generated/dataModel'

const world = vi.hoisted(() => ({
  status: 'unconfigured',
  dismissed: false,
  share: vi.fn(() => Promise.resolve('shared')),
  mutate: vi.fn(() => Promise.resolve(null)),
}))

vi.mock('convex/react', () => ({
  useMutation: () => world.mutate,
  useQuery: () => ({
    // „Не сега“ was tapped long ago: no Напътствия on this bill.
    lifecycle: 'skipped',
    billCount: 1,
    paymentCheckpointDismissed: world.dismissed,
  }),
}))
vi.mock('#/hooks/use-host-auth.ts', () => ({
  useHostAuth: () => ({ isSignedIn: true }),
}))
vi.mock('#/components/bills/payment-settings-provider.tsx', () => ({
  usePaymentSettings: () => ({ settings: null, status: world.status }),
}))
vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm: vi.fn() }),
}))
vi.mock('#/lib/share-link.ts', () => ({ shareLink: world.share }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
}))

function Share() {
  const { shareJoinLink } = useHostOnboarding()
  return (
    <button
      onClick={() => void shareJoinLink('b1' as Id<'bills'>, 'https://x/join')}
    >
      share
    </button>
  )
}

// Awaited: the sheet's code is loaded inside the tap.
const tapShare = () =>
  act(async () => {
    fireEvent.click(screen.getByText('share'))
    await Promise.resolve()
  })
const renderShare = () =>
  render(
    <HostOnboardingProvider>
      <Share />
    </HostOnboardingProvider>,
  )

// The sheet's code loads on first use; load it before the clock runs.
beforeAll(() => import('./payment-checkpoint-sheet.tsx'), 30_000)
beforeEach(() => {
  world.status = 'unconfigured'
  world.dismissed = false
  world.share.mockClear()
  world.mutate.mockClear()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

// The provider wraps every page, Guest pages too: with cookies blocked,
// reading either storage throws, and the join page must still open.
it('renders the page when the browser blocks storage', () => {
  for (const storage of ['localStorage', 'sessionStorage'] as const) {
    vi.spyOn(window, storage, 'get').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError')
    })
  }
  expect(() => window.sessionStorage).toThrow()
  renderShare()
  expect(screen.getByText('share')).toBeTruthy()
})

describe('sharing with no payment details', () => {
  it('asks once, also with Напътствия off, and „Сподели без“ still shares', async () => {
    renderShare()
    await tapShare()
    fireEvent.click(await screen.findByText(C.shareWithoutPayment))
    expect(world.share).toHaveBeenCalledTimes(1)
    expect(world.mutate).toHaveBeenCalledTimes(1)
  })

  it('takes closing it for an answer: the next tap shares', async () => {
    renderShare()
    await tapShare()
    await screen.findByText(C.title)
    expect(world.share).not.toHaveBeenCalled()
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Escape',
    })
    await waitFor(() => expect(world.mutate).toHaveBeenCalledTimes(1))
    await tapShare()
    expect(world.share).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['asked before', () => (world.dismissed = true)],
    ['details are set', () => (world.status = 'configured')],
    ['still loading', () => (world.status = 'loading')],
  ])('shares at once: %s', async (_, arrange) => {
    arrange()
    renderShare()
    await tapShare()
    expect(world.share).toHaveBeenCalledTimes(1)
  })
})
