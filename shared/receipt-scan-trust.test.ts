import { describe, expect, it } from 'vitest'
import {
  firstScanProblemIndex,
  isScanTrustworthy,
  scanLinesTotalCents,
  scanTotalsDiffer,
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

describe('scanTotalsDiffer', () => {
  it('is false without a printed total: there is nothing to compare', () => {
    expect(scanTotalsDiffer(2660, undefined)).toBe(false)
  })

  it('is true when even one cent is off', () => {
    expect(scanTotalsDiffer(2660, 2661)).toBe(true)
    expect(scanTotalsDiffer(2660, 2660)).toBe(false)
  })
})

describe('isScanTrustworthy', () => {
  it('trusts lines that add up to the printed total, all read with certainty', () => {
    expect(
      isScanTrustworthy({ items: [shopska, beer], receiptTotalCents: 2660 }),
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

describe('firstScanProblemIndex', () => {
  it('points at the first uncertain line', () => {
    expect(
      firstScanProblemIndex([
        { confidence: 'high', invalid: false },
        { confidence: 'low', invalid: false },
        { confidence: 'low', invalid: false },
      ]),
    ).toBe(1)
  })

  it('points at a line that cannot be added as it stands', () => {
    expect(
      firstScanProblemIndex([
        { confidence: 'high', invalid: false },
        { confidence: 'high', invalid: true },
      ]),
    ).toBe(1)
  })

  it('skips lines the Host took out', () => {
    expect(
      firstScanProblemIndex([
        { confidence: 'low', invalid: false, removed: true },
        { confidence: 'high', invalid: false },
      ]),
    ).toBeNull()
  })

  it('is null when every line looks right', () => {
    expect(
      firstScanProblemIndex([{ confidence: 'high', invalid: false }]),
    ).toBeNull()
  })
})
