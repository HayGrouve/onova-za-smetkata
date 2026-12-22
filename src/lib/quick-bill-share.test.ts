import { describe, expect, it } from 'vitest'
import { formatEur } from '#/lib/format-currency.ts'
import {
  createQuickBill,
  renameQuickBillSeat,
  replaceQuickBillLines,
  summarizeQuickBill,
  takeQuickBillUnit,
} from '../../shared/quick-bill.ts'
import type { QuickBill } from '../../shared/quick-bill.ts'
import {
  EXTRA_LABELS,
  EXTRA_SHARE_RULE_TEXT,
} from '../../shared/bill-extras.ts'
import {
  QUICK_BILL_SHARE_COPY,
  formatQuickBillShareText,
} from './quick-bill-share.ts'

const NOW = Date.UTC(2026, 9, 5, 19, 30)

function take(bill: QuickBill, lineId: string, seatId: string) {
  const result = takeQuickBillUnit(bill, [lineId], seatId)
  if (!result.ok) throw new Error(result.message)
  return result.bill
}

function tableOfThree() {
  let bill = replaceQuickBillLines(
    createQuickBill({ now: NOW, seatCount: 3 }),
    {
      lines: [
        { name: 'Бира', unitPriceCents: 420, quantity: 1 },
        { name: 'Шопска', unitPriceCents: 900, quantity: 1 },
        { name: 'Хляб', unitPriceCents: 150, quantity: 1 },
      ],
    },
  )
  bill = renameQuickBillSeat(bill, 's1', 'Иван')
  bill = renameQuickBillSeat(bill, 's2', 'Иван')
  bill = take(bill, 'l1', 's1')
  bill = take(bill, 'l2', 's2')
  return bill
}

