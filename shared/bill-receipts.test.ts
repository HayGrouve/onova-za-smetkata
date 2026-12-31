import type { ReceiptState } from './bill-receipts'
import { describe, expect, it } from 'vitest'
import {
  MAX_RECEIPTS_PER_BILL,
  chooseReceiptScanStart,
  importModeForUnrequestedScan,
  nextReceiptToScan,
  planReceiptUploads,
  receiptLinesGapCents,
  receiptPosition,
  receiptsCheckTotal,
  receiptsGapCents,
  sameReceiptAlreadyAdded,
  scanningReceiptId,
  shortReceipts,
} from './bill-receipts'

const unread = (id: string) => ({ _id: id })
const imported = (id: string, receiptTotalCents?: number) => ({
  _id: id,
  importedAt: 1,
  ...(receiptTotalCents !== undefined ? { receiptTotalCents } : {}),
})

describe('bill-receipts', () => {
  it('nextReceiptToScan picks the oldest unread photo and skips dismissed ones', () => {
    expect(nextReceiptToScan([])).toBeNull()
    expect(nextReceiptToScan([imported('a'), imported('b')])).toBeNull()
    const first = nextReceiptToScan([unread('a'), unread('b')])
    expect(first).toEqual({ receipt: unread('a'), othersImported: false })
    const afterDismissed = nextReceiptToScan<ReceiptState>([
      imported('a'),
      { _id: 'b', dismissedAt: 1 },
      unread('c'),
    ])
    expect(afterDismissed).toEqual({
      receipt: unread('c'),
      othersImported: true,
    })
  })

  it('chooseReceiptScanStart picks add, ask, or replaceReceipt with confirmation when assigned', () => {
    expect(
      chooseReceiptScanStart({
        receipt: unread('a'),
        receipts: [unread('a')],
        lines: [],
        assignments: [],
      }),
    ).toEqual({ mode: 'add' })

    expect(
      chooseReceiptScanStart({
        receipt: unread('a'),
        receipts: [unread('a')],
        lines: [{ _id: 'typed' }],
        assignments: [],
      }),
    ).toEqual({ mode: 'ask' })

    expect(
      chooseReceiptScanStart({
        receipt: unread('b'),
        receipts: [imported('a'), unread('b')],
        lines: [{ _id: 'l1', receiptId: 'a' }],
        assignments: [{ itemId: 'l1' }],
      }),
    ).toEqual({ mode: 'add' })

    expect(
      chooseReceiptScanStart({
        receipt: imported('a'),
        receipts: [imported('a'), imported('b')],
        lines: [
          { _id: 'l1', receiptId: 'a' },
          { _id: 'l2', receiptId: 'b' },
        ],
        assignments: [{ itemId: 'l2' }],
      }),
    ).toEqual({ mode: 'replaceReceipt', confirm: false })

    expect(
      chooseReceiptScanStart({
        receipt: imported('a'),
        receipts: [imported('a')],
        lines: [{ _id: 'l1', receiptId: 'a' }, { _id: 'typed' }],
        assignments: [{ itemId: 'l1' }],
      }),
    ).toEqual({ mode: 'replaceReceipt', confirm: true })

    // Legacy imported photo with untracked lines asks instead of duplicating
    expect(
      chooseReceiptScanStart({
        receipt: imported('a'),
        receipts: [imported('a'), imported('b')],
        lines: [{ _id: 'old' }, { _id: 'l2', receiptId: 'b' }],
        assignments: [],
      }),
    ).toEqual({ mode: 'ask' })
  })

  it('plans uploads within cap and tracks scanning receipt, position, and unrequested mode', () => {
    expect(planReceiptUploads(3, 2)).toEqual({ upload: 3, overflow: 0 })
    expect(planReceiptUploads(5, MAX_RECEIPTS_PER_BILL - 2)).toEqual({
      upload: 2,
      overflow: 3,
    })
    expect(planReceiptUploads(1, MAX_RECEIPTS_PER_BILL)).toEqual({
      upload: 0,
      overflow: 1,
    })

    expect(
      scanningReceiptId({
        isScanning: false,
        requestedReceiptId: 'a',
        latestScan: { status: 'processing', receiptId: 'a' },
      }),
    ).toBeNull()
    expect(
      scanningReceiptId({
        isScanning: true,
        requestedReceiptId: 'b',
        latestScan: { status: 'done', receiptId: 'a' },
      }),
    ).toBe('b')
    expect(
      scanningReceiptId({
        isScanning: true,
        requestedReceiptId: null,
        latestScan: { status: 'processing', receiptId: 'a' },
      }),
    ).toBe('a')
    expect(
      scanningReceiptId({
        isScanning: true,
        requestedReceiptId: null,
        latestScan: { status: 'failed', receiptId: 'a' },
      }),
    ).toBeNull()

    expect(
      receiptPosition([unread('a'), unread('b'), unread('c')], 'b'),
    ).toEqual({ number: 2, count: 3 })
    expect(receiptPosition([unread('a')], 'z')).toBeNull()

    expect(importModeForUnrequestedScan([imported('a')], 'a')).toBe(
      'replaceReceipt',
    )
    expect(importModeForUnrequestedScan([unread('a')], 'a')).toBe('add')
  })

  it('receiptsCheckTotal sums imported totals unless mixed with untracked lines or missing totals', () => {
    expect(
      receiptsCheckTotal(
        [imported('a', 1250), unread('b'), imported('c', 800)],
        [],
      ),
    ).toEqual({ totalCents: 2050, receiptCount: 2 })
    expect(receiptsCheckTotal([imported('a', 800)], [{}, {}])).toEqual({
      totalCents: 800,
      receiptCount: 1,
    })
    expect(
      receiptsCheckTotal(
        [imported('b', 800)],
        [{ receiptId: 'b' }, { receiptId: undefined }],
      ),
    ).toBeNull()
    expect(
      receiptsCheckTotal([imported('a', 1250), imported('b')], []),
    ).toBeNull()
    expect(receiptsCheckTotal([imported('a', 0)], [])).toBeNull()
  })

  it('receiptLinesGapCents and shortReceipts detect shortfalls and pause when a typed line exists', () => {
    const lines = [
      { receiptId: 'a', unitPriceCents: 700, quantity: 1 },
      { receiptId: 'b', unitPriceCents: 500, quantity: 1 },
      { receiptId: 'c', unitPriceCents: 900, quantity: 1 },
    ]
    const list: ReceiptState[] = [
      imported('a', 1500),
      imported('b', 500),
      imported('c', 1200),
    ]

    expect(receiptLinesGapCents(list[0], list, lines, {})).toBe(-800)
    expect(receiptLinesGapCents(list[1], list, lines, {})).toBe(0)
    expect(shortReceipts(list, lines, {})).toEqual([
      { receiptId: 'a', missingCents: 800 },
      { receiptId: 'c', missingCents: 300 },
    ])

    const withTyped = [...lines, { unitPriceCents: 800, quantity: 1 }]
    expect(receiptLinesGapCents(list[0], list, withTyped, {})).toBeNull()
    expect(shortReceipts(list, withTyped, {})).toEqual([])
    const skipped: ReceiptState[] = [
      unread('a'),
      imported('b', 400),
      imported('c'),
    ]
    expect(shortReceipts(skipped, lines, {})).toEqual([])
  })

  it('reconciles receipt and typed discounts and service charges against printed totals', () => {
    const lines = [
      { receiptId: 'a', unitPriceCents: 1000, quantity: 1 },
      { receiptId: 'b', unitPriceCents: 2000, quantity: 1 },
    ]
    const a = { ...imported('a', 900), discountCents: 100 }
    const b = { ...imported('b', 2200), serviceCents: 200 }
    const extras = { discountCents: 100, serviceCents: 200 }

    expect(receiptsGapCents([a, b], lines, extras)).toBe(0)
    expect(receiptsGapCents([a, b], lines, {})).toBe(-100)
    const cut = [lines[0], { ...lines[1], unitPriceCents: 1500 }]
    expect(receiptLinesGapCents(a, [a, b], cut, extras)).toBe(0)
    expect(receiptLinesGapCents(b, [a, b], cut, extras)).toBe(-500)

    // Typed discount on single or multiple receipts
    const one = imported('a', 900)
    expect(
      receiptLinesGapCents(one, [one], [lines[0]], { discountCents: 100 }),
    ).toBe(0)
    expect(
      receiptLinesGapCents(one, [one, imported('b', 2000)], lines, {
        discountCents: 100,
      }),
    ).toBe(0)
  })

  it('sameReceiptAlreadyAdded matches by total and 80% line-cost overlap for >=3 lines only', () => {
    const five = [100, 200, 300, 400, 500].map((cents, i) => ({
      receiptId: 'a',
      name: `ред ${i}`,
      unitPriceCents: cents,
      quantity: 1,
    }))
    const readOf = (prices: number[]) =>
      prices.map((cents) => ({ unitPriceCents: cents, quantity: 1 }))

    const receipts1500: ReceiptState[] = [imported('a', 1500), unread('b')]
    const receipts300: ReceiptState[] = [imported('a', 300), unread('b')]

    // 4 of 5 lines match (80%), ignoring names, and 2×100 matches 200
    expect(
      sameReceiptAlreadyAdded(
        {
          receiptId: 'b',
          receiptTotalCents: 1500,
          items: [
            { unitPriceCents: 100, quantity: 1 },
            { unitPriceCents: 100, quantity: 2 },
            ...readOf([300, 400, 990]),
          ],
        },
        receipts1500,
        five,
      ),
    ).toBe('a')

    // Only 3 of 5 match, or different total, or <3 lines, or self
    expect(
      sameReceiptAlreadyAdded(
        {
          receiptId: 'b',
          receiptTotalCents: 1500,
          items: readOf([100, 200, 300, 880, 990]),
        },
        receipts1500,
        five,
      ),
    ).toBeNull()
    expect(
      sameReceiptAlreadyAdded(
        {
          receiptId: 'b',
          receiptTotalCents: 1400,
          items: readOf([100, 200, 300, 400, 500]),
        },
        receipts1500,
        five,
      ),
    ).toBeNull()
    expect(
      sameReceiptAlreadyAdded(
        { receiptId: 'b', receiptTotalCents: 300, items: readOf([100, 200]) },
        receipts300,
        five.slice(0, 2),
      ),
    ).toBeNull()
    expect(
      sameReceiptAlreadyAdded(
        {
          receiptId: 'a',
          receiptTotalCents: 1500,
          items: readOf([100, 200, 300, 400, 500]),
        },
        [imported('a', 1500)],
        five,
      ),
    ).toBeNull()
  })
})
