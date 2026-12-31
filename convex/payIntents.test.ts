// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from './_generated/api'
import { GUEST_SESSION_TTL_MS } from '../shared/validation/constants'
import { COMBINED_PAYMENT_MESSAGES } from '../shared/combined-payment-messages'
import { PAY_INTENTS_PER_BILL } from './lib/payRequest'
import { GUEST_FLOW_MESSAGES } from '../shared/guest-flow-messages'
import {
  hostTakesUnits,
  joinAsGuest,
  paymentsFor,
  reserve,
  seedBill,
  setBillStatus,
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
    deliver: (
      intentId = TAP,
      others: Id<'participants'>[] = [],
      rest: { method?: 'cash'; withdrawnIntentIds?: string[] } = {},
    ) =>
      t.mutation(api.combinedPayments.deliverTransfer, {
        ...phone,
        intentId,
        otherParticipantIds: others,
        ...rest,
      }),
    withdraw: (intentId = TAP) =>
      t.mutation(api.combinedPayments.withdrawTransfer, { ...phone, intentId }),
    /** What waits on the Host's phone. */
    waiting: () =>
      bill.host.query(api.combinedPayments.listPendingForBill, {
        billId: bill.billId,
      }),
    arrival: (intentId = TAP) =>
      t.query(api.combinedPayments.getTransferArrival, {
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
    const { deliver, arrival, waiting } = await setup()
    expect(await arrival()).toBeNull()
    await deliver()
    await deliver()
    expect(await waiting()).toEqual([
      expect.objectContaining({ totalCents: 300 }),
    ])
    expect(await arrival()).toEqual({ sentCents: 300 })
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
    const { t, bill, ani, deliver, arrival, waiting, oweAgain } = await setup()
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: ani,
      amountCents: 300,
    })
    await deliver()
    expect(await waiting()).toEqual([])
    // Most likely this very transfer: nothing to ask the Guest.
    expect(await arrival()).toEqual({})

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

/** Every order the network can bring `messages` in, equal ones counted once. */
function orders<T>(messages: T[]): T[][] {
  if (messages.length === 0) return [[]]
  return [...new Set(messages)].flatMap((first) => {
    const rest = [...messages]
    rest.splice(rest.indexOf(first), 1)
    return orders(rest).map((order) => [first, ...order])
  })
}

/**
 * The answers are lost, so the phone repeats everything: it marks a transfer,
 * takes it back, marks cash. „1“ and „2“ are the taps, „-1“ takes the first
 * back; the second tap says so too, since the phone does not know it arrived.
 */
describe('a transfer taken back and marked again as cash', () => {
  type Table = Awaited<ReturnType<typeof setup>>
  type Message = '1' | '-1' | '2'
  const arrive = ({ deliver, withdraw }: Table, message: Message) =>
    message === '1'
      ? deliver(TAP)
      : message === '-1'
        ? withdraw(TAP)
        : deliver(LATER_TAP, [], {
            method: 'cash',
            withdrawnIntentIds: [TAP],
          })
  const cash = [expect.objectContaining({ method: 'cash', totalCents: 300 })]

  it('waits as cash, once, whatever the order the messages arrive in', async () => {
    for (const order of orders<Message>(['1', '1', '-1', '2', '2'])) {
      const table = await setup()
      for (const message of order) await arrive(table, message)
      expect(await table.waiting(), order.join(' ')).toEqual(cash)
    }
  })

  it.each(['confirm', 'reject', 'received'] as const)(
    'nor does it matter when the Host taps „%s“ in between',
    async (host) => {
      for (const order of orders<Message>(['1', '-1', '2', '2'])) {
        for (const after of [1, 2, 3]) {
          const table = await setup()
          const { t, bill, ani } = table
          for (const message of order.slice(0, after)) {
            await arrive(table, message)
          }
          const seen = (await table.waiting()).at(0)
          if (host === 'received') {
            await bill.host.mutation(api.payments.add, {
              billId: bill.billId,
              participantId: ani,
              amountCents: 300,
            })
          } else if (seen) {
            await bill.host.mutation(api.combinedPayments[host], {
              billId: bill.billId,
              requestId: seen._id,
            })
          }
          for (const message of order.slice(after)) {
            await arrive(table, message)
          }

          const at = `${order.join(' ')}, the Host after ${after}`
          const paid = host === 'received' || (host === 'confirm' && !!seen)
          expect(await paymentsFor(t, ani), at).toHaveLength(paid ? 1 : 0)
          // The cash waits unless the Host settled it, or had the money first.
          const cashSeen = seen?.method === 'cash'
          const cashWaits = host === 'received' ? cashSeen : !paid && !cashSeen
          expect(await table.waiting(), at).toEqual(cashWaits ? cash : [])
        }
      }
    },
  )

  it('two taps that stand for one request: taking the first back leaves the second, as cash', async () => {
    const { deliver, withdraw, waiting } = await setup()
    await deliver(TAP)
    await deliver(LATER_TAP, [], { method: 'cash' })
    await withdraw(TAP)
    expect(await waiting()).toEqual(cash)
    await withdraw(LATER_TAP)
    expect(await waiting()).toEqual([])
  })

  it('an id that is none in the list does not hold the payment back', async () => {
    const { deliver, waiting } = await setup()
    await deliver(TAP, [], { withdrawnIntentIds: ['', 'x'.repeat(500)] })
    expect(await waiting()).toHaveLength(1)
  })
})

describe('the other people a tap pays for', () => {
  it('counts one the Host merged meanwhile as the seat they went into', async () => {
    const { bill, deliver, waiting } = await setup()
    const { Боби: bobi, Вики: viki } = bill.seats
    await bill.host.mutation(api.participants.merge, {
      fromId: bobi,
      intoId: viki,
    })
    await deliver(TAP, [bobi])
    const vikiForBoth = [
      expect.objectContaining({
        coveredParticipantIds: [viki],
        totalCents: 900,
      }),
    ]
    expect(await waiting()).toEqual(vikiForBoth)

    // Picked both: the kept seat counts once.
    await deliver(LATER_TAP, [bobi, viki, viki], {
      withdrawnIntentIds: [TAP],
    })
    expect(await waiting()).toEqual(vikiForBoth)
  })

  it.each(['own', 'host'] as const)(
    'leaves out one merged into the %s seat',
    async (into) => {
      const { bill, ani, deliver, waiting } = await setup()
      await bill.host.mutation(api.participants.merge, {
        fromId: bill.seats['Боби'],
        intoId: into === 'own' ? ani : bill.hostSeat,
      })
      await deliver(TAP, [bill.seats['Боби']])
      const [request] = await waiting()
      expect(request.coveredParticipantIds).toEqual([])
      expect(request.totalCents).toBe(into === 'own' ? 600 : 300)
    },
  )
})

describe('a tap that arrives after someone else paid for the seat', () => {
  /** Боби's phone sends for him and Ани; returns the Host's „Потвърди“. */
  async function bobiSendsFor(table: Awaited<ReturnType<typeof setup>>) {
    const { t, bill, ani } = table
    const { sessionToken } = await joinAsGuest(t, bill, bill.seats['Боби'])
    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      { billId: bill.billId, sessionToken, otherParticipantIds: [ani] },
    )
    return () =>
      bill.host.mutation(api.combinedPayments.confirm, {
        billId: bill.billId,
        requestId,
      })
  }

  it('is refused while that waits; once it is confirmed, says who paid and records nothing', async () => {
    const table = await setup()
    const { t, ani, deliver, arrival, waiting } = table
    const confirm = await bobiSendsFor(table)
    await expect(deliver()).rejects.toThrow(
      COMBINED_PAYMENT_MESSAGES.payerCoveredByOther,
    )
    expect(await arrival()).toBeNull()

    await confirm()
    await deliver()
    await deliver()
    expect(await arrival()).toEqual({ coveredByName: 'Боби' })
    expect(await waiting()).toEqual([])
    expect(await paymentsFor(t, ani)).toHaveLength(1)
  })

  it('for two people, one of them paid for meanwhile: sends the rest and says how much', async () => {
    const table = await setup()
    const { bill, deliver, arrival, waiting } = table
    const viki = bill.seats['Вики']
    const { sessionToken } = await joinAsGuest(table.t, bill, viki)
    const { requestId } = await table.t.mutation(
      api.combinedPayments.recordTransfer,
      { billId: bill.billId, sessionToken, otherParticipantIds: [] },
    )
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })
    await deliver(TAP, [viki])
    expect(await waiting()).toEqual([
      expect.objectContaining({ totalCents: 300 }),
    ])
    expect(await arrival()).toEqual({ sentCents: 300 })
  })

  it('says so also when the Host took a part of it by hand', async () => {
    const table = await setup()
    const { bill, ani, deliver, arrival } = table
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: ani,
      amountCents: 100,
    })
    await (
      await bobiSendsFor(table)
    )()
    await deliver()
    expect(await arrival()).toEqual({ coveredByName: 'Боби' })
  })

  it('a closed bill names who paid for the seats the phone remembers, and no others', async () => {
    const table = await setup()
    const { t, bill, ani, sessionToken } = table
    await (
      await bobiSendsFor(table)
    )()
    const paid = (
      seatIds: string[],
      token: string | undefined = sessionToken,
    ) =>
      t
        .query(api.bills.getForGuest, {
          billId: bill.billId,
          shareToken: bill.shareToken,
          sessionToken: token || undefined,
          seatIds,
        })
        .then((data) => data.coveredSeats)
    expect(await paid([ani])).toEqual([])
    await setBillStatus(t, bill.billId, 'final')
    expect(await paid([ani, bill.seats['Боби']])).toEqual([
      { participantId: ani, payerName: 'Боби' },
    ])
    expect(await paid([bill.seats['Вики']])).toEqual([])
    // With the link alone nobody learns who paid for whom.
    expect(await paid([ani], '')).toEqual([
      { participantId: ani, payerName: 'Друг гост' },
    ])
  })
})

