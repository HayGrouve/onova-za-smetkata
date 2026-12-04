// @vitest-environment edge-runtime
import { describe, expect, it } from 'vitest'
import { api } from './_generated/api'
import {
  hostTakesUnits,
  seedBill,
  setupConvex,
  unitMembers,
} from './test.setup'

describe('changing how many of a line there are', () => {
  it('lowering the quantity frees the Units past the new count', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      items: [{ name: 'Бира', unitPriceCents: 300, quantity: 3 }],
    })
    const [itemId] = bill.itemIds
    await hostTakesUnits(bill, itemId, [
      bill.seats['Ани'],
      bill.seats['Боби'],
      bill.seats['Ани'],
    ])

    await bill.host.mutation(api.items.update, { itemId, quantity: 1 })

    const members = await unitMembers(t, itemId)
    expect([...members.keys()]).toEqual([0])
    expect(members.get(0)).toEqual([bill.seats['Ани']])
  })

  it('raising the quantity keeps every claim', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      items: [{ name: 'Бира', unitPriceCents: 300, quantity: 2 }],
    })
    const [itemId] = bill.itemIds
    await hostTakesUnits(bill, itemId, [bill.seats['Ани'], bill.seats['Боби']])

    await bill.host.mutation(api.items.update, { itemId, quantity: 4 })

    const members = await unitMembers(t, itemId)
    expect(members.get(0)).toEqual([bill.seats['Ани']])
    expect(members.get(1)).toEqual([bill.seats['Боби']])
    expect(members.has(2)).toBe(false)
  })
})

describe('adding the line a receipt is missing', () => {
  async function receiptOn(
    t: ReturnType<typeof setupConvex>,
    bill: Awaited<ReturnType<typeof seedBill>>,
  ) {
    const storageId = await t.run((ctx) =>
      ctx.storage.store(
        new Blob([new Uint8Array(4096)], { type: 'image/jpeg' }),
      ),
    )
    return await bill.host.mutation(api.billReceipts.addReceipt, {
      billId: bill.billId,
      storageId,
    })
  }

  it('links the new line to that receipt', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {})
    const receiptId = await receiptOn(t, bill)
    await t.run((ctx) => ctx.db.patch(receiptId, { importedAt: Date.now() }))
    const itemId = await bill.host.mutation(api.items.add, {
      billId: bill.billId,
      name: 'Пърленка',
      unitPriceCents: 750,
      receiptId,
    })
    const line = await t.run((ctx) => ctx.db.get(itemId))
    expect(line?.receiptId).toBe(receiptId)
  })

  it('refuses a receipt that has not been read yet', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {})
    const receiptId = await receiptOn(t, bill)
    await expect(
      bill.host.mutation(api.items.add, {
        billId: bill.billId,
        name: 'Пърленка',
        unitPriceCents: 750,
        receiptId,
      }),
    ).rejects.toThrow('Бележката още не е прочетена.')
  })

  it('refuses a receipt from another bill', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {})
    const other = await seedBill(t, {})
    const receiptId = await receiptOn(t, other)
    // Read, so only the bill check can refuse it.
    await t.run((ctx) => ctx.db.patch(receiptId, { importedAt: Date.now() }))
    await expect(
      bill.host.mutation(api.items.add, {
        billId: bill.billId,
        name: 'Пърленка',
        unitPriceCents: 750,
        receiptId,
      }),
    ).rejects.toThrow('Бележката не е в тази сметка.')
  })
})
