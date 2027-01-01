// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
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
let mutate: (args?: unknown) => Promise<unknown>
/** What the server answers when asked for the ECB's list. */
const rates = vi.hoisted(() => vi.fn<() => Promise<unknown>>())

vi.mock('convex/react', () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useQuery: () => scan,
  useAction: () => rates,
  useMutation: () => (args: unknown) => mutate(args),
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
      allowsImport={() => Promise.resolve(true)}
      onImportSuccess={() => {}}
      {...props}
    />,
  )
}

afterEach(cleanup)

/** Money is set with a no-break space. */
const plain = (text: string | null | undefined) =>
  (text ?? '').replace(/\s/g, ' ')

beforeEach(() => {
  vi.mocked(toast.info).mockClear()
  rates.mockReset().mockResolvedValue({
    date: '2026-12-28',
    rates: { GBP: 0.8, USD: 1.25 },
  })
  mutate = () => Promise.resolve({ lines: [] })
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

describe('ReceiptScanReviewSheet', () => {
  it('computes scanProblemLines for totals, extras, doubtful items, unnamed lines, and missing total', () => {
    const base = {
      nothingRead: false,
      linesCents: 1500,
      receiptTotalCents: 1500,
      doubtful: [],
    }
    const chicken = {
      index: 4,
      name: 'Пиле на скара',
      unitPriceCents: 1290,
      quantity: 1,
    }
    const texts = (input: Parameters<typeof scanProblemLines>[0]) =>
      scanProblemLines(input).map((problem) => plain(problem.text))

    expect(scanProblemLines(base)).toEqual([])
    expect(texts({ ...base, besideOwnLines: true })).toEqual([
      'Вече има редове на сметката. Виж да не са същите.',
    ])

    const missing = scanProblemLines({ ...base, linesCents: 1000 })
    expect(missing).toEqual([
      expect.objectContaining({
        addCents: 500,
        extra: { kind: 'service', cents: 500 },
      }),
    ])
    expect(texts({ ...base, linesCents: 1000 })).toEqual([
      'Липсват 5,00 €: има ли пропуснат ред или такса?',
    ])

    const excess = scanProblemLines({ ...base, linesCents: 1800 })
    expect(excess[0].extra).toEqual({ kind: 'discount', cents: 300 })
    expect(excess[0].addCents).toBeUndefined()
    expect(texts({ ...base, linesCents: 1800 })).toEqual([
      '3,00 € в повече: има ли отстъпка или излишен ред?',
    ])
    expect(
      scanProblemLines({
        ...base,
        linesCents: 1800,
        extras: { discountCents: 300 },
      }),
    ).toEqual([])

    const [oneDoubtful] = scanProblemLines({
      ...base,
      doubtful: [{ ...chicken, quantity: 2 }],
    })
    expect(plain(oneDoubtful.text)).toBe(
      'Сравни „Пиле на скара“ (25,80 €) със снимката.',
    )
    expect(oneDoubtful.confirmIndexes).toEqual([4])
    expect(plain(oneDoubtful.photoCaption)).toBe(
      'Прочетохме: Пиле на скара: 2 × 12,90 € = 25,80 €',
    )

    const many = [0, 1, 2].map((index) => ({ ...chicken, index }))
    expect(texts({ ...base, doubtful: many })).toEqual([
      'Сравни 3 реда (?) със снимката.',
    ])
    expect(
      scanProblemLines({ ...base, doubtful: many })[0].confirmIndexes,
    ).toEqual([0, 1, 2])

    const [reminder] = scanProblemLines({ ...base, unnamedCents: [750] })
    expect(plain(reminder.text)).toBe('Как се казва редът за 7,50 €?')
    expect(reminder.quiet).toBe(true)
    expect(reminder).not.toHaveProperty('addCents')

    expect(texts({ ...base, receiptTotalCents: undefined })).toEqual([
      'Няма обща сума на снимката. Сравни редовете с бележката.',
    ])
  })

  it('shows low-confidence warnings, opens photo viewer & scrolls to line, confirms „Вярно е“, and auto-opens invalid lines', async () => {
    const offsetTop = vi
      .spyOn(HTMLElement.prototype, 'offsetTop', 'get')
      .mockImplementation(function (this: HTMLElement) {
        const rows = this.parentElement?.children
        return rows ? Array.from(rows).indexOf(this) * 60 : 0
      })
    const frame = () =>
      act(
        () => new Promise<void>((done) => requestAnimationFrame(() => done())),
      )

    try {
      renderSheet({ receiptUrl: 'https://img/1' })
      expect(screen.getByRole('button', { name: 'Виж снимката' })).toBeTruthy()
      const box = screen.getByRole('list', { name: 'За проверка' })
      expect(plain(box.textContent)).toContain(
        'Липсват 3,00 €: има ли пропуснат ред или такса?',
      )
      expect(plain(box.textContent)).toContain(
        'Сравни „Бира“ (3,00 €) със снимката.',
      )
      // Doubtful line starts closed.
      expect(screen.queryByLabelText('Име, ред 2')).toBeNull()

      const scroller = screen.getByRole('list', {
        name: 'Прочетени редове',
      }).parentElement as HTMLElement
      await frame()
      expect(scroller.scrollTop).toBe(0)

      // Compare opens full-size photo with caption and scrolls to line 2.
      fireEvent.click(
        screen.getByRole('button', { name: /^Сравни „Бира“ \(3,00/ }),
      )
      await frame()
      expect(scroller.scrollTop).toBe(60)
      const viewer = screen.getByRole('dialog', { name: /снимка/i })
      expect(plain(viewer.textContent)).toContain(
        'Прочетохме: Бира: 1 × 3,00 € = 3,00 €',
      )
      fireEvent.keyDown(viewer, { key: 'Escape' })

      // Opening the doubtful line keeps its ? and shows unit price label.
      fireEvent.click(screen.getByRole('button', { name: 'Промени Бира' }))
      expect(
        screen.getByLabelText('Име, ред 2').parentElement?.textContent,
      ).toContain('?')
      expect(screen.getByText('Цена за бройка (€)')).toBeTruthy()

      // Confirming clears the warning and ? without editing.
      fireEvent.click(screen.getByRole('button', { name: 'Вярно е, ред 2' }))
      expect(
        screen.queryByRole('list', { name: 'За проверка' })?.textContent ?? '',
      ).not.toContain('Бира')
      expect(
        screen.getByLabelText('Име, ред 2').parentElement?.textContent,
      ).not.toContain('?')

      // Invalid line (empty name) opens automatically, ready to fix.
      cleanup()
      scan = {
        ...scan,
        extractedItems: [
          line('Шопска', 700, 'high'),
          { name: '', unitPriceCents: 300, quantity: 1, confidence: 'high' },
        ],
      }
      renderSheet()
      expect(screen.getByLabelText('Име, ред 2')).toBeTruthy()
    } finally {
      offsetTop.mockRestore()
    }
  })

  it('edits, removes/restores, adds missing-sum or manual lines, validates on blur, and completes import even if scan disappears mid-flight', async () => {
    let finish: ((value: { lines: string[] }) => void) | undefined
    mutate = () =>
      new Promise((resolve) => {
        finish = resolve
      })
    const onOpenChange = vi.fn()
    const onImportSuccess = vi.fn()
    const view = renderSheet({ onOpenChange, onImportSuccess })

    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(screen.queryByText('Обнови името на ресторанта')).toBeNull()
    expect(
      plain(screen.getByRole('button', { name: 'Промени Шопска' }).textContent),
    ).toContain('1 × 7,00 €')

    // Remove and restore an extracted line.
    fireEvent.click(screen.getByRole('button', { name: 'Промени Хляб' }))
    fireEvent.click(screen.getByRole('button', { name: 'Махни реда' }))
    expect(screen.getByRole('button', { name: 'Добави 2 реда' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Върни Хляб' }))
    expect(screen.getByRole('button', { name: 'Добави 3 реда' })).toBeTruthy()

    // Missing-sum shortcut adds a preselected stand-in line; removing it drops it completely.
    fireEvent.click(screen.getByRole('button', { name: /^Добави ред за 3,00/ }))
    const standIn = screen.getByLabelText('Име, ред 4')
    expect(standIn).toHaveProperty('value', 'Пропуснат ред')
    expect(document.activeElement).toBe(standIn)
    expect(standIn).toHaveProperty('selectionEnd', 'Пропуснат ред'.length)
    expect(screen.getByLabelText('Цена за бройка (€), ред 4')).toHaveProperty(
      'value',
      '3,00',
    )
    expect(
      plain(screen.queryByRole('list', { name: 'За проверка' })?.textContent),
    ).toContain('Как се казва редът за 3,00 €?')
    expect(
      screen.getByRole('button', { name: 'Добави 4 реда' }),
    ).toHaveProperty('disabled', false)

    fireEvent.click(screen.getByRole('button', { name: 'Махни реда' }))
    expect(screen.queryByRole('button', { name: /^Върни/ })).toBeNull()
    expect(
      screen.getByRole('list', { name: 'Прочетени редове' }).children,
    ).toHaveLength(3)

    // Manual add validates name only on blur, then fixes the missing sum.
    fireEvent.click(screen.getByRole('button', { name: 'Добави ред' }))
    const manualName = screen.getByLabelText('Име, ред 4')
    expect(document.activeElement).toBe(manualName)
    expect(manualName.getAttribute('aria-invalid')).toBe('false')
    fireEvent.blur(manualName)
    expect(manualName.getAttribute('aria-invalid')).toBe('true')
    fireEvent.change(manualName, { target: { value: 'Вода' } })
    fireEvent.change(screen.getByLabelText('Цена за бройка (€), ред 4'), {
      target: { value: '3' },
    })
    expect(
      screen.queryByRole('list', { name: 'За проверка' })?.textContent ?? '',
    ).not.toContain('Липсват')

    // Import consumes scan before mutation resolves; sheet still hands off success cleanly.
    fireEvent.click(screen.getByRole('button', { name: 'Добави 4 реда' }))
    await vi.waitFor(() => expect(finish).toBeDefined())
    scan = null
    view.rerender(
      <ReceiptScanReviewSheet
        open
        onOpenChange={onOpenChange}
        importMode="add"
        scanId={scanId}
        allowsImport={() => Promise.resolve(true)}
        onImportSuccess={onImportSuccess}
      />,
    )
    await act(async () => {
      finish?.({ lines: ['a', 'b', 'c', 'd'] })
      await Promise.resolve()
    })
    expect(toast.info).not.toHaveBeenCalled()
    expect(onImportSuccess).toHaveBeenCalledWith(['a', 'b', 'c', 'd'])
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('closes silently when scan disappears and leads with photo removal on duplicate warning', () => {
    const onOpenChange = vi.fn()
    const view = renderSheet({ onOpenChange })
    scan = null
    view.rerender(
      <ReceiptScanReviewSheet
        open
        onOpenChange={onOpenChange}
        importMode="add"
        scanId={scanId}
        allowsImport={() => Promise.resolve(true)}
        onImportSuccess={() => {}}
      />,
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(toast.info).not.toHaveBeenCalled()

    cleanup()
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
    const onRemovePhoto = vi.fn()
    renderSheet({ duplicateOfNumber: 1, onRemovePhoto })
    expect(
      screen.getByText('Същата сума и редове като бележка 1.', {
        exact: false,
      }),
    ).toBeTruthy()
    expect(screen.queryByRole('list', { name: 'За проверка' })).toBeNull()
    expect(screen.queryByRole('list', { name: 'Прочетени редове' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Покажи редовете (3)' }))
    expect(screen.getByRole('list', { name: 'Прочетени редове' })).toBeTruthy()

    const remove = screen.getByRole('button', { name: 'Махни снимката' })
    const again = screen.getByRole('button', { name: 'Добави ги пак' })
    expect(remove.getAttribute('data-variant')).toBe('default')
    expect(again.getAttribute('data-variant')).toBe('outline')
    fireEvent.click(remove)
    expect(onRemovePhoto).toHaveBeenCalled()
  })

  describe('foreign currency & euro override', () => {
    const items = [line('Fish', 800, 'high'), line('Beer', 400, 'high')]
    const foreign = { currency: 'GBP', items, receiptTotal: 1200, discount: 0 }
    const priceOf = (name: string) =>
      plain(screen.getByRole('button', { name: `Промени ${name}` }).textContent)
    const box = () =>
      plain(screen.getByRole('region', { name: /^Валута/ }).textContent)
    const settle = () => act(() => Promise.resolve())
    const currencyField = () =>
      screen.getByLabelText<HTMLSelectElement>('Валута')
    const rateField = () => screen.getByLabelText<HTMLInputElement>(/^1 € в/)
    const pick = (currency: string) =>
      fireEvent.change(currencyField(), { target: { value: currency } })
    const recount = () =>
      fireEvent.click(screen.getByRole('button', { name: 'Сметни наново' }))
    async function setRate(perEur: string, currency?: string) {
      fireEvent.click(screen.getByRole('button', { name: /курс$/ }))
      await settle()
      if (currency) pick(currency)
      fireEvent.change(rateField(), { target: { value: perEur } })
      recount()
    }

    beforeEach(() => {
      scan = {
        _id: scanId,
        billId,
        status: 'done',
        receiptTotalCents: 1500,
        extractedItems: [line('Fish', 1000, 'high'), line('Beer', 500, 'high')],
        foreign: {
          ...foreign,
          service: 0,
          perEur: 0.8,
          rateSource: 'ecb',
          rateDate: '2026-12-28',
        },
      }
    })

    it('converts foreign amounts, switches ECB currency, preserves manual line price on custom rate, and submits rate', async () => {
      // Duplicate warning still surfaces the exchange rate.
      renderSheet({ duplicateOfNumber: 1, onRemovePhoto: vi.fn() })
      expect(box()).toContain('1 € = 0,8 GBP (ЕЦБ, 28.12.2026)')
      cleanup()

      const sent = vi.fn().mockResolvedValue({ lines: [] })
      mutate = sent
      renderSheet()
      expect(box()).toContain('12,00 GBP = 15,00 €')
      expect(priceOf('Fish')).toContain('8,00 GBP')
      expect(priceOf('Fish')).toContain('10,00 €')
      expect(screen.queryByRole('list', { name: 'За проверка' })).toBeNull()

      // Switching to another ECB currency recalculates with its ECB rate.
      await setRate('1,25', 'USD')
      expect(box()).toContain('1 € = 1,25 USD (ЕЦБ, 28.12.2026)')
      expect(priceOf('Fish')).toContain('6,40 €')

      // Manual price edit survives a manual rate override and submits the custom rate.
      fireEvent.click(screen.getByRole('button', { name: 'Промени Beer' }))
      fireEvent.change(screen.getByLabelText('Цена за бройка (€), ред 2'), {
        target: { value: '9,00' },
      })
      await setRate('0,5', 'GBP')
      expect(priceOf('Fish')).toContain('16,00 €')
      expect(priceOf('Beer')).toContain('9,00 €')
      expect(box()).toContain('въведен от теб')

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Добави 2 реда' }))
      })
      expect(sent).toHaveBeenCalledWith(
        expect.objectContaining({
          rate: { currency: 'GBP', perEur: 0.5 },
          items: [
            { name: 'Fish', unitPriceCents: 1600, quantity: 1 },
            { name: 'Beer', unitPriceCents: 900, quantity: 1 },
          ],
        }),
      )
    })

    it('holds import until a missing or unknown rate is entered and ignores late ECB responses over typed rates', async () => {
      // Missing rate for RSD blocks import until entered.
      scan = {
        ...scan,
        receiptTotalCents: undefined,
        extractedItems: items.map((item) => ({ ...item, unitPriceCents: 0 })),
        foreign: { ...foreign, currency: 'RSD', service: 0 },
      }
      renderSheet()
      expect(box()).toContain('нямаме курс')
      const add = screen.getByRole('button', { name: 'Добави 2 реда' })
      expect(add).toHaveProperty('disabled', true)
      expect(document.body.textContent).not.toContain('Няма обща сума')
      await setRate('117,2')
      expect(priceOf('Fish')).toContain('0,07 €')
      expect(add).toHaveProperty('disabled', false)

      // Unknown currency: late ECB rate does not overwrite what the Host typed; failed fetch accepts typed rate.
      cleanup()
      let answer: (list: unknown) => void = () => undefined
      rates.mockReturnValue(new Promise((resolve) => (answer = resolve)))
      scan = {
        ...scan,
        receiptTotalCents: undefined,
        extractedItems: items.map((item) => ({ ...item, unitPriceCents: 0 })),
        foreign: { ...foreign, currency: '', service: 0 },
      }
      renderSheet()
      fireEvent.click(screen.getByRole('button', { name: 'Избери валута' }))
      expect([...currencyField().options].map((o) => o.value)).toEqual(
        expect.arrayContaining(['BGN', 'EUR', 'USD', 'GBP', 'CHF', 'RSD']),
      )
      pick('USD')
      expect(box()).toContain('Търсим курса')
      fireEvent.change(rateField(), { target: { value: '1,3' } })
      await act(async () => {
        answer({ date: '2026-12-28', rates: { USD: 1.25 } })
        await Promise.resolve()
      })
      expect(rateField().value).toBe('1,3')

      cleanup()
      rates.mockRejectedValue(new Error('offline'))
      renderSheet()
      fireEvent.click(screen.getByRole('button', { name: 'Избери валута' }))
      await settle()
      pick('USD')
      expect(box()).toContain('Нямаме курс за тази валута')
      fireEvent.change(rateField(), { target: { value: '1,25' } })
      recount()
      expect(box()).toContain('1 € = 1,25 USD (въведен от теб)')
      expect(priceOf('Fish')).toContain('6,40 €')
    })

    it('supports „Не е в евро?“ override on euro-read receipts (cancel, convert edited lines, stay EUR, asksCurrency)', async () => {
      const quiet = () => screen.queryByRole('button', { name: 'Не е в евро?' })
      const sent = vi.fn().mockResolvedValue({ lines: [] })
      mutate = sent
      scan = {
        _id: scanId,
        billId,
        status: 'done',
        receiptTotalCents: 1200,
        discountCents: 0,
        serviceCents: 0,
        extractedItems: items,
      }

      // Open currency picker, cancel back to euro, then edit Beer and convert to GBP.
      renderSheet()
      expect(screen.queryByRole('region', { name: /^Валута/ })).toBeNull()
      expect(rates).not.toHaveBeenCalled()
      fireEvent.click(quiet()!)
      await settle()
      expect(box()).toContain('В каква валута е бележката?')
      const add = screen.getByRole('button', { name: 'Добави 2 реда' })
      expect(add).toHaveProperty('disabled', true)
      fireEvent.click(screen.getByRole('button', { name: 'Отказ' }))
      expect(quiet()).not.toBeNull()
      expect(add).toHaveProperty('disabled', false)

      fireEvent.click(screen.getByRole('button', { name: 'Промени Beer' }))
      fireEvent.change(screen.getByLabelText('Цена за бройка (€), ред 2'), {
        target: { value: '4,40' },
      })
      fireEvent.click(quiet()!)
      await settle()
      pick('GBP')
      expect(rateField().value).toBe('0,8')
      recount()
      expect(box()).toContain('12,00 GBP = 15,00 €')
      expect(priceOf('Fish')).toContain('10,00 € (8,00 GBP)')
      expect(priceOf('Beer')).toContain('5,50 € (4,40 GBP)')
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Добави 2 реда' }))
      })
      expect(sent).toHaveBeenCalledWith(
        expect.objectContaining({
          rate: { currency: 'GBP', perEur: 0.8 },
          items: [
            { name: 'Fish', unitPriceCents: 1000, quantity: 1 },
            { name: 'Beer', unitPriceCents: 550, quantity: 1 },
          ],
        }),
      )

      // Choosing EUR sends no rate; asksCurrency opens picker immediately.
      cleanup()
      sent.mockClear()
      renderSheet({ asksCurrency: true })
      await settle()
      expect(box()).toContain('В каква валута е бележката?')
      pick('EUR')
      recount()
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Добави 2 реда' }))
      })
      expect(sent.mock.calls[0][0]).not.toHaveProperty('rate')
    })
  })
})
