import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  extraAfterImport,
  extraAfterUndo,
  reconcileReceiptExtras,
} from './receipt-extras'
import type { ReceiptExtraPart } from './receipt-extras'

const FRESH: ReceiptExtraPart = { cents: 0, typed: false }

/** A bill with a few receipts, driven the way the server drives it. */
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

describe('a discount across several receipts', () => {
  it('adds each receipt’s own, and swaps it when that one is read again', () => {
    const bill = table()
    bill.read('a', 300)
    bill.read('b', 200)
    expect(bill.onBill).toBe(500)
    bill.read('a', 300)
    expect(bill.onBill).toBe(500)
    bill.read('b', 0)
    expect(bill.onBill).toBe(300)
  })

  it('takes a receipt’s part back with its lines', () => {
    const bill = table()
    bill.read('a', 300)
    bill.read('b', 200)
    bill.undo('b')
    expect(bill.onBill).toBe(300)
    bill.undo('a')
    expect(bill.onBill).toBe(0)
  })

  it('a typed amount the read missed is not doubled when it is read again', () => {
    const bill = table()
    bill.read('a', 0)
    bill.type(300)
    bill.read('a', 300)
    expect(bill.onBill).toBe(300)
    // Missed again: what the Host typed stays.
    bill.type(300)
    bill.read('a', 0)
    expect(bill.onBill).toBe(300)
  })

  it('a typed amount covers the receipts there; a later one adds its own', () => {
    const bill = table()
    bill.read('a', 0)
    bill.read('b', 400)
    bill.type(700)
    bill.read('a', 300)
    bill.read('b', 400)
    expect(bill.onBill).toBe(700)
    bill.read('c', 50)
    expect(bill.onBill).toBe(750)
    bill.read('c', 60)
    expect(bill.onBill).toBe(760)
  })

  it('a typed amount stays when one of its receipts goes, until none is left', () => {
    const bill = table()
    bill.read('a', 300)
    bill.read('b', 200)
    bill.type(450)
    bill.undo('a')
    expect(bill.onBill).toBe(450)
    // One that came after the typing still takes its own part with it.
    bill.read('c', 100)
    expect(bill.onBill).toBe(550)
    bill.undo('c')
    expect(bill.onBill).toBe(450)
    bill.undo('b')
    expect(bill.onBill).toBe(0)
  })

  it('„Замени“ leaves only what the new receipt prints', () => {
    const bill = table()
    bill.type(900)
    bill.read('a', 300)
    bill.read('b', 100, true)
    expect(bill.onBill).toBe(100)
  })

  it('without typing, the bill always carries exactly what its receipts print', () => {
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
})

describe('reconcileReceiptExtras', () => {
  const read = { linesCents: 5000, discountCents: 500, serviceCents: 450 }

  it('keeps both when they explain the total', () => {
    expect(reconcileReceiptExtras({ ...read, totalCents: 4950 })).toEqual({
      discountCents: 500,
      serviceCents: 450,
    })
  })

  it('leaves out what the line prices already include', () => {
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
  })

  it('keeps them as read when nothing matches or no total was read', () => {
    const asRead = { discountCents: 500, serviceCents: 450 }
    expect(reconcileReceiptExtras({ ...read, totalCents: 1 })).toEqual(asRead)
    expect(reconcileReceiptExtras({ ...read, totalCents: undefined })).toEqual(
      asRead,
    )
  })
})
