// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from './_generated/api'
import { GUEST_SESSION_TTL_MS } from '../shared/validation/constants'
import { GUEST_FLOW_MESSAGES } from '../shared/guest-flow-messages'
import {
  hostTakesUnits,
  joinAsGuest,
  paymentsFor,
  reserve,
  seedBill,
  setupConvex,
} from './test.setup'
import type { Id } from './_generated/dataModel'

const TAP = 'tap-00000000-0000-4000-8000-000000000001'
const LATER_TAP = 'tap-00000000-0000-4000-8000-000000000002'

/** Ани, Боби and Вики each have one €3 Бира; Ани's phone is on the bill. */
async function setup() {
  const t = setupConvex()
  const bill = await seedBill(t, {
    guests: ['Ани', 'Боби', 'Вики'],
    items: [{ name: 'Бира', unitPriceCents: 300, quantity: 4 }],
  })
  const ani = bill.seats['Ани']
  await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
  const { sessionToken } = await joinAsGuest(t, bill, ani)
  const phone = { billId: bill.billId, sessionToken }

  return {
    t,
    bill,
    ani,
    sessionToken,
    phone,
    deliver: (intentId = TAP, others: Id<'participants'>[] = []) =>
      t.mutation(api.combinedPayments.deliverTransfer, {
        ...phone,
        intentId,
        otherParticipantIds: others,
      }),
    withdraw: (intentId = TAP) =>
      t.mutation(api.combinedPayments.withdrawTransfer, { ...phone, intentId }),
    /** What waits on the Host's phone. */
    waiting: () =>
      bill.host.query(api.combinedPayments.listPendingForBill, {
        billId: bill.billId,
      }),
    delivered: (intentId = TAP) =>
      t.query(api.combinedPayments.isTransferDelivered, {
        billId: bill.billId,
        intentId,
      }),
    /** Ани owes again: the Host gives her one more Бира. */
    oweAgain: () => hostTakesUnits(bill, bill.itemIds[0], [ani]),
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('a tap the phone repeats until it hears an answer', () => {
  it('reaches the Host once, however often it is sent', async () => {
    const { deliver, delivered, waiting } = await setup()
    expect(await delivered()).toBe(false)
    await deliver()
    await deliver()
    expect(await waiting()).toEqual([
      expect.objectContaining({ totalCents: 300 }),
    ])
    expect(await delivered()).toBe(true)
  })

  it.each(['confirm', 'reject'] as const)(
    'is not sent again after the Host tapped %s, even when the seat owes again',
    async (settle) => {
      const { bill, deliver, waiting, oweAgain } = await setup()
      await deliver()
      const [{ _id: requestId }] = await waiting()
      await bill.host.mutation(api.combinedPayments[settle], {
        billId: bill.billId,
        requestId,
      })
      await oweAgain()
      await deliver()
      expect(await waiting()).toEqual([])
    },
  )

  it('is not sent again after the Guest took it back, nor once a newer one replaced it', async () => {
    const { t, phone, deliver, waiting } = await setup()
    await deliver()
    const [{ _id: requestId }] = await waiting()
    await t.mutation(api.combinedPayments.cancel, { ...phone, requestId })
    await deliver()
    expect(await waiting()).toEqual([])

    // The newer request clears the cancelled row away.
    await deliver(LATER_TAP)
    const [{ _id: laterId }] = await waiting()
    await t.mutation(api.combinedPayments.cancel, {
      ...phone,
      requestId: laterId,
    })
    await deliver()
    expect(await waiting()).toEqual([])
  })

  it('that comes after the Host took the money by hand sends nothing, then or later', async () => {
    const { t, bill, ani, deliver, delivered, waiting, oweAgain } =
      await setup()
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: ani,
      amountCents: 300,
    })
    await deliver()
    expect(await waiting()).toEqual([])
    expect(await delivered()).toBe(true)

    await oweAgain()
    await deliver()
    expect(await waiting()).toEqual([])
    expect(await paymentsFor(t, ani)).toHaveLength(1)
  })

  it('still counts after the session lapsed and the phone took its seat again', async () => {
    vi.useFakeTimers()
    const { t, bill, ani, sessionToken, deliver, waiting } = await setup()
    vi.advanceTimersByTime(GUEST_SESSION_TTL_MS + 1)
    await expect(deliver()).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionExpired)

    await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: ani,
      sessionToken,
    })
    await deliver()
    expect(await waiting()).toEqual([
      expect.objectContaining({ payerParticipantId: ani, totalCents: 300 }),
    ])
  })

  it('pays for the people who are left when one it picked is gone from the bill', async () => {
    const { t, phone, bill, deliver, waiting } = await setup()
    const { Боби: bobi, Вики: viki } = bill.seats
    await reserve(t, { ...phone, otherParticipantIds: [bobi, viki] })
    await bill.host.mutation(api.participants.remove, { participantId: viki })
    await deliver(TAP, [bobi, viki])
    expect(await waiting()).toEqual([
      expect.objectContaining({
        coveredParticipantIds: [bobi],
        totalCents: 600,
      }),
    ])
  })
})

describe('taking back a tap whose answer never came', () => {
  it('takes the request back when it had arrived', async () => {
    const { deliver, withdraw, waiting } = await setup()
    await deliver()
    await withdraw()
    await withdraw()
    expect(await waiting()).toEqual([])
  })

  it('keeps it out when it arrives late, and a new tap still goes through', async () => {
    const { deliver, withdraw, waiting } = await setup()
    await withdraw()
    await deliver()
    expect(await waiting()).toEqual([])
    await deliver(LATER_TAP)
    expect(await waiting()).toHaveLength(1)
  })

  it('leaves a newer request alone', async () => {
    const { deliver, withdraw, waiting } = await setup()
    await deliver(LATER_TAP)
    await withdraw()
    expect(await waiting()).toHaveLength(1)
  })

  it('changes nothing once the Host confirmed it', async () => {
    const { t, bill, ani, deliver, withdraw, waiting } = await setup()
    await deliver()
    const [{ _id: requestId }] = await waiting()
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })
    await withdraw()
    expect(await paymentsFor(t, ani)).toHaveLength(1)
  })
})

it('deleting the bill deletes what it remembers about taps', async () => {
  const { t, bill, deliver } = await setup()
  await deliver()
  await bill.host.mutation(api.bills.remove, { billId: bill.billId })
  expect(await t.run((ctx) => ctx.db.query('payIntents').collect())).toEqual([])
})
