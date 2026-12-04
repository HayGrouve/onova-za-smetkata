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
import { TIP_SHARE_RULE_TEXT } from '../../shared/participant-share-view.ts'
import { formatQuickBillShareText } from './quick-bill-share.ts'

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

  it('says how much nobody took', () => {
    const bill = tableOfThree()
    expect(formatQuickBillShareText(bill, summarizeQuickBill(bill))).toContain(
      formatEur(150),
    )
  })

  it('says nothing about rounding while rounding is off', () => {
    const bill = tableOfThree()
    const text = formatQuickBillShareText(bill, summarizeQuickBill(bill))
    expect(text).not.toMatch(/закръгл/i)
  })

  it('keeps what nobody took out of the rounded line', () => {
    const bill = { ...tableOfThree(), roundForCash: true }
    const summary = summarizeQuickBill(bill)
    const lines = formatQuickBillShareText(bill, summary).split('\n')
    const unassigned = lines.find((line) => line.startsWith('Ничии бройки'))
    expect(unassigned).toBeDefined()
    // The rounded line adds up what people hand over (4,00 + 9,00) and only that.
    const rounded = lines.find((line) => line.includes(formatEur(1300)))
    expect(rounded).toBeDefined()
    expect(rounded).not.toBe(unassigned)
    expect(lines.filter((line) => line.includes(formatEur(150)))).toEqual([
      unassigned,
    ])
  })

  it('says the tip follows what each person had', () => {
    const bill = { ...tableOfThree(), tipPercent: 10 as const }
    const summary = summarizeQuickBill(bill)
    const text = formatQuickBillShareText(bill, summary)
    expect(text).toContain(TIP_SHARE_RULE_TEXT)
    // 1,50 € bread nobody took carries its 0,15 € tip with it.
    expect(text).toContain(formatEur(165))
  })

  it('shows the rounded amounts when rounding for cash', () => {
    const bill = { ...tableOfThree(), roundForCash: true }
    const text = formatQuickBillShareText(bill, summarizeQuickBill(bill))
    expect(text).toContain(formatEur(400))
    expect(text).not.toContain(formatEur(420))
    // What people hand over (13,00 €) next to the bill's own total.
    expect(text).toContain(formatEur(1300))
    expect(text).toContain(formatEur(1470))
  })

  it('ends with the total, what nobody took and what people hand over', () => {
    const bill = {
      ...tableOfThree(),
      tipPercent: 10 as const,
      roundForCash: true,
    }
    const summary = summarizeQuickBill(bill)
    const tail = formatQuickBillShareText(bill, summary).split('\n').slice(-3)
    expect(tail).toEqual([
      `Общо: ${formatEur(summary.totalCents)}`,
      `Ничии бройки: ${formatEur(165)} с бакшиша. Някой трябва да ги поеме.`,
      `Събирате: ${formatEur(summary.amountsTotalCents)} (закръглено, без ничиите)`,
    ])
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
    expect(text).not.toMatch(/закръгл|Събирате/)
  })

  it('says only „закръглено“ once every Unit has someone', () => {
    const bill = { ...take(tableOfThree(), 'l3', 's3'), roundForCash: true }
    const summary = summarizeQuickBill(bill)
    const text = formatQuickBillShareText(bill, summary)
    expect(text).toContain(
      `Събирате: ${formatEur(summary.amountsTotalCents)} (закръглено)`,
    )
    expect(text).not.toContain('без ничиите')
  })

  it('leaves out „Събирате“ without rounding, and „Ничии бройки“ when none', () => {
    const open = tableOfThree()
    const openText = formatQuickBillShareText(open, summarizeQuickBill(open))
    expect(openText).toContain(
      `Ничии бройки: ${formatEur(150)}. Някой трябва да ги поеме.`,
    )
    expect(openText).not.toContain('Събирате')

    const bill = take(tableOfThree(), 'l3', 's3')
    const text = formatQuickBillShareText(bill, summarizeQuickBill(bill))
    expect(text).not.toContain('Събирате')
    expect(text).not.toContain('Ничии бройки')
  })
})
