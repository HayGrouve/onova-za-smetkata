import { describe, expect, it } from 'vitest'
import {
  BGN_PER_EUR,
  convertForeignRead,
  currencyFromScan,
  knownRate,
  parseEcbRates,
  parseRateInput,
  receiptCurrencyNote,
  relineAtRate,
} from './receipt-currency'
import type { ConvertedLine } from './receipt-currency'
import { scanLinesTotalCents, scanTotalsGapCents } from './receipt-scan-trust'

const line = (unitPriceCents: number, quantity = 1, name = 'Ред') => ({
  name,
  unitPriceCents,
  quantity,
  confidence: 'high' as const,
})

function read(
  items: ReturnType<typeof line>[],
  extras: { discount?: number; service?: number; receiptTotal?: number } = {},
) {
  const { discount = 0, service = 0 } = extras
  return {
    items,
    discount,
    service,
    receiptTotal:
      'receiptTotal' in extras
        ? extras.receiptTotal
        : scanLinesTotalCents(items) - discount + service,
  }
}

const gapOf = (converted: ReturnType<typeof convertForeignRead>) =>
  scanTotalsGapCents(
    scanLinesTotalCents(converted.items),
    converted.receiptTotalCents,
    converted,
  )

describe('convertForeignRead', () => {
  it('gives the converted total to the cent, splitting a line only if it must', () => {
    // 12 × 3,50 лв. is 42,00 лв. = 21,47 €, but 12 × 1,79 € is 21,48 €.
    const converted = convertForeignRead(read([line(350, 12)]), BGN_PER_EUR)
    expect(converted.receiptTotalCents).toBe(2147)
    expect(
      converted.items.map((l) => [l.quantity, l.unitPriceCents, l.from]),
    ).toEqual([
      [11, 179, 0],
      [1, 178, 0],
    ])
    expect(converted.adjustedUnits).toBe(1)
  })

  it('moves a whole line before it splits one', () => {
    const converted = convertForeignRead(
      read([line(350, 12), line(350)]),
      BGN_PER_EUR,
    )
    expect(gapOf(converted)).toBe(0)
    expect(converted.items).toHaveLength(2)
  })

  it('always adds up when the paper does, within a cent a Unit', () => {
    let seed = 7
    const random = (max: number) => {
      seed = (seed * 48271) % 2147483647
      return seed % max
    }
    for (const perEur of [BGN_PER_EUR, 0.83538, 365.85, 19696.93]) {
      for (let run = 0; run < 200; run++) {
        const scale = Math.max(1, Math.round(perEur))
        const items = Array.from({ length: 1 + random(25) }, () =>
          line((20 + random(4000)) * scale, 1 + random(12)),
        )
        const total = scanLinesTotalCents(items)
        const converted = convertForeignRead(
          read(items, {
            discount: run % 3 === 0 ? random(Math.ceil(total / 4)) : 0,
            service: run % 2 === 0 ? random(Math.ceil(total / 8)) : 0,
          }),
          perEur,
        )
        // Extras round too: a bill of one or two Units may not hold it all.
        const units = items.reduce((sum, l) => sum + l.quantity, 0)
        if (units > 3) expect(gapOf(converted)).toBe(0)
        for (const got of converted.items) {
          expect(
            Math.abs(
              got.unitPriceCents - items[got.from].unitPriceCents / perEur,
            ),
          ).toBeLessThanOrEqual(1.5)
        }
      }
    }
  })

  it('a difference on the paper stays a difference, however small', () => {
    const off = (receiptTotal: number) =>
      gapOf(
        convertForeignRead(
          read([line(1000), line(500)], { receiptTotal }),
          BGN_PER_EUR,
        ),
      )
    expect(off(1700)).toBe(-102)
    expect(off(1501)).toBe(-1)
    expect(off(1499)).toBe(1)
  })

  it('without a printed total the lines keep their own sum', () => {
    const converted = convertForeignRead(
      read([line(350, 12)], { receiptTotal: undefined }),
      BGN_PER_EUR,
    )
    expect(converted.receiptTotalCents).toBeUndefined()
    expect(scanLinesTotalCents(converted.items)).toBe(2147)
  })

  it('a line never becomes free', () => {
    const converted = convertForeignRead(read([line(100), line(1)]), 365.85)
    expect(converted.items.every((l) => l.unitPriceCents >= 1)).toBe(true)
  })
})