describe('what one link can pile up', () => {
  /** As many taps as a bill remembers, all taken back. */
  const fill = ({ t, bill }: Awaited<ReturnType<typeof setup>>) =>
    t.run(async (ctx) => {
      for (let i = 0; i < PAY_INTENTS_PER_BILL; i++) {
        await ctx.db.insert('payIntents', {
          billId: bill.billId,
          intentId: `spam-0000-0000-4000-8000-${i}`,
          withdrawn: true,
        })
      }
    })
  const rows = ({ t }: Awaited<ReturnType<typeof setup>>) =>
    t.run((ctx) => ctx.db.query('payIntents').collect())

  it('a delivery takes back only as many taps as a phone could have left', async () => {
    const table = await setup()
    await table.deliver(TAP, [], {
      withdrawnIntentIds: Array.from(
        { length: 200 },
        (_, i) => `spam-0000-0000-4000-8000-${i}`,
      ),
    })
    expect((await rows(table)).length).toBeLessThanOrEqual(6)
  })

  it('a full bill takes no new tap and says so; one it knows still counts', async () => {
    const table = await setup()
    const { deliver, withdraw, waiting } = table
    await deliver()
    await fill(table)
    await expect(deliver(LATER_TAP)).rejects.toThrow(
      COMBINED_PAYMENT_MESSAGES.tooManyTaps,
    )
    await expect(withdraw(LATER_TAP)).rejects.toThrow(
      COMBINED_PAYMENT_MESSAGES.tooManyTaps,
    )
    await deliver()
    expect(await waiting()).toHaveLength(1)
    await withdraw()
    expect(await waiting()).toEqual([])
  })

  it('a full bill can still be closed, and deleted', async () => {
    const table = await setup()
    const { t, bill } = table
    for (const seat of Object.values(bill.seats)) {
      await bill.host.mutation(api.payments.add, {
        billId: bill.billId,
        participantId: seat,
        amountCents: 300,
      })
    }
    await hostTakesUnits(bill, bill.itemIds[0], [bill.hostSeat])
    await fill(table)
    await bill.host.mutation(api.bills.finalize, { billId: bill.billId })
    expect(await rows(table)).toEqual([])
    await setBillStatus(t, bill.billId, 'draft')
    await fill(table)
    await bill.host.mutation(api.bills.remove, { billId: bill.billId })
    expect(await rows(table)).toEqual([])
  })
})

