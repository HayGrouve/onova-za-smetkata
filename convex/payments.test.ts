// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from './_generated/api'
import { GUEST_FLOW_MESSAGES } from '../shared/guest-flow-messages'
import {
  hostTakesUnits,
  paymentsFor,
  seedBill,
  setBillStatus,
  setupConvex,
} from './test.setup'
import type { TestConvex } from './test.setup'

afterEach(() => {
  vi.useRealTimers()
})

/** Ани and Боби each have one €3 Бира. */
async function seedClaimedBill(t: TestConvex) {
  const bill = await seedBill(t)
  await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
  return bill
}

describe('the Host recording payments', () => {
  it('updates home totals, caps cash at the Share, and refuses the Host seat', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const add = (participantId: typeof bill.hostSeat, amountCents: number) =>
      bill.host.mutation(api.payments.add, {
        billId: bill.billId,
        participantId,
        amountCents,
      })

    await add(bill.seats['Ани'], 200)
    await expect(add(bill.seats['Ани'], 200)).rejects.toThrow(
      'Сумата надвишава дължимото.',
    )
    await expect(add(bill.hostSeat, 100)).rejects.toThrow(
      'Домакинът не се маркира като платил.',
    )

    await add(bill.seats['Ани'], 100)
    expect(await t.run((ctx) => ctx.db.get(bill.billId))).toMatchObject({
      listBillTotalCents: 600,
      listOutstandingCents: 300,
      listCollectedCents: 300,
    })
  })

  it('undo removes only the newest payment, breaking same-timestamp ties by creation order', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const add = (amountCents: number) =>
      bill.host.mutation(api.payments.add, {
        billId: bill.billId,
        participantId: bill.seats['Ани'],
        amountCents,
      })
    const undo = () =>
      bill.host.mutation(api.payments.undoLast, {
        billId: bill.billId,
        participantId: bill.seats['Ани'],
      })

    await add(100)
    vi.setSystemTime(Date.now() + 1_000)
    await add(50)
    await add(150)

    await undo()
    expect(await paymentsFor(t, bill.seats['Ани'])).toEqual([
      expect.objectContaining({ amountCents: 100 }),
      expect.objectContaining({ amountCents: 50 }),
    ])

    await undo()
    expect(await paymentsFor(t, bill.seats['Ани'])).toEqual([
      expect.objectContaining({ amountCents: 100 }),
    ])
  })

  it('only the owner records payments, and only on a draft bill', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    await seedBill(t, { hostIdentity: { subject: 'user_stranger' } })
    const args = {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
      amountCents: 300,
    }

    await expect(
      t
        .withIdentity({ subject: 'user_stranger' })
        .mutation(api.payments.add, args),
    ).rejects.toThrow()
    await expect(t.mutation(api.payments.add, args)).rejects.toThrow(
      'Изисква се вход',
    )

    await setBillStatus(t, bill.billId, 'final')
    await expect(bill.host.mutation(api.payments.add, args)).rejects.toThrow(
      GUEST_FLOW_MESSAGES.billFinalNoEdit,
    )
    expect(await paymentsFor(t, bill.seats['Ани'])).toEqual([])
  })
})
