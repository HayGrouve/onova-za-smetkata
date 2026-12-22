import { beforeEach, describe, expect, it } from 'vitest'
import { api } from './_generated/api'
import type { Id } from './_generated/dataModel'
import {
  hostTakesUnits,
  joinAsGuest,
  reserve,
  seedBill,
  setupConvex,
  uploadFile,
} from './test.setup'
import type { SeededBill, TestConvex } from './test.setup'
import { RECEIPT_SCAN_MIN_BYTES } from '../shared/receipt-image'

/**
 * The discount and service charge of a bill with one or more receipts: each
 * receipt adds its own part once, whatever is read again or taken off.
 */

let t: TestConvex
let bill: SeededBill

beforeEach(async () => {
  t = setupConvex()
  bill = await seedBill(t, { items: [] })
})

async function addReceipt() {
  const storageId = await uploadFile(
    t,
    new Blob([new Uint8Array(RECEIPT_SCAN_MIN_BYTES)], { type: 'image/jpeg' }),
  )
  const receiptId = await bill.host.mutation(api.billReceipts.addReceipt, {
    billId: bill.billId,
    storageId,
  })
  return { receiptId, storageId }
}
type Receipt = Awaited<ReturnType<typeof addReceipt>>

/** A read of the receipt lands and goes onto the bill, as a phone sends it. */
async function read(
  receipt: Receipt,
  mode: 'add' | 'replace' | 'replaceReceipt',
  printed: { discountCents?: number; serviceCents?: number },
  options: { oldPhone?: boolean } = {},
) {
  const scanId = await t.run((ctx) =>
    ctx.db.insert('receiptScans', {
      billId: bill.billId,
      ...receipt,
      status: 'done',
      extractedItems: [
        {
          name: 'Скара',
          unitPriceCents: 1000,
          quantity: 2,
          confidence: 'high',
        },
      ],
      ...printed,
      createdAt: Date.now(),
    }),
  )
  return await bill.host.mutation(api.receiptScan.importScannedItems, {
    scanId,
    mode,
    selectedIndexes: [0],
    updateRestaurantName: false,
    ...(options.oldPhone
      ? {}
      : {
          discountCents: printed.discountCents ?? 0,
          serviceCents: printed.serviceCents ?? 0,
        }),
  })
}

async function extras() {
  const { bill: row } = await bill.host.query(api.bills.get, {
    billId: bill.billId,
  })
  return [row.discountCents ?? 0, row.serviceCents ?? 0]
}

const type = (amounts: { discountCents?: number; serviceCents?: number }) =>
  bill.host.mutation(api.bills.update, { billId: bill.billId, ...amounts })

const undo = (
  receiptId: Id<'billReceipts'>,
  read_: Awaited<ReturnType<typeof read>>,
) =>
  bill.host.mutation(api.receiptScan.undoImport, {
    billId: bill.billId,
    receiptId,
    lines: read_.lines,
  })

