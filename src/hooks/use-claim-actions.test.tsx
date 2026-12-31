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

describe('useClaimActions', () => {
  it('sends concurrent taps in order, flags slow after 1.5s, and clears once settled', async () => {
    const actions = claim()
    act(() => {
      void actions.current.take(['beer'])
      void actions.current.take(['soup'])
    })
    expect(waiting.map((tap) => tap.args)).toEqual([
      expect.objectContaining({ itemIds: ['beer'] }),
      expect.objectContaining({ itemIds: ['soup'] }),
    ])
    act(() => void vi.advanceTimersByTime(1_499))
    expect(actions.current.slow).toBe(false)
    act(() => void vi.advanceTimersByTime(1))
    expect(actions.current.slow).toBe(true)

    await act(async () => {
      waiting.forEach((tap) => tap.ok())
      await Promise.resolve()
    })
    expect(actions.current.slow).toBe(false)
  })

  it('undoes only saved units for single/takeAll once resolved, and releases nothing on server refusal', async () => {
    const beer = { itemId: 'beer', unitIndex: 3 }
    const actions = claim()

    // Single take undone before server answers: waits for the saved unit.
    act(() => {
      const tap = actions.current.take(['beer'])
      void actions.current.undoTake(tap)
    })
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

    // takeAll + undo releases the whole batch in one leaveUnits call.
    const units = [beer, { itemId: 'beer', unitIndex: 4 }]
    act(() => {
      const tap = actions.current.takeAll(['beer'])
      void actions.current.undoTake(tap)
    })
    await act(async () => {
      waiting[2].ok(units)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(waiting[2].call).toBe('assignments:takeFreeUnits')
    expect(waiting[3]).toMatchObject({
      call: 'assignments:leaveUnits',
      args: { units },
    })
    await act(async () => {
      waiting[3].ok(null)
      await vi.advanceTimersByTimeAsync(0)
    })

    // Server refusal toasts why, resolves null, and sends no leaveUnits.
    let saved: SavedTake | undefined
    act(() => {
      saved = actions.current.take(['beer'])
      void actions.current.undoTake(saved)
    })
    await act(async () => {
      waiting[4].refuse(new Error('Няма свободна бройка.'))
      expect(await saved).toBeNull()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(waiting).toHaveLength(5)
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Няма свободна бройка.')
  })
})
