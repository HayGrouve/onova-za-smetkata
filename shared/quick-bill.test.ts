import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import {
  QUICK_BILL_SEATS_MAX,
  QUICK_BILL_SEATS_MIN,
  QUICK_BILL_TTL_MS,
  addQuickBillLine,
  createQuickBill,
  isQuickBillExpired,
  isQuickBillUnderway,
  joinQuickBillUnit,
  leaveQuickBillUnit,
  parseQuickBill,
  quickBillReceipt,
  quickBillSeatLabel,
  releaseQuickBillUnit,
  removeQuickBillLine,
  renameQuickBillSeat,
  replaceQuickBillLines,
  replaceQuickBillWithForeign,
  setQuickBillExtra,
  setQuickBillLineForEveryone,
  setQuickBillRate,
  setQuickBillSeatCount,
  shareQuickBillUnit,
  splitQuickBillLeftovers,
  summarizeQuickBill,
  takeQuickBillUnit,
  updateQuickBillLine,
} from './quick-bill'
import type { QuickBill } from './quick-bill'

const NOW = Date.UTC(2026, 9, 5, 19, 30)

function billWith(
  lines: Array<{ name: string; unitPriceCents: number; quantity: number }>,
  seatCount = 3,
): QuickBill {
  return replaceQuickBillLines(createQuickBill({ now: NOW, seatCount }), {
    lines,
  })
}

function take(bill: QuickBill, lineIds: string[], seatId: string) {
  const result = takeQuickBillUnit(bill, lineIds, seatId)
  if (!result.ok) throw new Error(result.message)
  return result.bill
}

const seatIds = (bill: QuickBill) => bill.seats.map((seat) => seat.id)
const shareOf = (bill: QuickBill, seatId: string) =>
  summarizeQuickBill(bill).seats.find((seat) => seat.id === seatId)?.shareCents

