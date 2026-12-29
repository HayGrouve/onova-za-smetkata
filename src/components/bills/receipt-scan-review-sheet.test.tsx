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

describe('scanProblemLines', () => {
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

  it('says nothing when the read adds up and every line is sure', () => {
    expect(scanProblemLines(base)).toEqual([])
  })

  it('names the missing sum, not the two totals, and offers a line for it', () => {
    expect(scanProblemLines({ ...base, linesCents: 1000 })).toEqual([
      expect.objectContaining({
        addCents: 500,
        extra: { kind: 'service', cents: 500 },
      }),
    ])
    expect(scanProblemLines({ ...base, linesCents: 1800 })[0].extra).toEqual({
      kind: 'discount',
      cents: 300,
    })
    expect(
      scanProblemLines({
        ...base,
        linesCents: 1800,
        extras: { discountCents: 300 },
      }),
    ).toEqual([])
    expect(texts({ ...base, linesCents: 1000 })).toEqual([
      'Липсват 5,00 €: има ли пропуснат ред или такса?',
    ])
    expect(scanProblemLines({ ...base, linesCents: 1800 })[0].addCents).toBe(
      undefined,
    )
    expect(texts({ ...base, linesCents: 1800 })).toEqual([
      '3,00 € в повече: има ли отстъпка или излишен ред?',
    ])
  })

  it('names up to two uncertain lines with what was read, then counts them', () => {
    expect(texts({ ...base, doubtful: [chicken] })).toEqual([
      'Сравни „Пиле на скара“ (12,90 €) със снимката.',
    ])
    const many = [chicken, { ...chicken, name: 'Б' }, { ...chicken, name: 'В' }]
    expect(texts({ ...base, doubtful: many })).toEqual([
      'Сравни 3 реда (?) със снимката.',
    ])
  })

  it('offers „Вярно е“ for the lines it names, or for all it counts', () => {
    expect(
      scanProblemLines({ ...base, doubtful: [chicken] })[0].confirmIndexes,
    ).toEqual([4])
    const many = [0, 1, 2].map((index) => ({ ...chicken, index }))
    expect(
      scanProblemLines({ ...base, doubtful: many })[0].confirmIndexes,
    ).toEqual([0, 1, 2])
  })

  it('carries the read values for the full-size photo', () => {
    const [problem] = scanProblemLines({
      ...base,
      doubtful: [{ ...chicken, quantity: 2 }],
    })
    expect(plain(problem.photoCaption)).toBe(
      'Прочетохме: Пиле на скара: 2 × 12,90 € = 25,80 €',
    )
  })

  it('asks for the name of a line added for a missing sum, without holding the import', () => {
    expect(texts({ ...base, unnamedCents: [750] })).toEqual([
      'Как се казва редът за 7,50 €?',
    ])
    const [reminder] = scanProblemLines({ ...base, unnamedCents: [750] })
    expect(reminder.quiet).toBe(true)
    expect(reminder).not.toHaveProperty('addCents')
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
      'Липсват 3,00 €: има ли пропуснат ред или такса?',
    )
    expect(plain(box.textContent)).toContain(
      'Сравни „Бира“ (3,00 €) със снимката.',
    )
  })

  it('opens the photo full size from a doubtful line, with what was read under it', () => {
    renderSheet({ receiptUrl: 'https://img/1' })
    fireEvent.click(
      screen.getByRole('button', { name: /^Сравни „Бира“ \(3,00/ }),
    )
    const viewer = screen.getByRole('dialog', { name: /снимка/i })
    expect(plain(viewer.textContent)).toContain(
      'Прочетохме: Бира: 1 × 3,00 € = 3,00 €',
    )
  })

  it('keeps the ? on a doubtful line while it is open, and labels the price per piece', () => {
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Промени Бира' }))
    const name = screen.getByLabelText('Име, ред 2')
    expect(name.parentElement?.textContent).toContain('?')
    expect(screen.getByText('Цена за бройка (€)')).toBeTruthy()
  })

  it('keeps a doubtful line closed: the box names it once', () => {
    renderSheet()
    expect(screen.queryByLabelText('Име, ред 2')).toBeNull()
    expect(screen.getByRole('button', { name: 'Промени Бира' })).toBeTruthy()
  })

  it('opens a line that cannot go in as it is, ready to fix', () => {
    scan = {
      ...scan,
      extractedItems: [
        line('Шопска', 700, 'high'),
        { name: '', unitPriceCents: 300, quantity: 1, confidence: 'high' },
      ],
    }
    renderSheet()
    expect(screen.getByLabelText('Име, ред 2')).toBeTruthy()
  })

  it('clears the „?“ with „Вярно е“, without editing', () => {
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Вярно е, ред 2' }))
    const box =
      screen.queryByRole('list', { name: 'За проверка' })?.textContent ?? ''
    expect(box).not.toContain('Бира')
    expect(
      screen.getByRole('button', { name: 'Промени Бира' }).textContent,
    ).not.toContain('?')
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
    fireEvent.change(screen.getByLabelText('Име, ред 4'), {
      target: { value: 'Вода' },
    })
    fireEvent.change(screen.getByLabelText('Цена за бройка (€), ред 4'), {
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
    expect(
      screen.getByText('Същата сума и редове като бележка 1.', {
        exact: false,
      }),
    ).toBeTruthy()
    // Under the title, with the lines folded away and no totals.
    expect(
      screen.getByRole('dialog').getAttribute('aria-describedby'),
    ).toBeTruthy()
    expect(screen.queryByText('Редовете')).toBeNull()
    expect(screen.queryByText('На бележката')).toBeNull()
    expect(screen.queryByRole('list', { name: 'За проверка' })).toBeNull()
    expect(screen.queryByRole('list', { name: 'Прочетени редове' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Покажи редовете (3)' }))
    expect(screen.getByRole('list', { name: 'Прочетени редове' })).toBeTruthy()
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
    const name = screen.getByLabelText('Име, ред 4')
    expect(name).toHaveProperty('value', 'Пропуснат ред')
    expect(document.activeElement).toBe(name)
    expect(name).toHaveProperty('selectionStart', 0)
    expect(name).toHaveProperty('selectionEnd', 'Пропуснат ред'.length)
    expect(screen.getByLabelText('Цена за бройка (€), ред 4')).toHaveProperty(
      'value',
      '3,00',
    )
    const box =
      screen.queryByRole('list', { name: 'За проверка' })?.textContent ?? ''
    expect(box).not.toContain('Липсват')
    expect(plain(box)).toContain('Как се казва редът за 3,00 €?')
    expect(
      screen.getByRole('button', { name: 'Добави 4 реда' }),
    ).toHaveProperty('disabled', false)
    expect(screen.queryByText(/Въведи|Името/)).toBeNull()
  })

  it('drops a line added here altogether when it is taken out', () => {
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: /^Добави ред за 3,00/ }))
    expect(screen.getByRole('button', { name: 'Добави 4 реда' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Махни реда' }))
    expect(screen.queryByRole('button', { name: /^Върни/ })).toBeNull()
    expect(
      screen.getByRole('list', { name: 'Прочетени редове' }).children,
    ).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Добави 3 реда' })).toBeTruthy()
  })

  it.each([
    ['with the photo', 'https://img/1'],
    ['without its photo', null],
  ])(
    'opens the list at its top, and „Сравни“ scrolls to its line, %s',
    async (_, receiptUrl) => {
      const offsetTop = vi
        .spyOn(HTMLElement.prototype, 'offsetTop', 'get')
        .mockImplementation(function (this: HTMLElement) {
          const rows = this.parentElement?.children
          return rows ? Array.from(rows).indexOf(this) * 60 : 0
        })
      const frame = () =>
        act(
          () =>
            new Promise<void>((done) => requestAnimationFrame(() => done())),
        )
      renderSheet({ receiptUrl })
      const list = screen.getByRole('list', { name: 'Прочетени редове' })
      const scroller = list.parentElement as HTMLElement
      await frame()
      expect(scroller.scrollTop).toBe(0)
      fireEvent.click(
        screen.getByRole('button', { name: /^Сравни „Бира“ \(3,00/ }),
      )
      await frame()
      // „Бира“ is the second line.
      expect(scroller.scrollTop).toBe(60)
      // The photo opens over it only when there is one.
      expect(
        screen.queryByRole('dialog', { name: 'Виж снимката' }) !== null,
      ).toBe(receiptUrl !== null)
      offsetTop.mockRestore()
    },
  )

  it("shows a new line's name error only once the field is left", () => {
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Добави ред' }))
    const name = screen.getByLabelText('Име, ред 4')
    expect(document.activeElement).toBe(name)
    expect(name.getAttribute('aria-invalid')).toBe('false')
    fireEvent.blur(name)
    expect(name.getAttribute('aria-invalid')).toBe('true')
  })

  it('closes, with no toast, when its read goes away while open', () => {
    const onOpenChange = vi.fn()
    const view = renderSheet({ onOpenChange })
    scan = null
    view.rerender(
      <ReceiptScanReviewSheet
        open
        onOpenChange={onOpenChange}
        importMode="add"
        scanId={scanId}
        onImportSuccess={() => {}}
      />,
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('closes when its read is gone before it ever loaded', () => {
    scan = null
    const onOpenChange = vi.fn()
    renderSheet({ onOpenChange })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('hands its own import on, also when the read goes first', async () => {
    let finish: (value: { lines: string[] }) => void = () => {}
    mutate = () =>
      new Promise((resolve) => {
        finish = resolve
      })
    const onOpenChange = vi.fn()
    const onImportSuccess = vi.fn()
    const view = renderSheet({ onOpenChange, onImportSuccess })
    fireEvent.click(screen.getByRole('button', { name: 'Добави 3 реда' }))
    // The import consumes the scan before the mutation returns.
    scan = null
    view.rerender(
      <ReceiptScanReviewSheet
        open
        onOpenChange={onOpenChange}
        importMode="add"
        scanId={scanId}
        onImportSuccess={onImportSuccess}
      />,
    )
    await act(async () => {
      finish({ lines: ['a', 'b', 'c'] })
      await Promise.resolve()
    })
    expect(toast.info).not.toHaveBeenCalled()
    expect(onImportSuccess).toHaveBeenCalledWith(['a', 'b', 'c'])
    expect(onOpenChange).toHaveBeenCalledWith(false)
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

describe('a receipt that is not in euro', () => {
  const items = [line('Fish', 800, 'high'), line('Beer', 400, 'high')]
  const foreign = { currency: 'GBP', items, receiptTotal: 1200, discount: 0 }
  const priceOf = (name: string) =>
    plain(screen.getByRole('button', { name: `Промени ${name}` }).textContent)
  const box = () =>
    plain(screen.getByRole('region', { name: /^Валута/ }).textContent)
  const settle = () => act(() => Promise.resolve())
  const currencyField = () => screen.getByLabelText<HTMLSelectElement>('Валута')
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

  it('shows its own amounts, the rate and the day of it', () => {
    renderSheet()
    expect(box()).toContain('12,00 GBP = 15,00 €')
    expect(box()).toContain('1 € = 0,8 GBP (ЕЦБ, 28.12.2026)')
    expect(priceOf('Fish')).toContain('8,00 GBP')
    expect(priceOf('Fish')).toContain('10,00 €')
    expect(screen.queryByRole('list', { name: 'За проверка' })).toBeNull()
  })

  it('shows the rate also when it looks like a receipt already in', () => {
    renderSheet({ duplicateOfNumber: 1, onRemovePhoto: vi.fn() })
    expect(screen.getByRole('button', { name: 'Добави ги пак' })).toBeTruthy()
    expect(box()).toContain('1 € = 0,8 GBP (ЕЦБ, 28.12.2026)')
  })

  it('takes a corrected rate, keeps a typed price and sends the rate', async () => {
    const sent = vi.fn().mockResolvedValue({ lines: [] })
    mutate = sent
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Промени Beer' }))
    fireEvent.change(screen.getByLabelText('Цена за бройка (€), ред 2'), {
      target: { value: '9,00' },
    })
    await setRate('0,5')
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

  it('another listed currency brings its ECB rate with the day', async () => {
    renderSheet()
    await setRate('1,25', 'USD')
    expect(box()).toContain('1 € = 1,25 USD (ЕЦБ, 28.12.2026)')
    expect(priceOf('Fish')).toContain('6,40 €')
  })

  it('without a rate asks for one and holds the import', async () => {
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
  })

  /** Not even the currency was read („$“), and no rate was ever fetched. */
  function unknownCurrency() {
    scan = {
      ...scan,
      receiptTotalCents: undefined,
      extractedItems: items.map((item) => ({ ...item, unitPriceCents: 0 })),
      foreign: { ...foreign, currency: '', service: 0 },
    }
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Избери валута' }))
  }

  it('offers every currency at once, and brings the rate when it is here', async () => {
    let answer: (list: unknown) => void = () => undefined
    rates.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    unknownCurrency()
    const offered = [...currencyField().options].map((option) => option.value)
    expect(offered).toEqual(
      expect.arrayContaining(['BGN', 'EUR', 'USD', 'GBP', 'CHF', 'RSD']),
    )
    pick('USD')
    expect(rateField().value).toBe('')
    expect(box()).toContain('Търсим курса')
    await act(async () => {
      answer({ date: '2026-12-28', rates: { USD: 1.25 } })
      await Promise.resolve()
    })
    expect(rateField().value).toBe('1,25')
    recount()
    expect(box()).toContain('1 € = 1,25 USD (ЕЦБ, 28.12.2026)')
  })

  it.each([
    ['none is known', () => Promise.resolve(null)],
    ['the question fails', () => Promise.reject(new Error('offline'))],
  ])('takes a typed rate when %s', async (_, answer) => {
    rates.mockImplementation(answer)
    unknownCurrency()
    await settle()
    pick('USD')
    expect(box()).toContain('Нямаме курс за тази валута')
    fireEvent.change(rateField(), { target: { value: '1,25' } })
    recount()
    expect(box()).toContain('1 € = 1,25 USD (въведен от теб)')
    expect(priceOf('Fish')).toContain('6,40 €')
  })

  it('a rate that comes late does not replace what the Host types', async () => {
    let answer: (list: unknown) => void = () => undefined
    rates.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    unknownCurrency()
    pick('USD')
    fireEvent.change(rateField(), { target: { value: '1,3' } })
    await act(async () => {
      answer({ date: '2026-12-28', rates: { USD: 1.25 } })
      await Promise.resolve()
    })
    expect(rateField().value).toBe('1,3')
  })

  describe('that names no currency and is read as euro', () => {
    const quiet = () => screen.queryByRole('button', { name: 'Не е в евро?' })
    beforeEach(() => {
      scan = {
        _id: scanId,
        billId,
        status: 'done',
        receiptTotalCents: 1200,
        discountCents: 0,
        serviceCents: 0,
        extractedItems: items,
      }
    })

    it('says nothing of currencies but one quiet way in, and back out', async () => {
      renderSheet()
      expect(screen.queryByRole('region', { name: /^Валута/ })).toBeNull()
      expect(rates).not.toHaveBeenCalled()
      fireEvent.click(quiet()!)
      await settle()
      expect(quiet()).toBeNull()
      expect(box()).toContain('В каква валута е бележката?')
      expect(priceOf('Fish')).not.toContain('(')
      const add = screen.getByRole('button', { name: 'Добави 2 реда' })
      expect(add).toHaveProperty('disabled', true)
      fireEvent.click(screen.getByRole('button', { name: 'Отказ' }))
      expect(quiet()).not.toBeNull()
      expect(add).toHaveProperty('disabled', false)
      expect(priceOf('Fish')).toContain('8,00 €')
    })

    it('turns the read into euro, with what the Host corrected in it', async () => {
      const sent = vi.fn().mockResolvedValue({ lines: [] })
      mutate = sent
      renderSheet()
      // The photo says 4,40: typed in the receipt's own money.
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
    })

    it('sends no rate when it stays in euro', async () => {
      const sent = vi.fn().mockResolvedValue({ lines: [] })
      mutate = sent
      renderSheet()
      fireEvent.click(quiet()!)
      await settle()
      pick('EUR')
      recount()
      expect(quiet()).not.toBeNull()
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Добави 2 реда' }))
      })
      expect(sent.mock.calls[0][0]).not.toHaveProperty('rate')
    })

    it('still says when there is no printed total', () => {
      scan = { ...scan, receiptTotalCents: undefined }
      renderSheet()
      expect(document.body.textContent).toContain('Няма обща сума')
    })

    it('asks at once when the Host came for the currency', async () => {
      renderSheet({ asksCurrency: true })
      await settle()
      expect(box()).toContain('В каква валута е бележката?')
    })
  })
})
