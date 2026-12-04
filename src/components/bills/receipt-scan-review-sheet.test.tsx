// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ReceiptScanReviewSheet,
  scanProblemLines,
} from './receipt-scan-review-sheet.tsx'
import type { Id } from '../../../convex/_generated/dataModel'

const scanId = 'scan1' as Id<'receiptScans'>
const billId = 'bill1' as Id<'bills'>
let scan: Record<string, unknown>

vi.mock('convex/react', () => ({
  useQuery: () => scan,
  useMutation: () => vi.fn().mockResolvedValue({ lines: [] }),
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

function renderSheet(
  props: Partial<Parameters<typeof ReceiptScanReviewSheet>[0]> = {},
) {
  return render(
    <ReceiptScanReviewSheet
      open
      onOpenChange={() => {}}
      importMode="add"
      scanId={scanId}
      {...props}
    />,
  )
}

afterEach(cleanup)

/** Money is set with a no-break space. */
const plain = (text: string | null | undefined) =>
  (text ?? '').replace(/\s/g, ' ')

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

describe('scanProblemLines', () => {
  const base = {
    duplicate: false,
    nothingRead: false,
    linesCents: 1500,
    receiptTotalCents: 1500,
    lowNames: [],
  }
  const texts = (input: Parameters<typeof scanProblemLines>[0]) =>
    scanProblemLines(input).map((problem) => plain(problem.text))

  it('says nothing when the read adds up and every line is sure', () => {
    expect(scanProblemLines(base)).toEqual([])
  })

  it('names the missing sum, not the two totals, and offers a line for it', () => {
    expect(scanProblemLines({ ...base, linesCents: 1000 })).toEqual([
      expect.objectContaining({ addCents: 500 }),
    ])
    expect(texts({ ...base, linesCents: 1000 })).toEqual([
      'Липсват 5,00 €: има ли пропуснат ред?',
    ])
    expect(scanProblemLines({ ...base, linesCents: 1800 })[0].addCents).toBe(
      undefined,
    )
    expect(texts({ ...base, linesCents: 1800 })).toEqual([
      '3,00 € в повече: има ли излишен ред?',
    ])
  })

  it('names up to two uncertain lines, then counts them', () => {
    expect(texts({ ...base, lowNames: ['Пиле на скара'] })).toEqual([
      '„Пиле на скара“ е под въпрос.',
    ])
    expect(texts({ ...base, lowNames: ['А', 'Б', 'В'] })).toEqual([
      '3 реда са под въпрос (?).',
    ])
  })

  it('puts a receipt already on the bill first', () => {
    expect(texts({ ...base, duplicate: true, linesCents: 1000 })[0]).toBe(
      'Тази бележка вече е добавена.',
    )
  })

  it('asks for a check when there is no printed total', () => {
    expect(texts({ ...base, receiptTotalCents: undefined })).toEqual([
      'Няма обща сума на снимката. Сравни редовете с бележката.',
    ])
  })
})

describe('the scan review', () => {
  it('names each problem in one line at the top', () => {
    renderSheet()
    const box = screen.getByRole('list', { name: 'За проверка' })
    expect(plain(box.textContent)).toContain(
      'Липсват 3,00 €: има ли пропуснат ред?',
    )
    expect(plain(box.textContent)).toContain('„Бира“ е под въпрос.')
  })

  it('opens the first uncertain line ready to fix', () => {
    renderSheet()
    expect(screen.getByLabelText('Наименование, ред 2')).toHaveProperty(
      'value',
      'Бира',
    )
    expect(screen.getByRole('button', { name: 'Промени Шопска' })).toBeTruthy()
  })

  it('shows each line as one control, with no checkboxes and no restaurant field', () => {
    renderSheet()
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(screen.queryByText('Обнови името на ресторанта')).toBeNull()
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

  it('adds a missing line under the last one', () => {
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Добави ред' }))
    fireEvent.change(screen.getByLabelText('Наименование, ред 4'), {
      target: { value: 'Вода' },
    })
    fireEvent.change(screen.getByLabelText('Цена (€), ред 4'), {
      target: { value: '3' },
    })
    expect(screen.getByRole('button', { name: 'Добави 4 реда' })).toBeTruthy()
    expect(
      screen.queryByRole('list', { name: 'За проверка' })?.textContent,
    ).not.toContain('Липсват')
  })

  it('says when the receipt is already on the bill, and offers to take the photo off', () => {
    const onRemovePhoto = vi.fn()
    renderSheet({ duplicate: true, onRemovePhoto })
    expect(screen.getByText('Тази бележка вече е добавена.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Махни снимката' }))
    expect(onRemovePhoto).toHaveBeenCalled()
  })

  it('adds the missing sum as a new line from the problem', () => {
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: /^Добави ред за 3,00/ }))
    expect(screen.getByLabelText('Цена (€), ред 4')).toHaveProperty(
      'value',
      '3,00',
    )
  })

  it('shows the unit price with the euro formatter', () => {
    renderSheet()
    expect(
      plain(screen.getByRole('button', { name: 'Промени Шопска' }).textContent),
    ).toContain('1 × 7,00 €')
  })

  it('makes the photo easy to find', () => {
    renderSheet({ receiptUrl: 'https://img/1' })
    expect(screen.getByRole('button', { name: 'Виж снимката' })).toBeTruthy()
  })
})
