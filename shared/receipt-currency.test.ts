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

describe('receipt-currency', () => {
  it('convertForeignRead settles to the cent, moving whole lines before splitting', () => {
    const split = convertForeignRead(read([line(350, 12)]), BGN_PER_EUR)
    expect(split.receiptTotalCents).toBe(2147)
    expect(
      split.items.map((l) => [l.quantity, l.unitPriceCents, l.from]),
    ).toEqual([
      [11, 179, 0],
      [1, 178, 0],
    ])
    expect(split.adjustedUnits).toBe(1)

    const whole = convertForeignRead(
      read([line(350, 12), line(350)]),
      BGN_PER_EUR,
    )
    expect(gapOf(whole)).toBe(0)
    expect(whole.items).toHaveLength(2)
  })

  it('preserves paper gaps, handles missing totals, and never rounds a line down to zero', () => {
    expect(
      gapOf(
        convertForeignRead(
          read([line(1000), line(500)], { receiptTotal: 1501 }),
          BGN_PER_EUR,
        ),
      ),
    ).toBe(-1)
    const noTotal = convertForeignRead(
      read([line(350, 12)], { receiptTotal: undefined }),
      BGN_PER_EUR,
    )
    expect(noTotal.receiptTotalCents).toBeUndefined()
    expect(scanLinesTotalCents(noTotal.items)).toBe(2147)
    expect(
      convertForeignRead(read([line(100), line(1)]), 365.85).items.every(
        (l) => l.unitPriceCents >= 1,
      ),
    ).toBe(true)
  })

  it('always sums to the converted total within a cent per Unit across exchange rates', () => {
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

  it('normalizes scanned currency tokens and rejects ambiguous symbols', () => {
    for (const [printed, code] of [
      [undefined, 'EUR'],
      ['eur', 'EUR'],
      ['€', 'EUR'],
      ['лв.', 'BGN'],
      ['GBP', 'GBP'],
      ['$', ''],
      ['XXX', ''],
    ] as const) {
      expect(currencyFromScan(printed)).toBe(code)
    }
  })

  it('parses ECB XML, resolves fixed BGN and ECB rates, and validates typed rates', () => {
    const xml = `<Cube><Cube time='2026-12-28'>
      <Cube currency='USD' rate='1.0677'/><Cube currency='GBP' rate='0.83538'/>
    </Cube></Cube>`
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
    expect(parseEcbRates('<html>Service unavailable</html>')).toBeNull()

    expect(parseRateInput('0,8354')).toBe(0.8354)
    expect(parseRateInput('19 696.93')).toBe(19696.93)
    for (const bad of ['', '0', '-1', 'abc', '1,2,3']) {
      expect(parseRateInput(bad)).toBeNull()
    }
  })

  it('relineAtRate reprices read lines, keeps Host edits, and formats currency note', () => {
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
    expect(reline([{ from: 0, cents: 1 }], 'leaveOut')).toHaveLength(1)
    expect(reline([], 'bringIn')).toHaveLength(2)

    expect(
      receiptCurrencyNote({
        currency: 'BGN',
        perEur: 1.95583,
        rateSource: 'fixed',
        receiptTotal: 2350,
      }).replaceAll('\u00a0', ' '),
    ).toBe('На бележката: 23,50 лв. 1 € = 1,95583 лв. (фиксиран курс).')
  })
})
