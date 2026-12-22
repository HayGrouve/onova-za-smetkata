// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useMutation } from 'convex/react'
import { getFunctionName } from 'convex/server'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import { useClaimActions } from './use-claim-actions.ts'
import type { SavedTake } from './use-claim-actions.ts'

vi.mock('convex/react', () => ({ useMutation: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

/** Every tap the server has not answered yet, oldest first. */
let waiting: Array<{
  call: string
  args: unknown
  ok: (answer?: unknown) => void
  refuse: (why: Error) => void
}> = []

beforeEach(() => {
  waiting = []
  vi.useFakeTimers()
  vi.mocked(useMutation).mockImplementation((mutation) => {
    const send = (args: unknown) =>
      new Promise((resolve, reject) => {
        waiting.push({
          call: getFunctionName(mutation),
          args,
          ok: resolve,
          refuse: reject,
        })
      })
    return Object.assign(send, {
      withOptimisticUpdate: () => send,
    }) as unknown as ReturnType<typeof useMutation>
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

const claim = () =>
  renderHook(() =>
    useClaimActions({
      billId: 'bill' as Id<'bills'>,
      seatId: 'ani' as Id<'participants'>,
      sessionToken: 't',
    }),
  ).result

describe('taps on a slow connection', () => {
  it('are all sent, and the Slip says they are still on their way', async () => {
    const actions = claim()
    act(() => {
      void actions.current.take(['beer'])
      void actions.current.take(['beer'])
    })
    expect(waiting).toHaveLength(2)
    expect(actions.current.slow).toBe(false)
    act(() => void vi.advanceTimersByTime(2_000))
    expect(actions.current.slow).toBe(true)
    await act(async () => {
      waiting.forEach((tap) => tap.ok())
      await Promise.resolve()
    })
    expect(actions.current.slow).toBe(false)
  })

  it('a refused one says why', async () => {
    const actions = claim()
    let saved: SavedTake | undefined
    act(() => {
      saved = actions.current.take(['beer'])
    })
    await act(async () => {
      waiting[0].refuse(new Error('Няма свободна бройка.'))
      expect(await saved).toBeNull()
    })
    expect(toast.error).toHaveBeenCalledWith('Няма свободна бройка.')
  })
})

describe('„Отмени“', () => {
  const beer = { itemId: 'beer', unitIndex: 3 }

  it('before the server answered gives back only what that tap saves', async () => {
    const actions = claim()
    act(() => {
      const tap = actions.current.take(['beer'])
      void actions.current.undoTake(tap)
    })
    // Nothing goes out while nobody knows which Unit the tap got.
    expect(waiting.map((tap) => tap.call)).toEqual(['assignments:takeUnit'])
    await act(async () => {
      waiting[0].ok(beer)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(waiting[1]).toMatchObject({
      call: 'assignments:leaveUnits',
      args: { units: [beer], participantId: 'ani' },
    })
    await act(async () => {
      waiting[1].ok(null)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(waiting).toHaveLength(2)
  })

  it('of a refused tap releases nothing', async () => {
    const actions = claim()
    act(() => {
      const tap = actions.current.take(['beer'])
      void actions.current.undoTake(tap)
    })
    await act(async () => {
      waiting[0].refuse(new Error('Няма свободна бройка.'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(waiting).toHaveLength(1)
    expect(toast.error).toHaveBeenCalledTimes(1)
  })

  it('„Вземи всички“ is one call, and its undo another', async () => {
    const actions = claim()
    const units = [beer, { itemId: 'beer', unitIndex: 4 }]
    act(() => {
      const tap = actions.current.takeAll(['beer'])
      void actions.current.undoTake(tap)
    })
    await act(async () => {
      waiting[0].ok(units)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(waiting.map((tap) => tap.call)).toEqual([
      'assignments:takeFreeUnits',
      'assignments:leaveUnits',
    ])
    expect(waiting[1].args).toMatchObject({ units })
  })
})
