// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useHostRenameToast } from './use-host-rename-toast.ts'

vi.mock('sonner', () => ({ toast: vi.fn() }))

afterEach(() => {
  vi.mocked(toast).mockClear()
})

function renderName(initial: string) {
  return renderHook(({ name }) => useHostRenameToast(name), {
    initialProps: { name: initial },
  })
}

describe('the seat name changing under the phone', () => {
  it('a change the phone did not make is the Host’s: said once', () => {
    const view = renderName('Ивн')
    view.rerender({ name: 'Иван' })
    expect(toast).toHaveBeenCalledWith(
      'Домакинът смени името ти на „Иван“.',
      expect.anything(),
    )
    view.rerender({ name: 'Иван' })
    expect(toast).toHaveBeenCalledTimes(1)
  })

  it('the phone’s own rename says nothing', () => {
    const view = renderName('Ивн')
    view.result.current.saving('Иван')
    view.rerender({ name: 'Иван' })
    view.result.current.settled(true)
    expect(toast).not.toHaveBeenCalled()
  })

  it('a save the server saw as no change still lets the next Host rename through', () => {
    const view = renderName('Иван')
    view.result.current.saving('Иван')
    view.result.current.settled(true)
    view.rerender({ name: 'Иван К.' })
    expect(toast).toHaveBeenCalledWith(
      'Домакинът смени името ти на „Иван К.“.',
      expect.anything(),
    )
  })

  it('a failed save lets the next Host rename through', () => {
    const view = renderName('Ивн')
    view.result.current.saving('Иван')
    view.result.current.settled(false)
    view.rerender({ name: 'Иван' })
    expect(toast).toHaveBeenCalledTimes(1)
  })

  it('the answer may land before the new name does', () => {
    const view = renderName('Ивн')
    view.result.current.saving('Иван')
    view.result.current.settled(true)
    view.rerender({ name: 'Иван' })
    expect(toast).not.toHaveBeenCalled()
    view.rerender({ name: 'Шегаджия' })
    expect(toast).toHaveBeenCalledTimes(1)
  })
})
