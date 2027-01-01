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
import { EXTRA_SHARE_RULE_TEXT } from '../../shared/bill-extras.ts'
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

describe('quick-bill-share', () => {
  it('formats shares (disambiguating duplicate names, omitting zero seats), extras, rounding, and free Units', () => {
    const base = tableOfThree()
    const baseText = formatQuickBillShareText(base, summarizeQuickBill(base))
    expect(baseText).not.toContain('Човек 3')
    const ivanLines = baseText
      .split('\n')
      .filter((line) => line.startsWith('Иван'))
    expect(new Set(ivanLines.map((line) => line.split(':')[0])).size).toBe(2)
    expect(baseText).toContain(
      QUICK_BILL_SHARE_COPY.free(['Хляб'], formatEur(150), '', 1),
    )

    // Combined extras appear on one line with the rule once; free line carries tip
    const withExtras = {
      ...base,
      discountCents: 147,
      serviceCents: 100,
      tipPercent: 10 as const,
    }
    const extrasText = formatQuickBillShareText(
      withExtras,
      summarizeQuickBill(withExtras),
    )
    expect(extrasText.split(EXTRA_SHARE_RULE_TEXT)).toHaveLength(2)
    expect(extrasText).toContain('бакшиш 10%')

    // An amount that is no percent is named as it is.
    const byAmount = { ...base, tipCents: 118 }
    expect(
      formatQuickBillShareText(byAmount, summarizeQuickBill(byAmount)),
    ).toContain(`бакшиш ${formatEur(118)}`)

    // Cash rounding excludes free Units until everything is claimed
    const roundedWithFree = { ...base, roundForCash: true }
    expect(
      formatQuickBillShareText(
        roundedWithFree,
        summarizeQuickBill(roundedWithFree),
      )
        .split('\n')
        .at(-1),
    ).toBe(
      QUICK_BILL_SHARE_COPY.rounded(
        formatEur(1300),
        QUICK_BILL_SHARE_COPY.roundedNote.withoutFree,
      ),
    )

    const allClaimed = { ...take(base, 'l3', 's3'), roundForCash: true }
    const allSummary = summarizeQuickBill(allClaimed)
    expect(
      formatQuickBillShareText(allClaimed, allSummary).split('\n').at(-1),
    ).toBe(
      QUICK_BILL_SHARE_COPY.rounded(
        formatEur(allSummary.amountsTotalCents),
        QUICK_BILL_SHARE_COPY.roundedNote.plain,
      ),
    )
  })
})