describe('the currency and its rate', () => {
  it.each([
    [undefined, 'EUR'],
    ['', 'EUR'],
    ['eur', 'EUR'],
    ['€', 'EUR'],
    ['лв.', 'BGN'],
    ['GBP', 'GBP'],
    ['$', ''],
    ['XXX', ''],
  ])('%s is read as „%s“', (printed, code) => {
    expect(currencyFromScan(printed)).toBe(code)
  })

  const xml = `<Cube><Cube time='2026-12-28'>
    <Cube currency='USD' rate='1.0677'/><Cube currency='GBP' rate='0.83538'/>
  </Cube></Cube>`

  it('comes from the ECB list, the lev from the law', () => {
    const ecb = parseEcbRates(xml)
    expect(knownRate('GBP', ecb)).toEqual({
      currency: 'GBP',
      perEur: 0.83538,
      source: 'ecb',
      date: '2026-12-28',
    })
    expect(knownRate('BGN', null)).toMatchObject({
      perEur: 1.95583,
      source: 'fixed',
    })
    expect(knownRate('RSD', ecb)).toBeNull()
    expect(knownRate('', ecb)).toBeNull()
  })

  it('an answer that is not the list gives no rates', () => {
    expect(parseEcbRates('<html>Service unavailable</html>')).toBeNull()
    expect(parseEcbRates("<Cube time='2026-12-28'></Cube>")).toBeNull()
  })

  it('a typed rate is a plain positive number', () => {
    expect(parseRateInput('0,8354')).toBe(0.8354)
    expect(parseRateInput('19 696.93')).toBe(19696.93)
    for (const text of ['', '0', '-1', 'abc', '1,2,3']) {
      expect(parseRateInput(text)).toBeNull()
    }
  })
})

describe('relineAtRate', () => {
  interface Row {
    from?: number
    cents: number
    typed?: boolean
  }
  const converted: ConvertedLine[] = [
    { ...line(500), from: 0 },
    { ...line(300), from: 1 },
  ]
  const reline = (current: Row[], missing: 'leaveOut' | 'bringIn') =>
    relineAtRate<Row>({
      current,
      converted,
      fromOf: (row) => row.from,
      isTyped: (row) => row.typed === true,
      make: (l) => ({ from: l.from, cents: l.unitPriceCents }),
      missing,
    })

  it('reprices read lines and keeps what the Host typed', () => {
    expect(
      reline(
        [
          { from: 0, cents: 1 },
          { from: 1, cents: 2, typed: true },
          { cents: 9 },
        ],
        'leaveOut',
      ),
    ).toEqual([
      { from: 0, cents: 500 },
      { from: 1, cents: 2, typed: true },
      { cents: 9 },
    ])
  })

  it('brings in lines that waited for a rate, not ones taken out', () => {
    expect(reline([{ from: 0, cents: 1 }], 'leaveOut')).toHaveLength(1)
    expect(reline([], 'bringIn')).toHaveLength(2)
  })
})

it.each([
  [
    'BGN',
    1.95583,
    'На бележката: 23,50 лв. 1 € = 1,95583 лв. (фиксиран курс).',
  ],
  ['GBP', 0.8, 'На бележката: 23,50 GBP. 1 € = 0,8 GBP (въведен от теб).'],
])('ends each sentence about a %s receipt once', (currency, perEur, note) => {
  const rateSource = currency === 'BGN' ? 'fixed' : 'host'
  expect(
    receiptCurrencyNote({
      currency,
      perEur,
      rateSource,
      receiptTotal: 2350,
    }).replaceAll('\u00a0', ' '),
  ).toBe(note)
})
