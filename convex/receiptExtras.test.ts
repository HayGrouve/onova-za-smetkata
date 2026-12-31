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
 * Server persistence and reconciliation of bill discount and service charge
 * across multi-receipt imports, re-reads, undos, photo removals, and guest totals.
 */

let t: TestConvex
let bill: SeededBill

beforeEach(async () => {
  t = setupConvex()
  bill = await seedBill(t, { items: [] })
})

async function addReceipt(target = bill) {
  const storageId = await uploadFile(
    t,
    new Blob([new Uint8Array(RECEIPT_SCAN_MIN_BYTES)], { type: 'image/jpeg' }),
  )
  const receiptId = await target.host.mutation(api.billReceipts.addReceipt, {
    billId: target.billId,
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
  options: { oldPhone?: boolean; target?: SeededBill } = {},
) {
  const target = options.target ?? bill
  const scanId = await t.run((ctx) =>
    ctx.db.insert('receiptScans', {
      billId: target.billId,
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
  return await target.host.mutation(api.receiptScan.importScannedItems, {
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

async function extras(target = bill) {
  const { bill: row } = await target.host.query(api.bills.get, {
    billId: target.billId,
  })
  return [row.discountCents ?? 0, row.serviceCents ?? 0]
}

const typeExtras = (
  amounts: { discountCents?: number; serviceCents?: number },
  target = bill,
) =>
  target.host.mutation(api.bills.update, { billId: target.billId, ...amounts })

const undo = (
  receiptId: Id<'billReceipts'>,
  read_: Awaited<ReturnType<typeof read>>,
  target = bill,
) =>
  target.host.mutation(api.receiptScan.undoImport, {
    billId: target.billId,
    receiptId,
    lines: read_.lines,
  })

describe('bill discount and service charge from receipts', () => {
  it('sums across receipts, swaps on replaceReceipt, resets on replace, and removes idempotently on undo', async () => {
    const a = await addReceipt()
    const b = await addReceipt()
    await read(a, 'add', { discountCents: 300 })
    const readB = await read(b, 'add', {
      discountCents: 200,
      serviceCents: 100,
    })
    expect(await extras()).toEqual([500, 100])

    // replaceReceipt swaps only A's part, never doubles it.
    await read(a, 'replaceReceipt', { discountCents: 300 })
    expect(await extras()).toEqual([500, 100])
    const readA2 = await read(a, 'replaceReceipt', { serviceCents: 50 })
    expect(await extras()).toEqual([200, 150])

    // Undoing removes each receipt's part once; repeating undo is a no-op.
    await undo(a.receiptId, readA2)
    expect(await extras()).toEqual([200, 100])
    await undo(a.receiptId, readA2)
    expect(await extras()).toEqual([200, 100])
    await undo(b.receiptId, readB)
    expect(await extras()).toEqual([0, 0])

    // „Замени“ leaves only the new receipt's extras; re-adding the old one adds cleanly.
    await read(a, 'add', { discountCents: 300, serviceCents: 80 })
    await read(b, 'replace', { discountCents: 200 })
    expect(await extras()).toEqual([200, 0])
    await read(a, 'add', { discountCents: 300 })
    expect(await extras()).toEqual([500, 0])
  })

  it('reconciles Host-typed extras across single-receipt re-reads, multi-receipt undos, and legacy clients', async () => {
    // 1. Legacy client omitting extras leaves bill fields unset.
    const oldBill = await seedBill(t, { items: [] })
    await read(
      await addReceipt(oldBill),
      'add',
      { discountCents: 300 },
      { oldPhone: true, target: oldBill },
    )
    const { bill: oldRow } = await oldBill.host.query(api.bills.get, {
      billId: oldBill.billId,
    })
    expect(oldRow).not.toHaveProperty('discountCents')
    expect(oldRow).not.toHaveProperty('serviceCents')

    // 2. Single receipt: typed amount survives empty re-read, but paper's non-zero overrides it.
    const single = await seedBill(t, { items: [] })
    const only = await addReceipt(single)
    await read(only, 'add', {}, { target: single })
    await typeExtras({ discountCents: 450 }, single)
    await read(only, 'replaceReceipt', {}, { target: single })
    expect(await extras(single)).toEqual([450, 0])
    await read(
      only,
      'replaceReceipt',
      { discountCents: 400 },
      { target: single },
    )
    expect(await extras(single)).toEqual([400, 0])

    // 3. Multi-receipt: typed amount survives re-read & partial undos, new receipt adds on top,
    //    and undoing the last receipt clears it.
    const a = await addReceipt()
    const b = await addReceipt()
    const readA = await read(a, 'add', { discountCents: 300 })
    const readB = await read(b, 'add', { discountCents: 200 })
    await typeExtras({ discountCents: 450 })
    const readA2 = await read(a, 'replaceReceipt', { discountCents: 300 })
    expect(await extras()).toEqual([450, 0])
    const c = await addReceipt()
    const readC = await read(c, 'add', { discountCents: 100 })
    expect(await extras()).toEqual([550, 0])
    await undo(c.receiptId, readC)
    expect(await extras()).toEqual([450, 0])
    await undo(a.receiptId, readA2)
    expect(await extras()).toEqual([450, 0])
    // Old readA is already replaced, so undoB is the last active receipt.
    void readA
    await undo(b.receiptId, readB)
    expect(await extras()).toEqual([0, 0])
  })

  it('keeps extras when only the photo is removed, and drops them when no lines of that receipt remain', async () => {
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

  it('exposes discount and service in guest view and reservation totals, and rejects negative discounts', async () => {
    await expect(typeExtras({ discountCents: -100 })).rejects.toThrow(
      'Отстъпката',
    )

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
})
