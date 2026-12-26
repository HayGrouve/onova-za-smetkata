// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReceiptLoading } from './receipt-states.tsx'

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const reloadButton = () => screen.queryByRole('button')

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('ReceiptLoading', () => {
  it('offers a reload only once loading has taken 8 seconds', () => {
    render(<ReceiptLoading />)
    const status = screen.getByRole('status')
    const loadingText = status.textContent
    wait(7_999)
    expect(reloadButton()).toBeNull()
    expect(status.textContent).toBe(loadingText)

    wait(1)
    expect(reloadButton()).not.toBeNull()
    // Said by the live region that was there all along, without the button.
    expect(screen.getByRole('status')).toBe(status)
    expect(status.textContent).not.toBe(loadingText)
    expect(status.contains(reloadButton())).toBe(false)
  })

  it('reloads the page from the button', () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    render(<ReceiptLoading />)
    wait(8_000)
    fireEvent.click(screen.getByRole('button'))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('keeps the skeleton as it was when the note appears', () => {
    const { container } = render(<ReceiptLoading lines={3} />)
    const bars = () => [...container.querySelectorAll('.skeleton-print')]
    const before = bars()
    wait(8_000)
    expect(bars()).toEqual(before)
    const last = before[before.length - 1]
    expect(
      last.compareDocumentPosition(screen.getByRole('button')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('leaves no timer behind when the content arrives', () => {
    const { unmount } = render(<ReceiptLoading />)
    expect(vi.getTimerCount()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('renders on the server without the note', () => {
    expect(renderToString(<ReceiptLoading />)).not.toContain('<button')
  })
})