describe('the bill’s discount and service charge from its receipts', () => {
  it('adds each receipt’s own', async () => {
    await read(await addReceipt(), 'add', { discountCents: 300 })
    await read(await addReceipt(), 'add', {
      discountCents: 200,
      serviceCents: 100,
    })
    expect(await extras()).toEqual([500, 100])
  })

  it('swaps a receipt’s part when it is read again, never doubles it', async () => {
    const a = await addReceipt()
    await read(a, 'add', { discountCents: 300 })
    await read(await addReceipt(), 'add', { discountCents: 200 })
    await read(a, 'replaceReceipt', { discountCents: 300 })
    expect(await extras()).toEqual([500, 0])
    await read(a, 'replaceReceipt', { serviceCents: 50 })
    expect(await extras()).toEqual([200, 50])
  })

  it('takes a receipt’s part back with its lines', async () => {
    const a = await addReceipt()
    const b = await addReceipt()
    const readA = await read(a, 'add', { discountCents: 300 })
    const readB = await read(b, 'add', { discountCents: 200, serviceCents: 40 })
    await undo(a.receiptId, readA)
    expect(await extras()).toEqual([200, 40])
    // A second tap takes nothing more off.
    await undo(a.receiptId, readA)
    expect(await extras()).toEqual([200, 40])
    await undo(b.receiptId, readB)
    expect(await extras()).toEqual([0, 0])
  })

  it('„Замени“ leaves only the new receipt’s', async () => {
    const a = await addReceipt()
    await read(a, 'add', { discountCents: 300, serviceCents: 80 })
    const b = await addReceipt()
    await read(b, 'replace', { discountCents: 200 })
    expect(await extras()).toEqual([200, 0])
    // The first one is unread again: nothing of it is left to take off.
    await read(a, 'add', { discountCents: 300 })
    expect(await extras()).toEqual([500, 0])
  })

  it('keeps it when only the photo goes, and drops it with no line of it left', async () => {
    const a = await addReceipt()
    await read(a, 'add', { discountCents: 300 })
    await bill.host.mutation(api.billReceipts.removeReceipt, {
      receiptId: a.receiptId,
    })
    expect(await extras()).toEqual([300, 0])

    const b = await addReceipt()
    const { lines } = await read(b, 'add', { discountCents: 200 })
    await bill.host.mutation(api.items.remove, { itemId: lines[0].itemId })
    await bill.host.mutation(api.billReceipts.removeReceipt, {
      receiptId: b.receiptId,
    })
    expect(await extras()).toEqual([300, 0])
  })

  it('leaves what the Host typed alone, unless the one receipt prints another', async () => {
    const a = await addReceipt()
    const b = await addReceipt()
    await read(a, 'add', { discountCents: 300 })
    await read(b, 'add', {})
    await type({ discountCents: 450 })
    await read(a, 'replaceReceipt', { discountCents: 300 })
    expect(await extras()).toEqual([450, 0])
    // A receipt that comes later still brings its own.
    await read(await addReceipt(), 'add', { discountCents: 100 })
    expect(await extras()).toEqual([550, 0])
  })

  it('keeps the typed amount when a receipt’s lines go, and drops it with the last', async () => {
    const a = await addReceipt()
    const b = await addReceipt()
    const readA = await read(a, 'add', { discountCents: 300 })
    const readB = await read(b, 'add', { discountCents: 200 })
    await type({ discountCents: 450 })
    await undo(a.receiptId, readA)
    expect(await extras()).toEqual([450, 0])
    await undo(b.receiptId, readB)
    expect(await extras()).toEqual([0, 0])
  })

  it('takes the paper’s amount over a typed one on the only receipt', async () => {
    const a = await addReceipt()
    await read(a, 'add', {})
    await type({ discountCents: 450 })
    await read(a, 'replaceReceipt', {})
    expect(await extras()).toEqual([450, 0])
    await read(a, 'replaceReceipt', { discountCents: 400 })
    expect(await extras()).toEqual([400, 0])
  })

  it('changes nothing for a phone from before them', async () => {
    const a = await addReceipt()
    await read(a, 'add', { discountCents: 300 }, { oldPhone: true })
    const { bill: row } = await bill.host.query(api.bills.get, {
      billId: bill.billId,
    })
    expect(row).not.toHaveProperty('discountCents')
    expect(row).not.toHaveProperty('serviceCents')
  })
})

describe('what a Guest owes', () => {
  it('has their part of the discount and the service charge in it', async () => {
    const priced = await seedBill(t, {
      hostIdentity: { subject: 'other_host' },
      items: [
        { name: 'Стек', unitPriceCents: 3000, quantity: 1 },
        { name: 'Салата', unitPriceCents: 1000, quantity: 1 },
      ],
      discountCents: 400,
      serviceCents: 200,
    })
    await hostTakesUnits(priced, priced.itemIds[0], [priced.seats['Ани']])
    await hostTakesUnits(priced, priced.itemIds[1], [priced.seats['Боби']])
    const { sessionToken } = await joinAsGuest(t, priced, priced.seats['Ани'])
    const view = await t.query(api.bills.getForGuest, {
      billId: priced.billId,
      shareToken: priced.shareToken,
      sessionToken,
    })
    expect(view.bill).toMatchObject({ discountCents: 400, serviceCents: 200 })
    const request = await reserve(t, {
      billId: priced.billId,
      sessionToken,
      otherParticipantIds: [priced.seats['Боби']],
    })
    expect(request.totalCents).toBe(3800)
  })

  it('refuses a discount below 0', async () => {
    await expect(type({ discountCents: -100 })).rejects.toThrow('Отстъпката')
  })
})
