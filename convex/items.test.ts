// @vitest-environment edge-runtime
import { describe, expect, it } from 'vitest'
import { api } from './_generated/api'
import { BILL_ITEMS_MAX } from '../shared/validation/constants'
import {
  hostTakesUnits,
  seedBill,
  setupConvex,
  unitMembers,
  uploadFile,
} from './test.setup'

describe('bill items', () => {
  it('keeps claims when raising quantity and frees excess Units when lowering quantity', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      items: [{ name: 'Бира', unitPriceCents: 300, quantity: 2 }],
    })
    const [itemId] = bill.itemIds
    await hostTakesUnits(bill, itemId, [bill.seats['Ани'], bill.seats['Боби']])

    // Raising keeps existing claims untouched and leaves new Units free.
    await bill.host.mutation(api.items.update, { itemId, quantity: 4 })
    let members = await unitMembers(t, itemId)
    expect(members.get(0)).toEqual([bill.seats['Ани']])
    expect(members.get(1)).toEqual([bill.seats['Боби']])
    expect(members.has(2)).toBe(false)

    // Lowering trims claims on Units past the new quantity.
    await hostTakesUnits(bill, itemId, [bill.seats['Ани']])
    await bill.host.mutation(api.items.update, { itemId, quantity: 1 })
    members = await unitMembers(t, itemId)
    expect([...members.keys()]).toEqual([0])
    expect(members.get(0)).toEqual([bill.seats['Ани']])
  })

  it('caps lines per bill at BILL_ITEMS_MAX and allows swapping after a removal', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      items: [{ name: 'Бира', unitPriceCents: 300 }],
    })
    const add = () =>
      bill.host.mutation(api.items.add, {
        billId: bill.billId,
        name: 'Кафе',
        unitPriceCents: 200,
      })
    await t.run(async (ctx) => {
      for (let line = 1; line < BILL_ITEMS_MAX - 1; line++) {
        await ctx.db.insert('items', {
          billId: bill.billId,
          name: `Ред ${line}`,
          unitPriceCents: 100,
          quantity: 1,
          sortOrder: line,
        })
      }
    })

    await add()
    await expect(add()).rejects.toThrow('Максимум 300 реда на сметка')
    await bill.host.mutation(api.items.remove, { itemId: bill.itemIds[0] })
    await add()
  })

  it('links a manual item only to an imported receipt on the same bill', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {})
    const other = await seedBill(t, {})
    const addReceipt = async (target: typeof bill) => {
      const storageId = await uploadFile(
        t,
        new Blob([new Uint8Array(4096)], { type: 'image/jpeg' }),
      )
      return await target.host.mutation(api.billReceipts.addReceipt, {
        billId: target.billId,
        storageId,
      })
    }

    const ownReceiptId = await addReceipt(bill)
    const otherReceiptId = await addReceipt(other)
    await t.run((ctx) =>
      ctx.db.patch(otherReceiptId, { importedAt: Date.now() }),
    )

    // Refuses an unread receipt on the same bill.
    await expect(
      bill.host.mutation(api.items.add, {
        billId: bill.billId,
        name: 'Пърленка',
        unitPriceCents: 750,
        receiptId: ownReceiptId,
      }),
    ).rejects.toThrow('Бележката още не е прочетена.')

    // Refuses an imported receipt from another bill.
    await expect(
      bill.host.mutation(api.items.add, {
        billId: bill.billId,
        name: 'Пърленка',
        unitPriceCents: 750,
        receiptId: otherReceiptId,
      }),
    ).rejects.toThrow('Бележката не е в тази сметка.')

    // Links once the receipt on this bill has been imported.
    await t.run((ctx) => ctx.db.patch(ownReceiptId, { importedAt: Date.now() }))
    const itemId = await bill.host.mutation(api.items.add, {
      billId: bill.billId,
      name: 'Пърленка',
      unitPriceCents: 750,
      receiptId: ownReceiptId,
    })
    expect((await t.run((ctx) => ctx.db.get(itemId)))?.receiptId).toBe(
      ownReceiptId,
    )
  })
})
