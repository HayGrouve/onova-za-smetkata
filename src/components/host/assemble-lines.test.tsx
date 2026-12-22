// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReceiptReadStatus } from './assemble-lines.tsx'
import type { useReceiptScan } from '#/hooks/use-receipt-scan.ts'
import type { GuidanceFocusHandle } from '#/lib/guidance-focus/use-guidance-focus.ts'
import { readStatus } from '../../../shared/receipt-scan-status.ts'
import type { ReadStatusInput } from '../../../shared/receipt-scan-status.ts'

vi.mock('convex/react', () => ({
  useQuery: () => undefined,
  useMutation: () => vi.fn(),
}))

const guidanceFocus: GuidanceFocusHandle = {
  registerTarget: () => undefined,
  poppingStepId: null,
  reducedHighlightStepId: null,
  activeStepId: undefined,
  onPopAnimationEnd: () => undefined,
  queueStepFocus: () => undefined,
  nextButtonPopToken: 0,
  onNextButtonPopEnd: () => undefined,
}

const SETTLED: ReadStatusInput = {
  receipts: [],
  lines: [],
  extras: {},
  uploading: false,
  reading: false,
  readingReceiptId: null,
  unreviewedReceiptId: null,
  queuedReads: 0,
  failedRead: null,
  undoNote: null,
  importNote: null,
  canUndo: false,
  undoing: false,
  lostRetake: false,
}

function renderStatus(
  input: Partial<ReadStatusInput>,
  extra: Partial<ReturnType<typeof useReceiptScan>> = {},
) {
  const onAddLine = vi.fn()
  const receiptScan = {
    status: readStatus({ ...SETTLED, ...input }),
    undoLastImport: null,
    ...extra,
  } as unknown as ReturnType<typeof useReceiptScan>
  render(
    <ReceiptReadStatus
      receiptScan={receiptScan}
      hasItems
      guidanceFocus={guidanceFocus}
      onAddLine={onAddLine}
    />,
  )
  return { onAddLine }
}

afterEach(cleanup)

describe('ReceiptReadStatus', () => {
  it('keeps focus on the status after „Махни редовете“ takes its button away', () => {
    const undo = vi.fn()
    renderStatus(
      {
        receipts: [
          { _id: 'r1', importedAt: 1 },
          { _id: 'r2', importedAt: 2 },
        ],
        lines: [{ receiptId: 'r2', unitPriceCents: 500, quantity: 1 }],
        importNote: { receiptIds: ['r2'], count: 1, mode: 'add' },
        canUndo: true,
      },
      { undoLastImport: undo },
    )
    expect(screen.getByRole('status').textContent).toBe(
      '1 ред от бележка 2 добавен.',
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'Махни редовете на бележка 2' }),
    )
    expect(undo).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(screen.getByRole('status'))
  })

  it('offers one add-missing button per short receipt, on that receipt', () => {
    const { onAddLine } = renderStatus({
      receipts: [
        { _id: 'r1', importedAt: 1, receiptTotalCents: 1500 },
        { _id: 'r2', importedAt: 2, receiptTotalCents: 900 },
        { _id: 'r3', importedAt: 3, receiptTotalCents: 100 },
      ],
      lines: [
        { receiptId: 'r1', unitPriceCents: 750, quantity: 1 },
        { receiptId: 'r2', unitPriceCents: 210, quantity: 1 },
        { receiptId: 'r3', unitPriceCents: 100, quantity: 1 },
      ],
    })
    const buttons = screen.getAllByRole('button', { name: /^Добави ред за/ })
    expect(buttons.map((b) => b.textContent.replace(/\s/g, ' '))).toEqual([
      'Добави ред за 7,50 € в бележка 1',
      'Добави ред за 6,90 € в бележка 2',
    ])
    fireEvent.click(buttons[1])
    expect(onAddLine).toHaveBeenCalledWith({
      priceCents: 690,
      receiptId: 'r2',
      receiptLine: true,
    })
  })

  it('puts „Махни редовете“ right under the lines it takes back, before the missing sums', () => {
    renderStatus(
      {
        receipts: [
          { _id: 'r1', importedAt: 1, receiptTotalCents: 1500 },
          { _id: 'r2', importedAt: 2, receiptTotalCents: 900 },
        ],
        lines: [
          { receiptId: 'r1', unitPriceCents: 750, quantity: 1 },
          { receiptId: 'r2', unitPriceCents: 210, quantity: 1 },
        ],
        importNote: { receiptIds: ['r2'], count: 1, mode: 'add' },
        canUndo: true,
      },
      { undoLastImport: vi.fn() },
    )
    const names = screen
      .getAllByRole('button')
      .map((b) => b.textContent.replace(/\s/g, ' '))
    expect(names).toEqual([
      'Махни редовете на бележка 2',
      'Добави ред за 7,50 € в бележка 1',
      'Добави ред за 6,90 € в бележка 2',
    ])
  })

  it('offers „Снимай пак“ when a retake lost the old photo', () => {
    const openCamera = vi.fn()
    renderStatus({ lostRetake: true }, { openCamera })
    fireEvent.click(screen.getByRole('button', { name: 'Снимай пак' }))
    expect(openCamera).toHaveBeenCalledTimes(1)
  })
})
