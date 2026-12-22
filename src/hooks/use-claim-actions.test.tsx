// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useMutation } from 'convex/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import { useClaimActions } from './use-claim-actions.ts'

vi.mock('convex/react', () => ({ useMutation: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

/** Every tap the server has not answered yet, oldest first. */
let waiting: Array<{ ok: () => void; refuse: (why: Error) => void }> = []

beforeEach(() => {
  waiting = []
  vi.useFakeTimers()
  const send = () =>
    new Promise((resolve, reject) => {
      waiting.push({ ok: () => resolve(null), refuse: reject })
    })
  vi.mocked(useMutation).mockReturnValue(
    Object.assign(send, {
      withOptimisticUpdate: () => send,
    }) as unknown as ReturnType<typeof useMutation>,
  )
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

const claim = () =>
  renderHook(() =>
    useClaimActions({ seatId: 'ani' as Id<'participants'>, sessionToken: 't' }),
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
    let saved: Promise<boolean> | undefined
    act(() => {
      saved = actions.current.take(['beer'])
    })
    await act(async () => {
      waiting[0].refuse(new Error('Няма свободна бройка.'))
      expect(await saved).toBe(false)
    })
    expect(toast.error).toHaveBeenCalledWith('Няма свободна бройка.')
  })
})