describe('the quick bill message', () => {
  it('lists what each person owes and leaves out whoever had nothing', () => {
    const bill = tableOfThree()
    const text = formatQuickBillShareText(bill, summarizeQuickBill(bill))
    const lines = text.split('\n')
    expect(lines.filter((line) => line.endsWith(formatEur(420)))).toHaveLength(
      1,
    )
    expect(lines.filter((line) => line.endsWith(formatEur(900)))).toHaveLength(
      1,
    )
    expect(text).not.toContain('Човек 3')
  })

  it('tells two people with the same name apart', () => {
    const bill = tableOfThree()
    const lines = formatQuickBillShareText(bill, summarizeQuickBill(bill))
      .split('\n')
      .filter((line) => line.startsWith('Иван'))
    expect(new Set(lines.map((line) => line.split(':')[0])).size).toBe(2)
  })

  it('names what nobody took, with its price', () => {
    const bill = tableOfThree()
    const lines = formatQuickBillShareText(
      bill,
      summarizeQuickBill(bill),
    ).split('\n')
    expect(lines).toContain(
      QUICK_BILL_SHARE_COPY.free(['Хляб'], formatEur(150), '', 1),
    )
  })

  it('reads singular for one free Unit, plural for more', () => {
    const one = QUICK_BILL_SHARE_COPY.free(['Хляб'], '1,50 €', '', 1)
    const two = QUICK_BILL_SHARE_COPY.free(['Хляб'], '3,00 €', '', 2)
    expect(one).not.toBe(two.replace('3,00 €', '1,50 €'))
    expect(one).toMatch(/^Ничия: Хляб/)
    expect(two).toMatch(/^Ничии: Хляб/)
  })

  it('says the amount is the sum when several lines are free', () => {
    const { free } = QUICK_BILL_SHARE_COPY
    const names = ['Хляб', 'Бира', 'Салата', 'Вода', 'Кафе']
    expect(free(names, '12,00 €', '', 5)).toBe(
      'Ничии: Хляб, Бира, Салата и още 2, общо 12,00 €. Някой трябва да ги поеме.',
    )
    expect(free(['Хляб'], '3,00 €', '', 2)).toBe(
      'Ничии: Хляб, 3,00 €. Някой трябва да ги поеме.',
    )
  })

  it('lists up to three free lines, then counts the rest', () => {
    const { freeNames } = QUICK_BILL_SHARE_COPY
    expect(freeNames(['Хляб'])).toBe('Хляб')
    const three = freeNames(['Хляб', 'Бира', 'Салата'])
    for (const name of ['Хляб', 'Бира', 'Салата']) expect(three).toContain(name)
    const five = freeNames(['Хляб', 'Бира', 'Салата', 'Вода', 'Кафе'])
    expect(five).toContain('Салата')
    expect(five).not.toContain('Вода')
    expect(five).not.toContain('Кафе')
    expect(five).toMatch(/2$/)
    expect(five).not.toBe(three)
  })

  it('names each free line once, in receipt order', () => {
    let bill = replaceQuickBillLines(
      createQuickBill({ now: NOW, seatCount: 2 }),
      {
        lines: [
          { name: 'Бира', unitPriceCents: 300, quantity: 3 },
          { name: 'Салата', unitPriceCents: 800, quantity: 1 },
          { name: 'Хляб', unitPriceCents: 150, quantity: 1 },
        ],
      },
    )
    bill = take(bill, 'l2', 's1')
    expect(summarizeQuickBill(bill).unassignedNames).toEqual(['Бира', 'Хляб'])
  })

  it('says nothing about rounding while rounding is off', () => {
    const bill = tableOfThree()
    const text = formatQuickBillShareText(bill, summarizeQuickBill(bill))
    expect(text).not.toContain(QUICK_BILL_SHARE_COPY.roundedNote.plain)
  })

  it('keeps what nobody took out of the rounded line', () => {
    const bill = { ...tableOfThree(), roundForCash: true }
    const summary = summarizeQuickBill(bill)
    const lines = formatQuickBillShareText(bill, summary).split('\n')
    // What people hand over (4,00 + 9,00) and only that.
    expect(lines.at(-1)).toBe(
      QUICK_BILL_SHARE_COPY.rounded(
        formatEur(1300),
        QUICK_BILL_SHARE_COPY.roundedNote.withoutFree,
      ),
    )
  })

  it('says the tip follows what each person had', () => {
    const bill = { ...tableOfThree(), tipPercent: 10 as const }
    const summary = summarizeQuickBill(bill)
    const lines = formatQuickBillShareText(bill, summary).split('\n')
    expect(lines.some((line) => line.includes(EXTRA_SHARE_RULE_TEXT))).toBe(
      true,
    )
    // 1,50 € bread nobody took carries its 0,15 € tip with it.
    expect(lines).toContain(
      QUICK_BILL_SHARE_COPY.free(['Хляб'], formatEur(165), 'с бакшиша', 1),
    )
  })

  it('says what came off and what was added, each once', () => {
    const bill = { ...tableOfThree(), discountCents: 147, serviceCents: 100 }
    const text = formatQuickBillShareText(bill, summarizeQuickBill(bill))
    const lines = text.split('\n')
    expect(lines).toContain(
      QUICK_BILL_SHARE_COPY.extras([
        [EXTRA_LABELS.discount, formatEur(147)],
        [EXTRA_LABELS.service, formatEur(100)],
      ]),
    )
    expect(text).not.toContain('бакшиш')
    expect(text).toContain(formatEur(1470 - 147 + 100))
  })

  it('names every extra on one line, the rule once', () => {
    const bill = {
      ...tableOfThree(),
      discountCents: 147,
      serviceCents: 100,
      tipPercent: 10 as const,
    }
    const text = formatQuickBillShareText(bill, summarizeQuickBill(bill))
    expect(text.split(EXTRA_SHARE_RULE_TEXT)).toHaveLength(2)
    expect(text).toContain(
      `С отстъпка ${formatEur(147)}, такса обслужване ${formatEur(100)} и бакшиш 10%, ${EXTRA_SHARE_RULE_TEXT}`,
    )
  })

  it('shows the rounded amounts when rounding for cash', () => {
    const bill = { ...tableOfThree(), roundForCash: true }
    const text = formatQuickBillShareText(bill, summarizeQuickBill(bill))
    expect(text).toContain(formatEur(400))
    expect(text).not.toContain(formatEur(420))
    // The bill's own total stays next to what people hand over.
    expect(text).toContain(formatEur(1470))
  })

  it('says nothing about rounding when it changed no amount', () => {
    // 4,00 € and 9,00 € are already round; 1,50 € bread nobody took.
    let bill = replaceQuickBillLines(
      createQuickBill({ now: NOW, seatCount: 3 }),
      {
        lines: [
          { name: 'Бира', unitPriceCents: 400, quantity: 1 },
          { name: 'Шопска', unitPriceCents: 900, quantity: 1 },
          { name: 'Хляб', unitPriceCents: 150, quantity: 1 },
        ],
      },
    )
    bill = take(take(bill, 'l1', 's1'), 'l2', 's2')
    const rounding = { ...bill, roundForCash: true }
    const text = formatQuickBillShareText(
      rounding,
      summarizeQuickBill(rounding),
    )
    expect(text).not.toContain(QUICK_BILL_SHARE_COPY.roundedNote.plain)
  })

  it('drops „без ничиите“ once every Unit has someone', () => {
    const bill = { ...take(tableOfThree(), 'l3', 's3'), roundForCash: true }
    const summary = summarizeQuickBill(bill)
    const lines = formatQuickBillShareText(bill, summary).split('\n')
    expect(lines.at(-1)).toBe(
      QUICK_BILL_SHARE_COPY.rounded(
        formatEur(summary.amountsTotalCents),
        QUICK_BILL_SHARE_COPY.roundedNote.plain,
      ),
    )
    expect(summary.unassignedNames).toEqual([])
  })

  it('has no free line once every Unit has someone', () => {
    const bill = take(tableOfThree(), 'l3', 's3')
    const text = formatQuickBillShareText(bill, summarizeQuickBill(bill))
    expect(text).not.toContain(
      QUICK_BILL_SHARE_COPY.free(['Хляб'], formatEur(150), '', 1),
    )
    expect(summarizeQuickBill(bill).unassignedWithExtrasCents).toBe(0)
  })
})
