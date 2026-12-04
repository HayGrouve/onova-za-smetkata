// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ReceiptScanReviewSheet,
  scanProblemLines,
} from './receipt-scan-review-sheet.tsx'
import type { Id } from '../../../convex/_generated/dataModel'
import { toast } from 'sonner'

const scanId = 'scan1' as Id<'receiptScans'>
const billId = 'bill1' as Id<'bills'>
let scan: Record<string, unknown> | null

vi.mock('convex/react', () => ({
  useQuery: () => scan,
  useMutation: () => vi.fn().mockResolvedValue({ lines: [] }),
}))

vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm: vi.fn().mockResolvedValue(true) }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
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
    duplicateOfNumber: null,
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
      'Сравни „Пиле на скара“ със снимката.',
    ])
    expect(texts({ ...base, lowNames: ['А', 'Б', 'В'] })).toEqual([
      'Сравни 3 реда (?) със снимката.',
    ])
  })

  it('puts a receipt already on the bill first, by its number', () => {
    expect(texts({ ...base, duplicateOfNumber: 1, linesCents: 1000 })[0]).toBe(
      'Прилича на бележка 1.',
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
    expect(plain(box.textContent)).toContain('Сравни „Бира“ със снимката.')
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

  it('leads with taking the photo off when it looks like a receipt already in', () => {
    const onRemovePhoto = vi.fn()
    renderSheet({ duplicateOfNumber: 1, onRemovePhoto })
    expect(screen.getByText('Прилича на бележка 1.')).toBeTruthy()
    const remove = screen.getByRole('button', { name: 'Махни снимката' })
    expect(remove.getAttribute('data-variant')).toBe('default')
    const again = screen.getByRole('button', { name: 'Добави ги пак' })
    expect(again.getAttribute('data-variant')).toBe('outline')
    fireEvent.click(remove)
    expect(onRemovePhoto).toHaveBeenCalled()
  })

  it('adds the missing sum as a whole line that counts at once, with no error yet', () => {
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: /^Добави ред за 3,00/ }))
    const name = screen.getByLabelText('Наименование, ред 4')
    expect(name).toHaveProperty('value', 'Пропуснат ред')
    expect(document.activeElement).toBe(name)
    expect(name).toHaveProperty('selectionStart', 0)
    expect(name).toHaveProperty('selectionEnd', 'Пропуснат ред'.length)
    expect(screen.getByLabelText('Цена (€), ред 4')).toHaveProperty(
      'value',
      '3,00',
    )
    expect(
      screen.queryByRole('list', { name: 'За проверка' })?.textContent ?? '',
    ).not.toContain('Липсват')
    expect(
      screen.getByRole('button', { name: 'Добави 4 реда' }),
    ).toHaveProperty('disabled', false)
    expect(screen.queryByText(/Въведи|Името/)).toBeNull()
  })

  it("shows a new line's name error only once the field is left", () => {
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Добави ред' }))
    const name = screen.getByLabelText('Наименование, ред 4')
    expect(document.activeElement).toBe(name)
    expect(name.getAttribute('aria-invalid')).toBe('false')
    fireEvent.blur(name)
    expect(name.getAttribute('aria-invalid')).toBe('true')
  })

  it('closes with a short note when its read goes away while open', () => {
    const onOpenChange = vi.fn()
    const view = renderSheet({ onOpenChange })
    scan = null
    view.rerender(
      <ReceiptScanReviewSheet
        open
        onOpenChange={onOpenChange}
        importMode="add"
        scanId={scanId}
      />,
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(toast.info).toHaveBeenCalledWith(
      'Тази бележка вече не чака проверка.',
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
