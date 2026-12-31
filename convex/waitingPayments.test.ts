// @vitest-environment edge-runtime
import { describe, expect, it } from 'vitest'
import { api } from './_generated/api'
import { COMBINED_PAYMENT_MESSAGES } from '../shared/combined-payment-messages'
import {
  hostTakesUnits,
  joinAsGuest,
  paymentsFor,
  seedBill,
  setBillStatus,
  setupConvex,
  startBill,
} from './test.setup'
import { WAITING_NOTICE_BILL_LIMIT } from './waitingPayments'

/** Ани and Боби each have one €3 Бира; Ани's phone is at the table. */
async function table(coveredSeats: string[] = []) {
  const t = setupConvex()
  const bill = await seedBill(t, {
    guests: ['Ани', 'Боби'],
    items: [{ name: 'Бира', unitPriceCents: 300, quantity: 2 }],
  })
  await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
  const { sessionToken } = await joinAsGuest(t, bill, bill.seats['Ани'])
  const phone = { billId: bill.billId, sessionToken }
  const others = coveredSeats.map((name) => bill.seats[name])
  const send = (method?: 'cash') =>
    t.mutation(api.combinedPayments.recordTransfer, {
      ...phone,
      otherParticipantIds: others,
      ...(method ? { method } : {}),
    })
  /** What home says each person owes and how much of it waits. */
  const home = async () => {
    const { debtors } = await bill.host.query(api.bills.homeOverview, {})
    return Object.fromEntries(
      debtors.map((debtor) => [
        debtor.name,
        [debtor.outstandingCents, debtor.waitingCents ?? 0],
      ]),
    )
  }
  return { t, bill, phone, send, home }
}

describe('home while a payment waits for the Host', () => {
  it('says so until the Guest takes it back', async () => {
    const { t, phone, send, home } = await table()
    expect(await home()).toEqual({ Ани: [300, 0], Боби: [300, 0] })
    const { requestId } = await send()
    expect(await home()).toEqual({ Ани: [300, 300], Боби: [300, 0] })
    await t.mutation(api.combinedPayments.cancel, { ...phone, requestId })
    expect(await home()).toEqual({ Ани: [300, 0], Боби: [300, 0] })
  })

  it('shows it also while another Unit is free', async () => {
    const { bill, send, home } = await table()
    const [itemId] = bill.itemIds
    await bill.host.mutation(api.items.update, { itemId, quantity: 4 })
    expect(await home()).toEqual({})
    const { requestId } = await send()
    expect(await home()).toEqual({ Ани: [300, 300] })
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })
    expect(await home()).toEqual({})
  })

  it('covers the seats the Guest pays for, and ends with reject or confirm', async () => {
    const { bill, send, home } = await table(['Боби'])
    const first = await send('cash')
    expect(await home()).toEqual({ Ани: [300, 300], Боби: [300, 300] })
    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId: first.requestId,
    })
    expect(await home()).toEqual({ Ани: [300, 0], Боби: [300, 0] })
    const second = await send()
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId: second.requestId,
    })
    expect(await home()).toEqual({})
  })

  it('reads the requests of a bill saved before the summary kept them', async () => {
    const { t, bill, send, home } = await table()
    await send()
    await t.run((ctx) =>
      ctx.db.patch(bill.billId, { listWaitingSeats: undefined }),
    )
    expect(await home()).toEqual({ Ани: [300, 300], Боби: [300, 0] })
  })
})

describe('„Ще дам в брой“', () => {
  it('waits like a transfer and is recorded as cash once confirmed', async () => {
    const { t, bill, send } = await table(['Боби'])
    const { requestId, totalCents } = await send('cash')
    expect(totalCents).toBe(600)
    const args = { billId: bill.billId, requestId }
    expect(
      await bill.host.query(api.combinedPayments.listPendingForBill, {
        billId: bill.billId,
      }),
    ).toEqual([expect.objectContaining({ _id: requestId, method: 'cash' })])
    await bill.host.mutation(api.combinedPayments.confirm, args)
    for (const seat of Object.values(bill.seats)) {
      expect(await paymentsFor(t, seat)).toEqual([
        expect.objectContaining({
          amountCents: 300,
          note: COMBINED_PAYMENT_MESSAGES.cashPaymentNote,
        }),
      ])
    }
  })

  it('locks the seats it pays for until the Host settles it', async () => {
    const { t, bill, send } = await table(['Боби'])
    await send('cash')
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    await expect(
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        otherParticipantIds: [],
      }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.payerCoveredByOther)
  })

  it('taken back, the Guest can pay by transfer instead', async () => {
    const { t, phone, send } = await table()
    const { requestId } = await send('cash')
    await t.mutation(api.combinedPayments.cancel, { ...phone, requestId })
    await send()
    const pending = await t.query(
      api.combinedPayments.getPendingForGuest,
      phone,
    )
    expect(pending?.transferInitiatedAt).toBeDefined()
    expect(pending?.method).toBeUndefined()
  })

  it('a Reservation sent as cash and rejected tells the phone it was cash', async () => {
    const { t, bill, phone, send } = await table(['Боби'])
    await t.mutation(api.combinedPayments.reserve, {
      ...phone,
      otherParticipantIds: [bill.seats['Боби']],
    })
    const { requestId } = await send('cash')
    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId,
    })
    expect(
      await t.query(api.combinedPayments.getRejectedForGuest, phone),
    ).toEqual({ requestId, totalCents: 600, method: 'cash' })
  })
})

describe('the notice on the other Host screens', () => {
  const notice = (host: Awaited<ReturnType<typeof table>>['bill']['host']) =>
    host.query(api.waitingPayments.listForHost, {})

  it('names the bill and whose Shares wait, until the Host answers', async () => {
    const { bill, send } = await table(['Боби'])
    expect(await notice(bill.host)).toEqual([])
    const { requestId } = await send()
    expect(await notice(bill.host)).toEqual([
      {
        billId: bill.billId,
        restaurantName: 'Механа',
        names: ['Ани', 'Боби'],
      },
    ])
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })
    expect(await notice(bill.host)).toEqual([])
  })

  it('says nothing while seats are only picked', async () => {
    const { t, bill, phone } = await table()
    await t.mutation(api.combinedPayments.reserve, {
      ...phone,
      otherParticipantIds: [bill.seats['Боби']],
    })
    expect(await notice(bill.host)).toEqual([])
  })

  it('shows nothing to another Host or signed out, and does not throw', async () => {
    const { t, send } = await table()
    await send()
    expect(await t.query(api.waitingPayments.listForHost, {})).toEqual([])
    const stranger = t.withIdentity({ subject: 'user_other' })
    // Signed in, with no account row yet.
    expect(await notice(stranger)).toEqual([])
    await startBill(stranger)
    expect(await notice(stranger)).toEqual([])
  })

  it('leaves out a closed bill', async () => {
    const { t, bill, send } = await table()
    await send()
    await setBillStatus(t, bill.billId, 'final')
    expect(await notice(bill.host)).toEqual([])
  })

  it('finds a payment on an old bill behind many newer ones', async () => {
    const { bill, send } = await table()
    for (let i = 0; i < WAITING_NOTICE_BILL_LIMIT; i++) {
      await startBill(bill.host, `Бар ${i}`)
    }
    await send()
    expect((await notice(bill.host)).map(({ billId }) => billId)).toEqual([
      bill.billId,
    ])
  })
})
