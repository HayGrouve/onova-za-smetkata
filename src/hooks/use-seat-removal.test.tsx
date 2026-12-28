// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { useMutation } from 'convex/react'
import { toast } from 'sonner'
import type { ExternalToast } from 'sonner'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import { useSeatRemoval } from './use-seat-removal.ts'

vi.mock('convex/react', () => ({ useMutation: vi.fn() }))
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    loading: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
  }),
}))

const ANI = 'ani' as Id<'participants'>
const remove = vi.fn(() => Promise.resolve({ undoId: 'undo-1' }))
const restore = vi.fn<(args: unknown) => Promise<unknown>>()

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(useMutation).mockImplementation(((ref: never) =>
    getFunctionName(ref) === 'participants:remove'
      ? remove
      : restore) as unknown as typeof useMutation)
})

/** Remove Ани and hand back a tap on „Отмени“. */
async function removeAni() {
  const { result } = renderHook(() => useSeatRemoval())
  await act(() => result.current(ANI, 'Ани'))
  const options = vi.mocked(toast).mock.calls[0]?.[1] as ExternalToast
  const action = options.action as unknown as {
    onClick: (event: { preventDefault: () => void }) => void
  }
  return {
    options,
    tap: () => action.onClick({ preventDefault: vi.fn() }),
  }
}

it('a double tap asks once, and the ticket waits for the answer', async () => {
  let answer = () => {}
  restore.mockReturnValue(new Promise<void>((resolve) => (answer = resolve)))
  const { options, tap } = await removeAni()

  tap()
  tap()
  expect(restore).toHaveBeenCalledExactlyOnceWith({ undoId: 'undo-1' })
  expect(toast.loading).toHaveBeenCalledOnce()
  expect(toast.success).not.toHaveBeenCalled()

  await act(async () => answer())
  expect(toast.success).toHaveBeenCalledWith(
    'Ани е отново на масата.',
    expect.objectContaining({ id: options.id }),
  )
})

it('a refusal says why', async () => {
  restore.mockRejectedValue(
    Object.assign(new Error('x'), { data: 'Междувременно има ново плащане.' }),
  )
  const { tap } = await removeAni()
  await act(async () => tap())
  expect(toast.error).toHaveBeenCalledWith(
    'Междувременно има ново плащане.',
    expect.anything(),
  )
  expect(toast.success).not.toHaveBeenCalled()
})

it('a lost connection keeps the undo at hand, a refusal does not', async () => {
  restore
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockRejectedValueOnce(
      Object.assign(new Error('x'), { data: 'Мина твърде много време.' }),
    )
  const { options, tap } = await removeAni()
  await act(async () => tap())
  const [text, failed] = vi.mocked(toast.error).mock.calls[0]
  expect(text).toBe('Не успяхме да върнем Ани.')
  expect(failed?.id).toBe(options.id)
  const again = failed?.action as unknown as {
    label: string
    onClick: (event: { preventDefault: () => void }) => void
  }
  expect(again.label).toBe('Опитай пак')
  await act(async () => again.onClick({ preventDefault: vi.fn() }))
  expect(restore).toHaveBeenCalledTimes(2)
  const [refusal, refused] = vi.mocked(toast.error).mock.calls[1]
  expect(refusal).toBe('Мина твърде много време.')
  expect(refused?.action).toBeUndefined()
})

it('a removal the server refuses offers no undo', async () => {
  remove.mockRejectedValueOnce(new Error('Отказ'))
  const { result } = renderHook(() => useSeatRemoval())
  await expect(result.current(ANI, 'Ани')).rejects.toThrow('Отказ')
  expect(toast).not.toHaveBeenCalled()
})
