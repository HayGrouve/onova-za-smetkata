import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  extraAfterImport,
  extraAfterUndo,
  reconcileReceiptExtras,
} from './receipt-extras'
import type { ReceiptExtraPart } from './receipt-extras'

const FRESH: ReceiptExtraPart = { cents: 0, typed: false }

function table() {
  let onBill = 0
  const parts = new Map<string, ReceiptExtraPart>()
  return {
    get onBill() {
      return onBill
    },
    read(id: string, printed: number, replaceAll = false) {
      const next = extraAfterImport({
        onBill,
        part: parts.get(id) ?? FRESH,
        printed,
        replaceAll,
        onlyReceipt: [...parts.keys()].every((other) => other === id),
      })
      if (replaceAll) parts.clear()
      onBill = next.onBill
      parts.set(id, next.part)
    },
    undo(id: string) {
      const part = parts.get(id)
      if (!part) return
      parts.delete(id)
      onBill = extraAfterUndo({ onBill, part, linesLeft: parts.size > 0 })
    },
    type(cents: number) {
      onBill = cents
      for (const [id, part] of parts) parts.set(id, { ...part, typed: true })
    },
  }
}

describe('receipt-extras', () => {
  it('preserves Host-typed extras across re-reads/undos until no receipt remains, and replaces all on „Замени“', () => {
    // Single receipt: typed amount isn't doubled on re-read
    const single = table()
    single.read('a', 0)
    single.type(300)
    single.read('a', 300)
    expect(single.onBill).toBe(300)
    single.type(300)
    single.read('a', 0)
    expect(single.onBill).toBe(300)

    // Multiple receipts: typed stays across re-reads & partial undo; new receipt adds & undoes its own
    const multi = table()
    multi.read('a', 0)
    multi.read('b', 400)
    multi.type(700)
    multi.read('a', 300)
    expect(multi.onBill).toBe(700)
    multi.read('c', 50)
    expect(multi.onBill).toBe(750)
    multi.undo('a')
    expect(multi.onBill).toBe(750)
    multi.undo('c')
    expect(multi.onBill).toBe(700)
    multi.undo('b')
    expect(multi.onBill).toBe(0)

    // Replace all leaves only the new receipt's printed amount
    multi.type(900)
    multi.read('a', 300)
    multi.read('b', 100, true)
    expect(multi.onBill).toBe(100)
  })

  it('without typing, bill extras always equal the sum of active receipts (fast-check)', () => {
    const op = fc.record({
      id: fc.constantFrom('a', 'b', 'c'),
      kind: fc.constantFrom('read', 'undo', 'replace'),
      printed: fc.integer({ min: 0, max: 5_000 }),
    })
    fc.assert(
      fc.property(fc.array(op, { maxLength: 20 }), (ops) => {
        const bill = table()
        let expected = new Map<string, number>()
        for (const { id, kind, printed } of ops) {
          if (kind === 'undo') {
            bill.undo(id)
            expected.delete(id)
          } else {
            bill.read(id, printed, kind === 'replace')
            if (kind === 'replace') expected = new Map()
            expected.set(id, printed)
          }
          expect(bill.onBill).toBe(
            [...expected.values()].reduce((sum, cents) => sum + cents, 0),
          )
        }
      }),
    )
  })

  it('reconcileReceiptExtras drops extras already baked into line prices and keeps them otherwise', () => {
    const read = { linesCents: 5000, discountCents: 500, serviceCents: 450 }
    expect(reconcileReceiptExtras({ ...read, totalCents: 4950 })).toEqual({
      discountCents: 500,
      serviceCents: 450,
    })
    expect(reconcileReceiptExtras({ ...read, totalCents: 5000 })).toEqual({
      discountCents: 0,
      serviceCents: 0,
    })
    expect(reconcileReceiptExtras({ ...read, totalCents: 5450 })).toEqual({
      discountCents: 0,
      serviceCents: 450,
    })
    expect(reconcileReceiptExtras({ ...read, totalCents: 4500 })).toEqual({
      discountCents: 500,
      serviceCents: 0,
    })
    expect(reconcileReceiptExtras({ ...read, totalCents: undefined })).toEqual({
      discountCents: 500,
      serviceCents: 450,
    })
  })
})