it('repeats count against the limit, also of a tap that arrived', async () => {
  const { deliver } = await setup()
  await expect(
    (async () => {
      for (let i = 0; i < 40; i++) await deliver()
    })(),
  ).rejects.toThrow(GUEST_FLOW_MESSAGES.tooManyRequests)
})

it('closing the bill forgets the taps, and one that comes later is refused', async () => {
  const { t, bill, ani, deliver, waiting } = await setup()
  await deliver()
  const [{ _id: requestId }] = await waiting()
  await bill.host.mutation(api.combinedPayments.confirm, {
    billId: bill.billId,
    requestId,
  })
  await hostTakesUnits(bill, bill.itemIds[0], [bill.hostSeat])
  for (const name of ['Боби', 'Вики']) {
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats[name],
      amountCents: 300,
    })
  }
  await bill.host.mutation(api.bills.finalize, { billId: bill.billId })
  expect(await t.run((ctx) => ctx.db.query('payIntents').collect())).toEqual([])

  await expect(deliver()).rejects.toThrow()
  await expect(deliver(LATER_TAP)).rejects.toThrow()
  expect(await paymentsFor(t, ani)).toHaveLength(1)
  expect(await waiting()).toEqual([])
})

it('deleting the bill deletes what it remembers about taps', async () => {
  const { t, bill, deliver } = await setup()
  await deliver()
  await bill.host.mutation(api.bills.remove, { billId: bill.billId })
  expect(await t.run((ctx) => ctx.db.query('payIntents').collect())).toEqual([])
})
