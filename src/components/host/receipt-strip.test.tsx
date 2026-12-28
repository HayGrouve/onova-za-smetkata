// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReceiptStrip } from './receipt-strip.tsx'
import type { BillReceipt } from '#/hooks/use-receipt-scan.ts'

afterEach(cleanup)

const receipts = [
  { _id: 'r1', url: 'https://img/1', importedAt: 2, receiptTotalCents: 1300 },
  { _id: 'r2', url: 'https://img/2' },
] as unknown as BillReceipt[]

/**
 * `waitingReceiptId` shows „?“; the list names `listedWaiting` (by default
 * the same photo) as waiting, as the server does.
 */
function renderStrip(
  waitingReceiptId: string | null,
  listedWaiting: string | null = waitingReceiptId,
) {
  const handlers = {
    onScan: vi.fn(),
    onReview: vi.fn(),
    onRemove: vi.fn(() => Promise.resolve(false)),
  }
  // The list names the waiting read on its photo, as the server does.
  const listed = receipts.map((r) =>
    r._id === listedWaiting ? { ...r, waitingScanId: 's1' } : r,
  ) as BillReceipt[]
  render(
    <ReceiptStrip
      receipts={listed}
      lines={[]}
      scanningReceiptId={null}
      waitingReceiptId={waitingReceiptId}
      busy={false}
      canAdd
      onTakePhoto={() => undefined}
      onPickFromGallery={() => undefined}
      {...handlers}
    />,
  )
  return handlers
}

describe('ReceiptStrip viewer', () => {
  it('offers the waiting read’s check, not a new read that would drop it', () => {
    const { onReview, onScan } = renderStrip('r2')
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Бележка 2 от 2, прочетена, чака проверка',
      }),
    )
    const viewer = screen.getByRole('dialog')
    expect(viewer.textContent).toContain(
      'Бележка 2 от 2. Прочетена, чака проверка.',
    )
    expect(screen.queryByRole('button', { name: /Прочети/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Провери редовете' }))
    expect(onReview).toHaveBeenCalledTimes(1)
    expect(onScan).not.toHaveBeenCalled()
  })

  it('holds a read of another photo while one waits: check that one first', () => {
    const { onReview, onScan } = renderStrip('r1')
    fireEvent.click(screen.getByRole('button', { name: /^Бележка 2 от 2/ }))
    expect(screen.getByRole('dialog').textContent).toContain(
      'Бележка 2 от 2. Първо провери редовете на бележка 1.',
    )
    expect(screen.queryByRole('button', { name: /Прочети/ })).toBeNull()
    // Taking the photo off still works.
    expect(screen.getByRole('button', { name: 'Махни снимката' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Провери редовете' }))
    expect(onReview).toHaveBeenCalledTimes(1)
    expect(onScan).not.toHaveBeenCalled()
  })

  it('waits to offer the check while this phone’s own read of photo 1 goes in', () => {
    // The list names photo 1's read; no „?“ while it goes in by itself.
    renderStrip(null, 'r1')
    fireEvent.click(screen.getByRole('button', { name: /^Бележка 2 от 2/ }))
    const check = screen.getByRole('button', { name: 'Провери редовете' })
    expect(check).toHaveProperty('disabled', true)
  })

  it('says the same as a waiting read on a photo already read, read again', () => {
    renderStrip('r1')
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Бележка 1 от 2, прочетена, чака проверка',
      }),
    )
    expect(screen.getByRole('dialog').textContent).toContain(
      'Бележка 1 от 2. Прочетена, чака проверка.',
    )
    expect(
      screen.getByRole('button', { name: 'Провери редовете' }),
    ).toBeTruthy()
  })

  it('reads an unread photo with „Прочети бележката“ and takes it off with „Махни снимката“', () => {
    const { onScan, onRemove } = renderStrip(null)
    fireEvent.click(screen.getByRole('button', { name: 'Бележка 2 от 2' }))
    expect(screen.getByRole('dialog').textContent).toContain(
      'Бележка 2 от 2. Още не е прочетена.',
    )
    expect(
      screen.queryByRole('button', { name: 'Провери редовете' }),
    ).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Махни снимката' }))
    expect(onRemove).toHaveBeenCalledWith('r2', expect.any(Function))
    fireEvent.click(screen.getByRole('button', { name: 'Прочети бележката' }))
    expect(onScan).toHaveBeenCalledWith('r2')
  })

  it('reads an imported photo again with „Прочети отново“', () => {
    renderStrip(null)
    fireEvent.click(screen.getByRole('button', { name: /^Бележка 1 от 2, / }))
    expect(screen.getByRole('button', { name: 'Прочети отново' })).toBeTruthy()
  })

  it('has a quiet way to say an imported receipt is not in euro', () => {
    const { onScan } = renderStrip(null)
    const quiet = () => screen.queryByRole('button', { name: /^Не е в евро/ })
    fireEvent.click(screen.getByRole('button', { name: /^Бележка 1 от 2, / }))
    fireEvent.click(quiet()!)
    expect(onScan).toHaveBeenCalledWith('r1', { notInEuro: true })
    // Nothing read yet: nothing to say of its currency.
    fireEvent.click(screen.getByRole('button', { name: 'Бележка 2 от 2' }))
    expect(quiet()).toBeNull()
  })
})
