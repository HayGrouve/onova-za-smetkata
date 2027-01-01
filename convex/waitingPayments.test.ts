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
  it('tracks waiting amounts across cancel, covered seats, reject, confirm, and legacy bills without summary', async () => {
    // Solo payment shown until Guest cancels, and read even without cached listWaitingSeats.
    {
      const { t, bill, phone, send, home } = await table()
      expect(await home()).toEqual({ Ани: [300, 0], Боби: [300, 0] })
      const { requestId } = await send()
      expect(await home()).toEqual({ Ани: [300, 300], Боби: [300, 0] })
      await t.run((ctx) =>
        ctx.db.patch(bill.billId, { listWaitingSeats: undefined }),
      )
      expect(await home()).toEqual({ Ани: [300, 300], Боби: [300, 0] })
      await t.mutation(api.combinedPayments.cancel, { ...phone, requestId })
      expect(await home()).toEqual({ Ани: [300, 0], Боби: [300, 0] })
    }

    // Covered seats wait together and clear on reject or confirm.
    {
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
    }
  })

  it('shows a waiting payment also while another Unit is free', async () => {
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
})

describe('„Ще дам в брой“', () => {
  it('locks covered seats, confirms with cash note, can switch to transfer after cancel, and reports cash on rejection', async () => {
    // Waits as cash, locks covered seats against another phone, confirms with cash note.
    {
      const { t, bill, send } = await table(['Боби'])
      const { requestId, totalCents } = await send('cash')
      expect(totalCents).toBe(600)
      expect(
        await bill.host.query(api.combinedPayments.listPendingForBill, {
          billId: bill.billId,
        }),
      ).toEqual([expect.objectContaining({ _id: requestId, method: 'cash' })])

      const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
      await expect(
        t.mutation(api.combinedPayments.recordTransfer, {
          billId: bill.billId,
          sessionToken: bobi.sessionToken,
          otherParticipantIds: [],
        }),
      ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.payerCoveredByOther)

      await bill.host.mutation(api.combinedPayments.confirm, {
        billId: bill.billId,
        requestId,
      })
      for (const seat of Object.values(bill.seats)) {
        expect(await paymentsFor(t, seat)).toEqual([
          expect.objectContaining({
            amountCents: 300,
            note: COMBINED_PAYMENT_MESSAGES.cashPaymentNote,
          }),
        ])
      }
    }

    // Taken back, the Guest can pay by transfer instead.
    {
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
    }

    // A Reservation sent as cash and rejected tells the phone it was cash.
    {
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
    }
  })
})

describe('the notice on the other Host screens', () => {
  const notice = (host: Awaited<ReturnType<typeof table>>['bill']['host']) =>
    host.query(api.waitingPayments.listForHost, {})

  it('names waiting bills and seats until answered, ignoring bare reservations, closed bills, and other or signed-out users', async () => {
    // Ignores bare reservations, names bill and seats once sent, clears on confirm.
    {
      const { t, bill, phone, send } = await table(['Боби'])
      expect(await notice(bill.host)).toEqual([])
      await t.mutation(api.combinedPayments.reserve, {
        ...phone,
        otherParticipantIds: [bill.seats['Боби']],
      })
      expect(await notice(bill.host)).toEqual([])

      const { requestId } = await send()
      expect(await notice(bill.host)).toEqual([
        {
          billId: bill.billId,
          restaurantName: 'Механа',
          names: ['Ани', 'Боби'],
        },
      ])
      // A bill left without a name goes by its date, as everywhere else.
      await t.run((ctx) =>
        ctx.db.patch(bill.billId, {
          restaurantName: '',
          date: new Date(2026, 11, 31, 12).getTime(),
        }),
      )
      expect((await notice(bill.host))[0].restaurantName).toBe('Сметка 31.12')
      await bill.host.mutation(api.combinedPayments.confirm, {
        billId: bill.billId,
        requestId,
      })
      expect(await notice(bill.host)).toEqual([])
    }

    // Hidden from signed-out callers, other Hosts (with or without an account row), and once closed.
    {
      const { t, bill, send } = await table()
      await send()
      expect(await t.query(api.waitingPayments.listForHost, {})).toEqual([])
      const stranger = t.withIdentity({ subject: 'user_other' })
      expect(await notice(stranger)).toEqual([])
      await startBill(stranger)
      expect(await notice(stranger)).toEqual([])

      await setBillStatus(t, bill.billId, 'final')
      expect(await notice(bill.host)).toEqual([])
    }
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
