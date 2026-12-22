import type { ReceiptState } from './bill-receipts'
import { describe, expect, it } from 'vitest'
import {
  MAX_RECEIPTS_PER_BILL,
  chooseReceiptScanStart,
  importModeForUnrequestedScan,
  nextReceiptToScan,
  planReceiptUploads,
  receiptPosition,
  receiptLinesGapCents,
  receiptsGapCents,
  receiptsCheckTotal,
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

describe('nextReceiptToScan', () => {
  it('is nothing when the bill holds no receipt', () => {
    expect(nextReceiptToScan([])).toBeNull()
  })

  it('picks the oldest receipt not imported yet', () => {
    const next = nextReceiptToScan([imported('a'), unread('b'), unread('c')])
    expect(next?.receipt._id).toBe('b')
    expect(next?.othersImported).toBe(true)
  })

  it('says no other receipt is imported when none is', () => {
    const next = nextReceiptToScan([unread('a'), unread('b')])
    expect(next?.receipt._id).toBe('a')
    expect(next?.othersImported).toBe(false)
  })

  it('is nothing once every receipt is imported', () => {
    expect(nextReceiptToScan([imported('a'), imported('b')])).toBeNull()
  })

  it('passes over a photo whose read the Host turned down', () => {
    const dismissed = { _id: 'b', dismissedAt: 1 }
    expect(
      nextReceiptToScan([imported('a'), dismissed, unread('c')])?.receipt._id,
    ).toBe('c')
    expect(nextReceiptToScan([imported('a'), dismissed])).toBeNull()
  })
})

describe('chooseReceiptScanStart', () => {
  it('adds straight away to a bill with no lines', () => {
    expect(
      chooseReceiptScanStart({
        receipt: unread('a'),
        receipts: [unread('a')],
        lines: [],
        assignments: [],
      }),
    ).toEqual({ mode: 'add' })
  })

  it('asks add or replace when lines exist and no receipt is imported yet', () => {
    expect(
      chooseReceiptScanStart({
        receipt: unread('a'),
        receipts: [unread('a')],
        lines: [{ _id: 'typed' }],
        assignments: [],
      }),
    ).toEqual({ mode: 'ask' })
  })

  it('adds a further receipt without asking once another is imported', () => {
    expect(
      chooseReceiptScanStart({
        receipt: unread('b'),
        receipts: [imported('a'), unread('b')],
        lines: [{ _id: 'l1', receiptId: 'a' }],
        assignments: [{ itemId: 'l1' }],
      }),
    ).toEqual({ mode: 'add' })
  })

  it('replaces only that receipt’s lines when it is scanned again', () => {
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
  })

  it('confirms first when that receipt’s lines are assigned', () => {
    expect(
      chooseReceiptScanStart({
        receipt: imported('a'),
        receipts: [imported('a')],
        lines: [{ _id: 'l1', receiptId: 'a' }, { _id: 'typed' }],
        assignments: [{ itemId: 'l1' }],
      }),
    ).toEqual({ mode: 'replaceReceipt', confirm: true })
  })

  it('asks add or replace for an imported receipt no line remembers', () => {
    // A photo moved over from before receipts were tracked per line.
    expect(
      chooseReceiptScanStart({
        receipt: imported('a'),
        receipts: [imported('a')],
        lines: [{ _id: 'old' }],
        assignments: [],
      }),
    ).toEqual({ mode: 'ask' })
  })

  it('asks for a moved-over receipt even once another receipt’s lines are tracked', () => {
    // Replacing would find none of its lines and add them a second time.
    expect(
      chooseReceiptScanStart({
        receipt: imported('a'),
        receipts: [imported('a'), imported('b')],
        lines: [{ _id: 'old' }, { _id: 'l2', receiptId: 'b' }],
        assignments: [],
      }),
    ).toEqual({ mode: 'ask' })
  })

  it('replaces the receipt’s lines when the Host removed all of them by hand', () => {
    expect(
      chooseReceiptScanStart({
        receipt: imported('a'),
        receipts: [imported('a'), imported('b')],
        lines: [{ _id: 'l2', receiptId: 'b' }],
        assignments: [],
      }),
    ).toEqual({ mode: 'replaceReceipt', confirm: false })
  })
})

describe('receiptsCheckTotal', () => {
  it('is nothing when lines from a receipt sit beside lines from none', () => {
    // E.g. a removed receipt photo left its lines: they no longer have a total.
    expect(
      receiptsCheckTotal(
        [imported('b', 800)],
        [{ receiptId: 'b' }, { receiptId: undefined }],
      ),
    ).toBeNull()
  })

  it('checks lines that all came from receipts', () => {
    expect(
      receiptsCheckTotal([imported('b', 800)], [{ receiptId: 'b' }]),
    ).toEqual({ totalCents: 800, receiptCount: 1 })
  })

  it('checks a bill whose lines remember no receipt (from before)', () => {
    expect(receiptsCheckTotal([imported('a', 800)], [{}, {}])).toEqual({
      totalCents: 800,
      receiptCount: 1,
    })
  })

  it('is nothing before any receipt is imported', () => {
    expect(receiptsCheckTotal([unread('a')], [])).toBeNull()
  })

  it('sums the printed totals of the imported receipts', () => {
    expect(
      receiptsCheckTotal(
        [imported('a', 1250), unread('b'), imported('c', 800)],
        [],
      ),
    ).toEqual({ totalCents: 2050, receiptCount: 2 })
  })

  it('is nothing when an imported receipt has no printed total', () => {
    expect(
      receiptsCheckTotal([imported('a', 1250), imported('b')], []),
    ).toBeNull()
  })

  it('is nothing when the totals add up to zero', () => {
    expect(receiptsCheckTotal([imported('a', 0)], [])).toBeNull()
  })
})

describe('planReceiptUploads', () => {
  it('uploads every picked photo that fits', () => {
    expect(planReceiptUploads(3, 2)).toEqual({ upload: 3, overflow: 0 })
  })

  it('uploads up to the cap and counts the rest', () => {
    expect(planReceiptUploads(5, MAX_RECEIPTS_PER_BILL - 2)).toEqual({
      upload: 2,
      overflow: 3,
    })
  })

  it('uploads nothing to a full bill', () => {
    expect(planReceiptUploads(1, MAX_RECEIPTS_PER_BILL)).toEqual({
      upload: 0,
      overflow: 1,
    })
  })
})

describe('scanningReceiptId', () => {
  it('is nothing while no scan runs', () => {
    expect(
      scanningReceiptId({
        isScanning: false,
        requestedReceiptId: 'a',
        latestScan: { status: 'done', receiptId: 'a' },
      }),
    ).toBeNull()
  })

  it('prefers the receipt this phone asked to read', () => {
    expect(
      scanningReceiptId({
        isScanning: true,
        requestedReceiptId: 'b',
        latestScan: { status: 'done', receiptId: 'a' },
      }),
    ).toBe('b')
  })

  it('falls back to the receipt of the scan in flight', () => {
    expect(
      scanningReceiptId({
        isScanning: true,
        requestedReceiptId: null,
        latestScan: { status: 'processing', receiptId: 'a' },
      }),
    ).toBe('a')
  })

  it('ignores a finished scan’s receipt', () => {
    expect(
      scanningReceiptId({
        isScanning: true,
        requestedReceiptId: null,
        latestScan: { status: 'failed', receiptId: 'a' },
      }),
    ).toBeNull()
  })
})

describe('receiptPosition', () => {
  it('numbers receipts from one, oldest first', () => {
    expect(
      receiptPosition([unread('a'), unread('b'), unread('c')], 'b'),
    ).toEqual({ number: 2, count: 3 })
  })

  it('is nothing for a receipt not on the bill', () => {
    expect(receiptPosition([unread('a')], 'z')).toBeNull()
    expect(receiptPosition([unread('a')], undefined)).toBeNull()
  })
})

describe('importModeForUnrequestedScan', () => {
  it('replaces the lines of a receipt already imported', () => {
    expect(importModeForUnrequestedScan([imported('a')], 'a')).toBe(
      'replaceReceipt',
    )
  })

  it('adds the lines of a receipt not imported yet', () => {
    expect(importModeForUnrequestedScan([unread('a')], 'a')).toBe('add')
    expect(importModeForUnrequestedScan([], undefined)).toBe('add')
  })
})

describe('receiptLinesGapCents', () => {
  const gap = (
    receipt: ReceiptState,
    on: Parameters<typeof receiptLinesGapCents>[2],
  ) => receiptLinesGapCents(receipt, [receipt, imported('b', 999)], on, {})
  const lines = [
    { receiptId: 'a', unitPriceCents: 700, quantity: 1 },
    { receiptId: 'a', unitPriceCents: 300, quantity: 2 },
    { receiptId: 'b', unitPriceCents: 999, quantity: 1 },
  ]

  it("is how far a receipt's own lines miss its printed total", () => {
    expect(gap(imported('a', 1800), lines)).toBe(-500)
    expect(gap(imported('a', 1300), lines)).toBe(0)
  })

  it('is null while a line typed by hand belongs to no receipt (it may be the missing one)', () => {
    const typed = [...lines, { unitPriceCents: 500, quantity: 1 }]
    expect(gap(imported('a', 1800), typed)).toBeNull()
  })

  it('is null for a receipt not imported or with no printed total', () => {
    expect(gap(unread('a'), lines)).toBeNull()
    expect(gap(imported('a'), lines)).toBeNull()
  })
})

describe('receipts that print a discount or a service charge', () => {
  const lines = [
    { receiptId: 'a', unitPriceCents: 1000, quantity: 1 },
    { receiptId: 'b', unitPriceCents: 2000, quantity: 1 },
  ]
  const a = { ...imported('a', 900), discountCents: 100 }
  const b = { ...imported('b', 2200), serviceCents: 200 }

  it('counts them against the printed totals, together and per receipt', () => {
    const extras = { discountCents: 100, serviceCents: 200 }
    expect(receiptsGapCents([a, b], lines, extras)).toBe(0)
    expect(receiptsGapCents([a, b], lines, {})).toBe(-100)
    // A line of b is deleted: only b is short, by what its own numbers say.
    const cut = [lines[0], { ...lines[1], unitPriceCents: 1500 }]
    expect(receiptLinesGapCents(a, [a, b], cut, extras)).toBe(0)
    expect(receiptLinesGapCents(b, [a, b], cut, extras)).toBe(-500)
  })

  it('takes the Host’s typed amount: on the one receipt there is, and wherever the whole bill adds up', () => {
    const one = imported('a', 900)
    const own = [lines[0]]
    expect(receiptLinesGapCents(one, [one], own, {})).toBe(100)
    expect(receiptLinesGapCents(one, [one], own, { discountCents: 100 })).toBe(
      0,
    )
    // Two receipts and a typed 1,00 €: nobody knows whose, the sum is right.
    const both = [one, imported('b', 2000)]
    expect(receiptLinesGapCents(one, both, lines, { discountCents: 100 })).toBe(
      0,
    )
  })
})

describe('shortReceipts', () => {
  const lines = [
    { receiptId: 'a', unitPriceCents: 700, quantity: 1 },
    { receiptId: 'b', unitPriceCents: 500, quantity: 1 },
    { receiptId: 'c', unitPriceCents: 900, quantity: 1 },
  ]

  it('lists each imported receipt whose own lines miss its total, with how much', () => {
    expect(
      shortReceipts(
        [imported('a', 1500), imported('b', 500), imported('c', 1200)],
        lines,
        {},
      ),
    ).toEqual([
      { receiptId: 'a', missingCents: 800 },
      { receiptId: 'c', missingCents: 300 },
    ])
  })

  it('lists none while a line belongs to no receipt, as the totals check does', () => {
    // Receipt a is 8,00 € short; „Хляб 8,00“ typed from the list may be it.
    const typed = [...lines, { unitPriceCents: 800, quantity: 1 }]
    expect(
      shortReceipts([imported('a', 1500), imported('c', 1200)], typed, {}),
    ).toEqual([])
  })

  it('skips receipts that are unread, over their total, or have no total', () => {
    expect(
      shortReceipts(
        [unread('a'), imported('b', 400), imported('c')],
        lines,
        {},
      ),
    ).toEqual([])
  })
})

describe('sameReceiptAlreadyAdded', () => {
  const lines = [
    { receiptId: 'a', name: 'Бира', unitPriceCents: 300, quantity: 2 },
    { receiptId: 'a', name: 'Шопска', unitPriceCents: 700, quantity: 1 },
    { receiptId: 'a', name: 'Хляб', unitPriceCents: 150, quantity: 1 },
  ]
  const read = [
    { name: 'Шопска', unitPriceCents: 700, quantity: 1 },
    { name: 'Бира', unitPriceCents: 300, quantity: 2 },
    { name: 'Хляб', unitPriceCents: 150, quantity: 1 },
  ]

  it('finds an imported receipt with the same total and the same lines', () => {
    expect(
      sameReceiptAlreadyAdded(
        { receiptId: 'b', receiptTotalCents: 1450, items: read },
        [imported('a', 1450), unread('b')],
        lines,
      ),
    ).toBe('a')
  })

  it('is null when the printed total differs', () => {
    expect(
      sameReceiptAlreadyAdded(
        { receiptId: 'b', receiptTotalCents: 1400, items: read },
        [imported('a', 1450), unread('b')],
        lines,
      ),
    ).toBeNull()
  })

  it('ignores names: a second read spells lines differently', () => {
    const respelled = [
      { name: 'ШОПСКА САЛ.', unitPriceCents: 700, quantity: 1 },
      { name: 'Бира 0,5', unitPriceCents: 300, quantity: 2 },
      { name: 'ХЛЯБ', unitPriceCents: 150, quantity: 1 },
    ]
    expect(
      sameReceiptAlreadyAdded(
        {
          receiptId: 'b',
          receiptTotalCents: 1450,
          items: respelled,
        },
        [imported('a', 1450), unread('b')],
        lines,
      ),
    ).toBe('a')
  })

  describe('with five lines', () => {
    const five = [100, 200, 300, 400, 500].map((cents, i) => ({
      receiptId: 'a',
      name: `ред ${i}`,
      unitPriceCents: cents,
      quantity: 1,
    }))
    const readOf = (prices: number[]) =>
      prices.map((cents) => ({ name: 'x', unitPriceCents: cents, quantity: 1 }))

    it('matches when 4 of 5 lines cost the same (80 %)', () => {
      expect(
        sameReceiptAlreadyAdded(
          {
            receiptId: 'b',
            receiptTotalCents: 1500,
            items: readOf([100, 200, 300, 400, 990]),
          },
          [imported('a', 1500), unread('b')],
          five,
        ),
      ).toBe('a')
    })

    it('does not match when only 3 of 5 do', () => {
      expect(
        sameReceiptAlreadyAdded(
          {
            receiptId: 'b',
            receiptTotalCents: 1500,
            items: readOf([100, 200, 300, 880, 990]),
          },
          [imported('a', 1500), unread('b')],
          five,
        ),
      ).toBeNull()
    })

    it('compares price × quantity, so 2 × 1,00 € matches one 2,00 € line', () => {
      expect(
        sameReceiptAlreadyAdded(
          {
            receiptId: 'b',
            receiptTotalCents: 1500,
            items: [
              { name: 'x', unitPriceCents: 100, quantity: 1 },
              { name: 'x', unitPriceCents: 100, quantity: 2 },
              ...readOf([300, 400, 500]),
            ],
          },
          [imported('a', 1500), unread('b')],
          five,
        ),
      ).toBe('a')
    })
  })

  it('leaves receipts of fewer than 3 lines alone: short ones match by chance', () => {
    const two = lines.slice(0, 2)
    expect(
      sameReceiptAlreadyAdded(
        { receiptId: 'b', receiptTotalCents: 1300, items: read.slice(0, 2) },
        [imported('a', 1300), unread('b')],
        two,
      ),
    ).toBeNull()
  })

  it('leaves a held receipt of only 2 lines alone, even against a read of 3', () => {
    expect(
      sameReceiptAlreadyAdded(
        { receiptId: 'b', receiptTotalCents: 1300, items: read },
        [imported('a', 1300), unread('b')],
        lines.slice(0, 2),
      ),
    ).toBeNull()
  })

  it('never matches the receipt against itself', () => {
    expect(
      sameReceiptAlreadyAdded(
        { receiptId: 'a', receiptTotalCents: 1450, items: read },
        [imported('a', 1450)],
        lines,
      ),
    ).toBeNull()
  })
})
