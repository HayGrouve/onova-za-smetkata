// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import type { FunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuotaPaywallSheet } from './quota-paywall-sheet.tsx'

const NEXT_MONTH = Date.UTC(2027, 1, 1)
const limit = (quota: 'QUOTA_BILLS' | 'QUOTA_OCR') => ({
  quota,
  message: 'x',
  until: NEXT_MONTH,
})

const mocks = vi.hoisted(() => {
  const held: { limits?: unknown } = {}
  return {
    held,
    create: vi.fn(),
    navigate: vi.fn(() => Promise.resolve()),
  }
})
vi.mock('convex/react', () => ({
  useQuery: (fn: FunctionReference<'query'>) =>
    getFunctionName(fn) === 'startLimits:get' ? mocks.held.limits : undefined,
  useMutation: () => mocks.create,
}))
vi.mock('#/hooks/use-host-pro.ts', () => ({
  useHostProStatus: () => ({ enabled: false }),
}))
vi.mock('#/components/quick-bill/quick-camera-button.tsx', () => ({
  QuickCameraButton: ({ children }: { children: React.ReactNode }) => (
    <button type="button">{children}</button>
  ),
}))
vi.mock('#/components/subscription/subscription-provider.tsx', () => ({
  useSubscriptionPaywall: () => ({ handleMutationError: () => false }),
}))
vi.mock('@tanstack/react-router', () => ({
  useLocation: () => true,
  useNavigate: () => mocks.navigate,
  useRouter: () => ({ history: { location: { pathname: '/' } } }),
}))

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2027, 0, 5) })
  vi.clearAllMocks()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('QuotaPaywallSheet with nothing on sale', () => {
  const sheet = (code: 'QUOTA_BILLS' | 'QUOTA_OCR') => {
    const onOpenChange = vi.fn()
    render(
      <QuotaPaywallSheet
        open
        onOpenChange={onOpenChange}
        code={code}
        message="Надгради до Pro"
      />,
    )
    return onOpenChange
  }

  it('says what ran out and until when', () => {
    const noLink = () => screen.queryByText('Без линк, подаваме си телефона')
    for (const [code, scan, said] of [
      ['QUOTA_BILLS', [], 'Новите сметки за месеца свършиха.'],
      [
        'QUOTA_BILLS',
        [limit('QUOTA_OCR')],
        'За месеца свършиха и новите сметки, и четенето на бележки.',
      ],
    ] as const) {
      mocks.held.limits = { bill: [limit('QUOTA_BILLS')], scan }
      sheet(code)
      expect(screen.getByText(`${said} Пак можеш от 1 февруари.`)).toBeTruthy()
      expect(Boolean(noLink())).toBe(scan.length === 0)
      cleanup()
    }
    mocks.held.limits = { bill: [], scan: [limit('QUOTA_OCR')] }
    sheet('QUOTA_OCR')
    expect(
      screen.getByText(
        'Четенето на бележки за месеца свърши. Пак можеш от 1 февруари.',
      ),
    ).toBeTruthy()
  })

  it('stays open when a start the Host gave up on answers after the next one', async () => {
    mocks.held.limits = { bill: [], scan: [limit('QUOTA_OCR')] }
    const answers: Array<(billId: string) => void> = []
    mocks.create.mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    )
    const onOpenChange = sheet('QUOTA_OCR')
    const tap = (name: string) =>
      act(async () => {
        fireEvent.click(screen.getByRole('button', { name }))
        await vi.advanceTimersByTimeAsync(5000)
      })
    const answer = (n: number) =>
      act(async () => {
        answers[n](`b${n}`)
        await vi.advanceTimersByTimeAsync(0)
      })
    await tap('Въведи на ръка')
    await tap('Откажи')
    await tap('Въведи на ръка')
    await answer(0)
    expect(onOpenChange).not.toHaveBeenCalled()
    await answer(1)
    expect(mocks.navigate).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
