// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BILL_NOT_MADE, useStartBill } from './use-start-bill.ts'
import { takePhotosFor } from '#/lib/photo-start.ts'
import type { Id } from '../../convex/_generated/dataModel'

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  navigate: vi.fn(() => Promise.resolve()),
  path: { current: '/' },
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}))
const limits = vi.hoisted((): { current: unknown } => ({ current: undefined }))
vi.mock('convex/react', () => ({
  useMutation: () => mocks.create,
  useQuery: () => limits.current,
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
  useRouter: () => ({
    history: {
      get location() {
        return { pathname: mocks.path.current }
      },
    },
  }),
}))
vi.mock('#/components/subscription/subscription-provider.tsx', () => ({
  useSubscriptionPaywall: () => ({ handleMutationError: () => false }),
}))
vi.mock('sonner', () => ({ toast: mocks.toast }))

const photo = () => ({ kind: 'photos' as const, files: [new File(['x'], 'a')] })

/** A start whose bill is made only when the test says so. */
async function slowly() {
  let answer = (_billId: string) => {}
  mocks.create.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve
    }),
  )
  const hook = renderHook(() => useStartBill())
  let started = Promise.resolve(false)
  await act(async () => {
    started = hook.result.current.start(photo())
    await vi.advanceTimersByTimeAsync(5000)
  })
  return {
    hook,
    /** True once the start opened or left a bill, false when it came to nothing. */
    started: () => started,
    answer: (billId: string) =>
      act(async () => {
        answer(billId)
        await vi.advanceTimersByTimeAsync(0)
      }),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  mocks.path.current = '/'
  limits.current = undefined
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useStartBill', () => {
  it('says it is offline before the camera, and the server’s own reason after it', async () => {
    const { result } = renderHook(() => useStartBill())
    expect(result.current.mayStart('photos')).toBe(true)
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    expect(result.current.mayStart('photos')).toBe(false)
    expect(mocks.toast.error).toHaveBeenCalledWith(
      expect.stringContaining('Няма интернет'),
    )

    for (const [thrown, said] of [
      [
        new ConvexError('Твърде много нови сметки.'),
        'Твърде много нови сметки.',
      ],
      [new Error('[CONVEX M(bills:create)] Server Error'), BILL_NOT_MADE],
    ] as const) {
      mocks.create.mockRejectedValueOnce(thrown)
      await act(() => result.current.start(photo()))
      expect(mocks.toast.error).toHaveBeenLastCalledWith(said)
      expect(result.current.starting).toBe(false)
    }
  })

  it('makes the guided first bill from the day limit’s „Въведи на ръка“ too', async () => {
    limits.current = {
      bill: [],
      scan: [{ quota: null, message: 'Стига за днес.', until: Infinity }],
    }
    const first = vi.fn(() => Promise.resolve('first' as Id<'bills'>))
    const { result } = renderHook(() => useStartBill(first))
    expect(result.current.mayStart('photos')).toBe(false)
    const { action } = mocks.toast.error.mock.calls[0][1]
    await act(async () => action.onClick())
    expect(first).toHaveBeenCalledOnce()
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('says a start takes long, and opens it if the Host waits', async () => {
    const { hook, answer, started } = await slowly()
    expect(hook.result.current.slowStart).toBe('photos')
    await answer('b1')
    expect(await started()).toBe(true)
    expect(mocks.navigate).toHaveBeenCalledTimes(1)
    expect(hook.result.current.starting).toBe(false)
    expect(takePhotosFor('b1')).toHaveLength(1)
  })

  it('opens nothing once the Host gave up on it, and the next start works', async () => {
    const { hook, answer, started } = await slowly()
    act(() => hook.result.current.giveUp())
    expect(hook.result.current.starting).toBe(false)
    await answer('b1')
    // So whoever started it does not act as if a bill opened.
    expect(await started()).toBe(false)
    expect(mocks.navigate).not.toHaveBeenCalled()
    expect(takePhotosFor('b1')).toBeNull()
    mocks.create.mockResolvedValue('b1')
    await act(() => hook.result.current.start(photo()))
    expect(mocks.navigate).toHaveBeenCalledTimes(1)
  })

  it('leaves the Host on the bill they opened meanwhile, with the photo kept for the new one', async () => {
    const { hook, answer } = await slowly()
    mocks.path.current = '/bills/other'
    hook.unmount()
    await answer('b2')
    expect(mocks.navigate).not.toHaveBeenCalled()
    expect(mocks.toast).toHaveBeenCalledWith(
      'Новата сметка е готова. Отвори я, за да влезе снимката.',
      expect.anything(),
    )
    // The same empty bill again for a second start: neither photo is lost.
    mocks.path.current = '/'
    const again = renderHook(() => useStartBill())
    mocks.create.mockResolvedValue('b2')
    await act(() => again.result.current.start(photo()))
    expect(takePhotosFor('b2')).toHaveLength(2)
  })
})
