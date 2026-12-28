import { describe, expect, it } from 'vitest'
import {
  isScanTrustworthy,
  scanLinesTotalCents,
  scanTotalsGapCents,
} from './receipt-scan-trust'
import type { ScannedLine } from './receipt-scan-trust'

function line(
  name: string,
  unitPriceCents: number,
  quantity = 1,
  confidence: 'high' | 'low' = 'high',
): ScannedLine {
  return { name, unitPriceCents, quantity, confidence }
}

const shopska = line('Шопска салата', 690, 2)
const beer = line('Бира', 320, 4)

describe('scanLinesTotalCents', () => {
  it('adds unit price times quantity for every line', () => {
    expect(scanLinesTotalCents([shopska, beer])).toBe(2660)
  })
})

describe('scanTotalsGapCents', () => {
  it('is 0 without a printed total: there is nothing to compare', () => {
    expect(scanTotalsGapCents(2660, undefined)).toBe(0)
  })

  it('is off by the cent, discount and service charge counted', () => {
    expect(scanTotalsGapCents(2660, 2661)).toBe(-1)
    expect(scanTotalsGapCents(2660, 2660)).toBe(0)
    expect(
      scanTotalsGapCents(2660, 2500, { discountCents: 260, serviceCents: 100 }),
    ).toBe(0)
  })
})

describe('isScanTrustworthy', () => {
  it('trusts lines that add up to the printed total, all read with certainty', () => {
    expect(
      isScanTrustworthy({ items: [shopska, beer], receiptTotalCents: 2660 }),
    ).toBe(true)
  })

  it('never trusts a receipt in another currency: the Host sees the rate', () => {
    expect(
      isScanTrustworthy({
        items: [shopska, beer],
        receiptTotalCents: 2660,
        foreign: {},
      }),
    ).toBe(false)
  })

  it('trusts lines that add up with the printed discount and service charge', () => {
    const scan = { items: [shopska, beer], receiptTotalCents: 2500 }
    expect(isScanTrustworthy(scan)).toBe(false)
    expect(
      isScanTrustworthy({ ...scan, discountCents: 260, serviceCents: 100 }),
    ).toBe(true)
  })

  it('does not trust lines that miss the printed total', () => {
    expect(
      isScanTrustworthy({ items: [shopska, beer], receiptTotalCents: 3000 }),
    ).toBe(false)
  })

  it('does not trust a scan that found no printed total', () => {
    expect(isScanTrustworthy({ items: [shopska, beer] })).toBe(false)
  })

  it('does not trust a scan with any uncertain line, even when the sum fits', () => {
    expect(
      isScanTrustworthy({
        items: [shopska, line('Бира', 320, 4, 'low')],
        receiptTotalCents: 2660,
      }),
    ).toBe(false)
  })

  it('does not trust a scan that read nothing', () => {
    expect(isScanTrustworthy({ items: [], receiptTotalCents: 0 })).toBe(false)
  })

  it('does not trust a line that could not be added by hand either', () => {
    expect(
      isScanTrustworthy({
        items: [line('   ', 500)],
        receiptTotalCents: 500,
      }),
    ).toBe(false)
    expect(
      isScanTrustworthy({
        items: [line('Хляб', 0), line('Бира', 500)],
        receiptTotalCents: 500,
      }),
    ).toBe(false)
  })
})