describe('quick-bill', () => {
  it('enforces seat count bounds, labels/renames seats, and refuses dropping seats with claims', () => {
    const bill = createQuickBill({ now: NOW, seatCount: 3 })
    expect(bill.seats.map(quickBillSeatLabel)).toEqual([
      'Човек 1',
      'Човек 2',
      'Човек 3',
    ])
    expect(setQuickBillSeatCount(bill, 0).seats).toHaveLength(
      QUICK_BILL_SEATS_MIN,
    )
    expect(setQuickBillSeatCount(bill, 999).seats).toHaveLength(
      QUICK_BILL_SEATS_MAX,
    )
    const renamed = renameQuickBillSeat(bill, seatIds(bill)[0], '  Иван ')
    expect(quickBillSeatLabel(renamed.seats[0])).toBe('Иван')
    expect(
      quickBillSeatLabel(
        renameQuickBillSeat(renamed, seatIds(bill)[0], ' ').seats[0],
      ),
    ).toBe('Човек 1')

    const withBeer = billWith([
      { name: 'Бира', unitPriceCents: 300, quantity: 2 },
    ])
    const taken = take(
      withBeer,
      [withBeer.lines[0].id],
      seatIds(withBeer).at(-1)!,
    )
    expect(setQuickBillSeatCount(taken, 2).seats).toHaveLength(3)
  })

  it('claims, releases, shares, joins, and leaves Units and trims claims when line quantity shrinks', () => {
    const bill = billWith([
      { name: 'Бира', unitPriceCents: 300, quantity: 2 },
      { name: 'бира ', unitPriceCents: 300, quantity: 1 },
      { name: 'Вино', unitPriceCents: 2000, quantity: 1 },
    ])
    const [a, b, c] = seatIds(bill)
    const [beerGroup] = quickBillReceipt(bill).lines
    const taken = take(
      take(take(bill, beerGroup.itemIds, a), beerGroup.itemIds, b),
      beerGroup.itemIds,
      c,
    )
    expect(takeQuickBillUnit(taken, beerGroup.itemIds, a).ok).toBe(false)
    expect(
      updateQuickBillLine(taken, bill.lines[0].id, {
        quantity: 1,
      }).claims.filter((cl) => cl.itemId === bill.lines[0].id),
    ).toHaveLength(1)
    const released = releaseQuickBillUnit(taken, beerGroup.itemIds, a)
    expect(released.ok && shareOf(released.bill, a)).toBe(0)

    const wineId = bill.lines[2].id
    const shared = shareQuickBillUnit(bill, [wineId], a, [b])
    if (!shared.ok) throw new Error(shared.message)
    const joined = joinQuickBillUnit(
      shared.bill,
      { itemId: wineId, unitIndex: 0 },
      c,
    )
    expect([a, b, c].map((id) => shareOf(joined, id))).toEqual([667, 667, 666])
    const left = leaveQuickBillUnit(joined, { itemId: wineId, unitIndex: 0 }, a)
    expect([a, b, c].map((id) => shareOf(left, id))).toEqual([0, 1000, 1000])
  })

  it('splits „За всички“ lines across all seats (including added ones) and hides them from claiming', () => {
    const bread = billWith(
      [{ name: 'Хляб', unitPriceCents: 300, quantity: 1 }],
      3,
    )
    const everyone = setQuickBillLineForEveryone(bread, bread.lines[0].id, true)
    expect(quickBillReceipt(everyone).lines).toEqual([])
    const grown = setQuickBillSeatCount(everyone, 4)
    expect(seatIds(grown).map((id) => shareOf(grown, id))).toEqual([
      75, 75, 75, 75,
    ])
  })

  it('summarizes discount, service charge, tip, cash rounding, and receipt mismatch', () => {
    let bill = replaceQuickBillLines(
      createQuickBill({ now: NOW, seatCount: 2 }),
      {
        lines: [
          { name: 'Стек', unitPriceCents: 3000, quantity: 1 },
          { name: 'Салата', unitPriceCents: 1000, quantity: 1 },
        ],
        receiptTotalCents: 3800,
        discountCents: 400,
        serviceCents: 200,
      },
    )
    const [a, b] = seatIds(bill)
    expect(isQuickBillUnderway(bill)).toBe(false)
    bill = take(bill, [bill.lines[0].id], a)
    expect(isQuickBillUnderway(bill)).toBe(true)

    const both = take(bill, [bill.lines[1].id], b)
    const summary = summarizeQuickBill({ ...both, tipPercent: 10 })
    expect(summary.receiptMismatch).toBeNull()
    expect(summary.extras.tipCents).toBe(360)
    expect(summary.totalCents).toBe(4160)
    expect(summary.seats.map((seat) => seat.shareCents)).toEqual([3120, 1040])

    const rounded = summarizeQuickBill({
      ...both,
      tipPercent: 10,
      roundForCash: true,
    })
    expect(rounded.seats.map((seat) => seat.amountCents)).toEqual([3100, 1050])

    const short = updateQuickBillLine(both, both.lines[1].id, {
      unitPriceCents: 500,
    })
    expect(summarizeQuickBill(short).receiptMismatch).toEqual({
      billCents: 3300,
      receiptCents: 3800,
    })
  })

  it('expires stale quick bills and round-trips current and legacy JSON safely', () => {
    const bill = take(
      billWith([{ name: 'Бира', unitPriceCents: 300, quantity: 2 }]),
      ['l1'],
      's1',
    )
    expect(isQuickBillExpired(bill, NOW + QUICK_BILL_TTL_MS - 1)).toBe(false)
    expect(isQuickBillExpired(bill, NOW + QUICK_BILL_TTL_MS + 1)).toBe(true)
    expect(parseQuickBill(JSON.parse(JSON.stringify(bill)))).toEqual(bill)
    expect(parseQuickBill({ version: 0 })).toBeNull()
    const legacy: Record<string, unknown> = { ...bill }
    delete legacy.discountCents
    delete legacy.serviceCents
    expect(parseQuickBill(JSON.parse(JSON.stringify(legacy)))).not.toBeNull()
  })

  it('converts foreign receipts with or without an initial rate and keeps Host edits on rate change', () => {
    const pound = (perEur: number) => ({
      currency: 'GBP',
      perEur,
      source: 'host' as const,
    })
    const read = {
      currency: 'GBP',
      items: [
        { name: 'Fish', unitPriceCents: 800, quantity: 2 },
        { name: 'Beer', unitPriceCents: 400, quantity: 1 },
      ].map((l) => ({ ...l, confidence: 'high' as const })),
      receiptTotal: 2200,
      discount: 0,
      service: 200,
    }
    const linesOf = (b: QuickBill) =>
      b.lines.map((l) => [l.name, l.unitPriceCents, l.quantity])

    const waiting = replaceQuickBillWithForeign(createQuickBill({ now: NOW }), {
      read,
    })
    expect(waiting.lines).toEqual([])
    expect(linesOf(setQuickBillRate(waiting, pound(0.5)))).toEqual([
      ['Fish', 1600, 2],
      ['Beer', 800, 1],
    ])

    let bill = replaceQuickBillWithForeign(createQuickBill({ now: NOW }), {
      read: { ...read, perEur: 0.8, rateSource: 'ecb', rateDate: '2026-12-28' },
    })
    expect(parseQuickBill(JSON.parse(JSON.stringify(bill)))).toEqual(bill)
    const [fish, beer] = bill.lines
    bill = setQuickBillLineForEveryone(bill, fish.id, true)
    bill = updateQuickBillLine(bill, beer.id, { unitPriceCents: 777 })
    bill = addQuickBillLine(bill, {
      name: 'Хляб',
      unitPriceCents: 100,
      quantity: 1,
    })
    bill = setQuickBillExtra(bill, 'service', 0)
    const corrected = setQuickBillRate(bill, pound(0.5))
    expect(linesOf(corrected)).toEqual([
      ['Fish', 1600, 2],
      ['Beer', 777, 1],
      ['Хляб', 100, 1],
    ])
    expect(corrected.lines[0].forEveryone).toBe(true)
    expect(corrected.serviceCents).toBe(0)
    expect(
      linesOf(
        setQuickBillRate(removeQuickBillLine(corrected, fish.id), pound(1)),
      ),
    ).toEqual([
      ['Beer', 777, 1],
      ['Хляб', 100, 1],
    ])
  })

  it('converts an euro-read quick bill on demand and clears foreign metadata on a new euro scan', () => {
    const euro = replaceQuickBillLines(createQuickBill({ now: NOW }), {
      lines: [{ name: 'Fish', unitPriceCents: 800, quantity: 2 }],
      receiptTotalCents: 1600,
    })
    const named = setQuickBillRate(euro, {
      currency: 'GBP',
      perEur: 0.8,
      source: 'host',
    })
    expect(
      named.lines.map((l) => [l.name, l.unitPriceCents, l.quantity]),
    ).toEqual([['Fish', 1000, 2]])
    expect(replaceQuickBillLines(named, { lines: [] }).foreign).toBeUndefined()
  })

  it('accounts for every cent across claims, for-everyone, leftovers, and tip (fast-check)', () => {
    const lineArb = fc.record({
      unitPriceCents: fc.integer({ min: 1, max: 20_000 }),
      quantity: fc.integer({ min: 1, max: 5 }),
      forEveryone: fc.boolean(),
    })
    fc.assert(
      fc.property(
        fc.array(lineArb, { minLength: 1, maxLength: 6 }),
        fc.integer({ min: QUICK_BILL_SEATS_MIN, max: 8 }),
        fc.constantFrom(0, 10, 15, 20),
        fc.array(fc.nat(), { maxLength: 30 }),
        (lines, seatCount, tipPercent, picks) => {
          let bill = replaceQuickBillLines(
            createQuickBill({ now: NOW, seatCount }),
            {
              lines: lines.map((line, index) => ({
                name: `Ред ${index}`,
                unitPriceCents: line.unitPriceCents,
                quantity: line.quantity,
              })),
            },
          )
          bill = { ...bill, tipPercent }
          lines.forEach((line, index) => {
            if (line.forEveryone) {
              bill = setQuickBillLineForEveryone(
                bill,
                bill.lines[index].id,
                true,
              )
            }
          })
          const groups = quickBillReceipt(bill).lines
          for (const pick of picks) {
            if (groups.length === 0) break
            const group = groups[pick % groups.length]
            const seat = bill.seats[pick % bill.seats.length]
            const result = takeQuickBillUnit(bill, group.itemIds, seat.id)
            if (result.ok) bill = result.bill
          }

          const summary = summarizeQuickBill(bill)
          const shares = summary.seats.reduce(
            (sum, seat) => sum + seat.shareCents,
            0,
          )
          expect(shares + summary.unassignedWithExtrasCents).toBe(
            summary.totalCents,
          )
          const evened = summarizeQuickBill(splitQuickBillLeftovers(bill))
          expect(evened.unassignedCents).toBe(0)
          expect(
            evened.seats.reduce((sum, seat) => sum + seat.shareCents, 0),
          ).toBe(evened.totalCents)
        },
      ),
    )
  })

  it('tip, discount, service charge, leftovers, and rounding commute in any order (fast-check)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            unitPriceCents: fc.integer({ min: 1, max: 9_000 }),
            quantity: fc.integer({ min: 1, max: 4 }),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        fc.integer({ min: QUICK_BILL_SEATS_MIN, max: 7 }),
        fc.array(fc.nat(), { maxLength: 12 }),
        fc.integer({ min: 0, max: 40_000 }),
        fc.integer({ min: 0, max: 3_000 }),
        fc.constantFrom(0 as const, 10 as const, 15 as const, 20 as const),
        fc.shuffledSubarray([0, 1, 2, 3, 4], { minLength: 5, maxLength: 5 }),
        (lines, seatCount, picks, discount, service, tipPercent, order) => {
          let bill = replaceQuickBillLines(
            createQuickBill({ now: NOW, seatCount }),
            { lines: lines.map((line, i) => ({ name: `Ред ${i}`, ...line })) },
          )
          for (const pick of picks) {
            const result = takeQuickBillUnit(
              bill,
              [bill.lines[pick % bill.lines.length].id],
              bill.seats[pick % seatCount].id,
            )
            if (result.ok) bill = result.bill
          }
          const steps: Array<(b: QuickBill) => QuickBill> = [
            (b) => ({ ...b, tipPercent }),
            (b) => setQuickBillExtra(b, 'discount', discount),
            (b) => setQuickBillExtra(b, 'service', service),
            splitQuickBillLeftovers,
            (b) => ({ ...b, roundForCash: true }),
          ]
          const run = (indexes: number[]) =>
            summarizeQuickBill(indexes.reduce((b, i) => steps[i](b), bill))
          const summary = run(order)
          expect(summary).toEqual(run([0, 1, 2, 3, 4]))
          expect(summary.totalCents).toBeGreaterThanOrEqual(0)
          expect(
            summary.seats.reduce((sum, seat) => sum + seat.shareCents, 0),
          ).toBe(summary.totalCents)
        },
      ),
    )
  })
})
