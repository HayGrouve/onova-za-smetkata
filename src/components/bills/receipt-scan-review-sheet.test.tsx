// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ReceiptScanReviewSheet } from './receipt-scan-review-sheet.tsx'
import type { Id } from '../../../convex/_generated/dataModel'

const scanId = 'scan1' as Id<'receiptScans'>
const billId = 'bill1' as Id<'bills'>
let scan: Record<string, unknown>

vi.mock('convex/react', () => ({
  useQuery: () => scan,
  useMutation: () => vi.fn().mockResolvedValue({ itemIds: [] }),
}))

vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm: vi.fn().mockResolvedValue(true) }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

function line(name: string, cents: number, confidence: 'high' | 'low') {
  return { name, unitPriceCents: cents, quantity: 1, confidence }
}

function renderSheet() {
  return render(
    <ReceiptScanReviewSheet
      open
      onOpenChange={() => {}}
      billId={billId}
      importMode="add"
      scanId={scanId}
    />,
  )
}

beforeEach(() => {
  scan = {
    _id: scanId,
    billId,
    status: 'done',
    receiptTotalCents: 1500,
    extractedItems: [
      line('Шопска', 700, 'high'),
      line('Бира', 300, 'low'),
      line('Хляб', 200, 'high'),
    ],
  }
})

describe('the scan review', () => {
  it('names the problems at the top: totals that miss and uncertain lines', () => {
    renderSheet()
    expect(
      screen.getByText(
        'Редовете дават 12,00 €, а на бележката пише 15,00 €. Провери дали липсва ред.',
        { exact: false },
      ),
    ).toBeTruthy()
    expect(screen.getByText(/1 ред е разчетен несигурно/)).toBeTruthy()
  })

  it('shows each line as one control, with no checkboxes and no restaurant field', () => {
    renderSheet()
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(screen.queryByText('Обнови името на ресторанта')).toBeNull()
    expect(screen.getByRole('button', { name: 'Промени Шопска' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Добави 3 реда' })).toBeTruthy()
  })

  it('takes a line out and puts it back', () => {
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Промени Хляб' }))
    fireEvent.click(screen.getByRole('button', { name: 'Махни реда' }))
    expect(screen.getByRole('button', { name: 'Добави 2 реда' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Върни Хляб' }))
    expect(screen.getByRole('button', { name: 'Добави 3 реда' })).toBeTruthy()
  })

  it('says so when nothing was read, and offers no import', () => {
    scan = { ...scan, extractedItems: [] }
    renderSheet()
    expect(screen.getByText(/Не намерихме редове на снимката/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Добави/ })).toBeNull()
  })
})
