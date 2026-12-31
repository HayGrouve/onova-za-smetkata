import { describe, expect, it } from 'vitest'
import {
  isScanTrustworthy,
  scanLinesTotalCents,
  scanTotalsGapCents,
} from './receipt-scan-trust'
import type { ScannedLine } from './receipt-scan-trust'

const line = (
  name: string,
  unitPriceCents: number,
  quantity = 1,
  confidence: 'high' | 'low' = 'high',
): ScannedLine => ({ name, unitPriceCents, quantity, confidence })

describe('receipt-scan-trust', () => {
  const shopska = line('Шопска салата', 690, 2)
  const beer = line('Бира', 320, 4)

  it('computes line totals and gaps with discount and service charge', () => {
    expect(scanLinesTotalCents([shopska, beer])).toBe(2660)
    expect(scanTotalsGapCents(2660, undefined)).toBe(0)
    expect(scanTotalsGapCents(2660, 2661)).toBe(-1)
    expect(
      scanTotalsGapCents(2660, 2500, { discountCents: 260, serviceCents: 100 }),
    ).toBe(0)
  })

  it('trusts high-confidence EUR scans that add up to the printed total (with extras)', () => {
    expect(
      isScanTrustworthy({ items: [shopska, beer], receiptTotalCents: 2660 }),
    ).toBe(true)
    expect(
      isScanTrustworthy({
        items: [shopska, beer],
        receiptTotalCents: 2500,
        discountCents: 260,
        serviceCents: 100,
      }),
    ).toBe(true)
  })

  it('refuses foreign, mismatched, total-less, low-confidence, empty, blank, or zero-price scans', () => {
    for (const untrusted of [
      { items: [shopska, beer], receiptTotalCents: 2660, foreign: {} },
      { items: [shopska, beer], receiptTotalCents: 3000 },
      { items: [shopska, beer] },
      {
        items: [shopska, line('Бира', 320, 4, 'low')],
        receiptTotalCents: 2660,
      },
      { items: [], receiptTotalCents: 0 },
      { items: [line('   ', 500)], receiptTotalCents: 500 },
      { items: [line('Хляб', 0), line('Бира', 500)], receiptTotalCents: 500 },
    ]) {
      expect(isScanTrustworthy(untrusted)).toBe(false)
    }
  })
})
