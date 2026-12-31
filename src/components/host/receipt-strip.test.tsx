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

function renderStrip(
  waitingReceiptId: string | null,
  listedWaiting: string | null = waitingReceiptId,
) {
  const handlers = {
    onScan: vi.fn(),
    onReview: vi.fn(),
    onRemove: vi.fn(() => Promise.resolve(false)),
  }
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
  it('routes waiting scans to review (blocking new scans on any photo) and disables review while auto-importing', () => {
    // Waiting scan on photo 2: offers review, not a new scan.
    const { onReview, onScan } = renderStrip('r2')
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Бележка 2 от 2, прочетена, чака проверка',
      }),
    )
    expect(screen.getByRole('dialog').textContent).toContain(
      'Бележка 2 от 2. Прочетена, чака проверка.',
    )
    expect(screen.queryByRole('button', { name: /Прочети/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Провери редовете' }))
    expect(onReview).toHaveBeenCalledTimes(1)
    expect(onScan).not.toHaveBeenCalled()

    // Waiting scan on photo 1 holds photo 2's scan while still allowing photo removal.
    cleanup()
    const held = renderStrip('r1')
    fireEvent.click(screen.getByRole('button', { name: /^Бележка 2 от 2/ }))
    expect(screen.getByRole('dialog').textContent).toContain(
      'Бележка 2 от 2. Първо провери редовете на бележка 1.',
    )
    expect(screen.queryByRole('button', { name: /Прочети/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Махни снимката' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Провери редовете' }))
    expect(held.onReview).toHaveBeenCalledTimes(1)
    expect(held.onScan).not.toHaveBeenCalled()

    // Re-scanned imported photo 1 shows the same waiting review prompt.
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Бележка 1 от 2, прочетена, чака проверка',
      }),
    )
    expect(screen.getByRole('dialog').textContent).toContain(
      'Бележка 1 от 2. Прочетена, чака проверка.',
    )

    // While photo 1's own read is auto-importing (waitingReceiptId=null, listedWaiting='r1'), review is disabled.
    cleanup()
    renderStrip(null, 'r1')
    fireEvent.click(screen.getByRole('button', { name: /^Бележка 2 от 2/ }))
    expect(
      screen.getByRole('button', { name: 'Провери редовете' }),
    ).toHaveProperty('disabled', true)
  })

  it('scans or removes unread photos, offers rescan & „Не е в евро“ only on imported photos', () => {
    const { onScan, onRemove } = renderStrip(null)
    const quiet = () => screen.queryByRole('button', { name: /^Не е в евро/ })

    // Unread photo: scan & remove available, no review and no „Не е в евро“.
    fireEvent.click(screen.getByRole('button', { name: 'Бележка 2 от 2' }))
    expect(screen.getByRole('dialog').textContent).toContain(
      'Бележка 2 от 2. Още не е прочетена.',
    )
    expect(
      screen.queryByRole('button', { name: 'Провери редовете' }),
    ).toBeNull()
    expect(quiet()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Махни снимката' }))
    expect(onRemove).toHaveBeenCalledWith('r2', expect.any(Function))
    fireEvent.click(screen.getByRole('button', { name: 'Прочети бележката' }))
    expect(onScan).toHaveBeenCalledWith('r2')

    // Imported photo: offers „Прочети отново“ and „Не е в евро“.
    fireEvent.click(screen.getByRole('button', { name: /^Бележка 1 от 2, / }))
    expect(screen.getByRole('button', { name: 'Прочети отново' })).toBeTruthy()
    fireEvent.click(quiet()!)
    expect(onScan).toHaveBeenCalledWith('r1', { notInEuro: true })
  })
})
