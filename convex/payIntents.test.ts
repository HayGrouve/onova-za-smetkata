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
      rest: {
        method?: 'cash'
        withdrawnIntentIds?: string[]
        markedCents?: number | Record<Id<'participants'>, number>
        markedMsAgo?: number
      } = {},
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

type Table = Awaited<ReturnType<typeof setup>>

/** Every order the network can bring `messages` in, equal ones counted once. */
function orders<T>(messages: T[]): T[][] {
  if (messages.length === 0) return [[]]
  return [...new Set(messages)].flatMap((first) => {
    const rest = [...messages]
    rest.splice(rest.indexOf(first), 1)
    return orders(rest).map((order) => [first, ...order])
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('a tap the phone repeats until it hears an answer', () => {
  it('reaches the Host once, and is not sent again after confirm, reject, cancel, replacement, or manual payment', async () => {
    // Idempotent replay before settlement.
    {
      const { deliver, arrival, waiting } = await setup()
      expect(await arrival()).toBeNull()
      await deliver()
      await deliver()
      expect(await waiting()).toEqual([
        expect.objectContaining({ totalCents: 300 }),
      ])
      expect(await arrival()).toEqual({ sentCents: 300 })
    }

    // Not re-sent after Host confirm or reject, even when the seat owes again.
    for (const settle of ['confirm', 'reject'] as const) {
      const { bill, deliver, waiting, oweAgain } = await setup()
      await deliver()
      const [{ _id: requestId }] = await waiting()
      await bill.host.mutation(api.combinedPayments[settle], {
        billId: bill.billId,
        requestId,
      })
      await oweAgain()
      await deliver()
      expect(await waiting(), settle).toEqual([])
    }

    // Not re-sent after Guest cancel, nor after a newer request replaces and clears it.
    {
      const { t, phone, deliver, waiting } = await setup()
      await deliver()
      const [{ _id: requestId }] = await waiting()
      await t.mutation(api.combinedPayments.cancel, { ...phone, requestId })
      await deliver()
      expect(await waiting()).toEqual([])

      await deliver(LATER_TAP)
      const [{ _id: laterId }] = await waiting()
      await t.mutation(api.combinedPayments.cancel, {
        ...phone,
        requestId: laterId,
      })
      await deliver()
      expect(await waiting()).toEqual([])
    }

    // A tap arriving after the Host took the money by hand sends nothing, then or later.
    {
      const { t, bill, ani, deliver, arrival, waiting, oweAgain } =
        await setup()
      await bill.host.mutation(api.payments.add, {
        billId: bill.billId,
        participantId: ani,
        amountCents: 300,
      })
      await deliver()
      expect(await waiting()).toEqual([])
      // All the phone marked is known, so it stays silent.
      expect(await arrival()).toEqual({ sentCents: 300 })

      await oweAgain()
      await deliver()
      expect(await waiting()).toEqual([])
      expect(await paymentsFor(t, ani)).toHaveLength(1)
    }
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

  it('remaps removed and merged covered seats, counting the kept seat once and dropping own or host merges', async () => {
    // Removed seat dropped from covered list.
    {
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
    }

    // Merged into another Guest: remapped and deduplicated.
    {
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

      await deliver(LATER_TAP, [bobi, viki, viki], {
        withdrawnIntentIds: [TAP],
      })
      expect(await waiting()).toEqual(vikiForBoth)
    }

    // Merged into own seat or Host seat: excluded from coveredParticipantIds.
    for (const into of ['own', 'host'] as const) {
      const { bill, ani, deliver, waiting } = await setup()
      await bill.host.mutation(api.participants.merge, {
        fromId: bill.seats['Боби'],
        intoId: into === 'own' ? ani : bill.hostSeat,
      })
      await deliver(TAP, [bill.seats['Боби']])
      const [request] = await waiting()
      expect(request.coveredParticipantIds, into).toEqual([])
      expect(request.totalCents, into).toBe(into === 'own' ? 600 : 300)
    }
  })
})

describe('taking back a tap whose answer never came', () => {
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

  it('withdraws an arrived tap, blocks a late one, leaves a newer request alone, and does not undo confirmation', async () => {
    // Idempotent withdraw of an arrived tap.
    {
      const { deliver, withdraw, waiting } = await setup()
      await deliver()
      await withdraw()
      await withdraw()
      expect(await waiting()).toEqual([])
    }

    // Withdraw before late delivery still allows a newer tap.
    {
      const { deliver, withdraw, waiting } = await setup()
      await withdraw()
      await deliver()
      expect(await waiting()).toEqual([])
      await deliver(LATER_TAP)
      expect(await waiting()).toHaveLength(1)
    }

    // Withdrawing an older id leaves a newer request untouched.
    {
      const { deliver, withdraw, waiting } = await setup()
      await deliver(LATER_TAP)
      await withdraw()
      expect(await waiting()).toHaveLength(1)
    }

    // Withdrawing after Host confirmation changes nothing.
    {
      const { t, bill, ani, deliver, withdraw, waiting } = await setup()
      await deliver()
      const [{ _id: requestId }] = await waiting()
      await bill.host.mutation(api.combinedPayments.confirm, {
        billId: bill.billId,
        requestId,
      })
      await withdraw()
      expect(await paymentsFor(t, ani)).toHaveLength(1)
    }
  })

  /**
   * The answers are lost, so the phone repeats everything: it marks a transfer,
   * takes it back, marks cash. „1“ and „2“ are the taps, „-1“ takes the first
   * back; the second tap says so too, since the phone does not know it arrived.
   */
  it('converges to cash in any message order, keeps a second tap on the same request, and ignores invalid withdrawn ids', async () => {
    for (const order of orders<Message>(['1', '1', '-1', '2', '2'])) {
      const table = await setup()
      for (const message of order) await arrive(table, message)
      expect(await table.waiting(), order.join(' ')).toEqual(cash)
    }

    // Two taps that stand for one request: taking the first back leaves the second, as cash.
    {
      const { deliver, withdraw, waiting } = await setup()
      await deliver(TAP)
      await deliver(LATER_TAP, [], { method: 'cash' })
      await withdraw(TAP)
      expect(await waiting()).toEqual(cash)
      await withdraw(LATER_TAP)
      expect(await waiting()).toEqual([])
    }

    // An id that is none in the list does not hold the payment back.
    {
      const { deliver, waiting } = await setup()
      await deliver(TAP, [], { withdrawnIntentIds: ['', 'x'.repeat(500)] })
      expect(await waiting()).toHaveLength(1)
    }
  })

  it.each(['confirm', 'reject', 'received'] as const)(
    'converges regardless of when the Host taps %s in between',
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

          const at = `${host}: ${order.join(' ')}, the Host after ${after}`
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
})

describe('a tap that arrives after someone else paid for the seat', () => {
  /** Боби's phone sends for him and Ани; returns the Host's „Потвърди“. */
  async function bobiSendsFor(table: Table) {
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

  it('is refused while pending, and once confirmed names who paid without recording again (even after partial manual payment)', async () => {
    {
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
    }

    // Also reports the covering Guest when the Host took part of the seat by hand.
    {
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
    }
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

describe('a tap for less than the seats owe when it arrives', () => {
  const balanceOf = ({ bill }: Table, seatId: Id<'participants'>) =>
    bill.host
      .query(api.bills.getForGuest, {
        billId: bill.billId,
        shareToken: bill.shareToken,
      })
      .then(
        (data) =>
          data.participantBalances.find((seat) => seat.participantId === seatId)
            ?.remainingCents,
      )

  it('tells the Host what was marked, on every screen, and leaves the rest owed', async () => {
    const table = await setup()
    const { t, bill, ani, phone, deliver, waiting, arrival, oweAgain } = table
    await oweAgain()
    await deliver(TAP, [], { markedCents: { [ani]: 300 } })

    const [request] = await waiting()
    expect(request.totalCents).toBe(300)
    expect(
      await t.query(api.combinedPayments.getPendingForGuest, phone),
    ).toMatchObject({ totalCents: 300 })
    // What home reads.
    const stored = await t.run((ctx) => ctx.db.get(bill.billId))
    expect(stored?.listWaitingSeats).toEqual([
      { participantId: ani, cents: 300 },
    ])
    // All of what the Guest marked is there: nothing to warn about.
    expect(await arrival()).toEqual({ sentCents: 300 })

    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId: request._id,
    })
    expect(await paymentsFor(t, ani)).toEqual([
      expect.objectContaining({ amountCents: 300 }),
    ])
    expect(await balanceOf(table, ani)).toBe(300)
    await deliver(LATER_TAP, [], { markedCents: { [ani]: 300 } })
    expect(await waiting()).toEqual([
      expect.objectContaining({ totalCents: 300 }),
    ])
  })

  it('is never more than was marked nor than is owed, when a price or the tip changed', async () => {
    const setPrice = ({ bill }: Table, unitPriceCents: number) =>
      bill.host.mutation(api.items.update, {
        itemId: bill.itemIds[0],
        unitPriceCents,
      })
    const setTip = ({ bill }: Table, tipCents: number) =>
      bill.host.mutation(api.bills.update, { billId: bill.billId, tipCents })

    for (const [what, change, expected] of [
      ['price up', (table: Table) => setPrice(table, 400), 300],
      ['tip up', (table: Table) => setTip(table, 120), 300],
      ['price down', (table: Table) => setPrice(table, 200), 200],
    ] as const) {
      const table = await setup()
      const { ani, deliver, waiting, arrival } = table
      await change(table)
      await deliver(TAP, [], { markedCents: { [ani]: 300 } })
      expect(await waiting(), what).toEqual([
        expect.objectContaining({ totalCents: expected }),
      ])
      // Less than was marked: the phone tells its Guest.
      expect(await arrival(), what).toEqual({ sentCents: expected })
    }
  })

  it('keeps each seat to its own sum, and leaves out a Covered seat it was not marked for', async () => {
    const { t, bill, ani, phone, deliver, waiting } = await setup()
    const { Боби: bobi, Вики: viki } = bill.seats
    await t.mutation(api.guestSessions.updateCoveredSeats, {
      ...phone,
      coveredParticipantIds: [viki],
    })
    await hostTakesUnits(bill, bill.itemIds[0], [bobi])
    await deliver(TAP, [bobi], { markedCents: { [ani]: 300, [bobi]: 300 } })
    const [request] = await waiting()
    expect(request).toMatchObject({
      coveredParticipantIds: [bobi],
      totalCents: 600,
    })
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId: request._id,
    })
    expect(await paymentsFor(t, bobi)).toEqual([
      expect.objectContaining({ amountCents: 300 }),
    ])
    expect(await paymentsFor(t, viki)).toEqual([])
  })

  /** The Бира one person had is another's now. */
  const beerMoves = (
    { t }: Table,
    from: Id<'participants'>,
    to: Id<'participants'> | null,
  ) =>
    t.run(async (ctx) => {
      for (const row of await ctx.db.query('itemAssignments').collect()) {
        if (row.participantId !== from) continue
        if (to) await ctx.db.patch(row._id, { participantId: to })
        else await ctx.db.delete(row._id)
      }
    })
  const confirmed = async (table: Table) => {
    const [{ _id: requestId }] = await table.waiting()
    await table.bill.host.mutation(api.combinedPayments.confirm, {
      billId: table.bill.billId,
      requestId,
    })
  }

  it('a line that moved between the people of one tap is paid by it', async () => {
    // Ани pays 3,00 for herself and 3,00 for Боби, or only for Боби.
    for (const own of [300, 0]) {
      const table = await setup()
      const { bill, ani, deliver, waiting, arrival } = table
      const bobi = bill.seats['Боби']
      if (own === 0) await beerMoves(table, ani, null)
      await beerMoves(table, bobi, ani)
      await deliver(TAP, [bobi], {
        markedCents: { [ani]: own, [bobi]: 300 },
      })
      expect(await waiting()).toEqual([
        expect.objectContaining({
          coveredParticipantIds: [],
          totalCents: own + 300,
        }),
      ])
      expect(await arrival()).toEqual({ sentCents: own + 300 })
    }

    // Боби paid for himself meanwhile: what Ани sent is for what she took since.
    {
      const table = await setup()
      const { t, bill, ani, deliver, waiting, oweAgain } = table
      const bobi = bill.seats['Боби']
      const { sessionToken } = await joinAsGuest(t, bill, bobi)
      await t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken,
        otherParticipantIds: [],
      })
      await confirmed(table)
      await oweAgain()
      await deliver(TAP, [bobi], { markedCents: { [ani]: 300, [bobi]: 300 } })
      expect(await waiting()).toEqual([
        expect.objectContaining({
          coveredParticipantIds: [],
          totalCents: 600,
        }),
      ])
    }

    // The Host has Боби's part by hand: the same money is not told twice.
    {
      const { bill, ani, deliver, waiting, oweAgain } = await setup()
      const bobi = bill.seats['Боби']
      await bill.host.mutation(api.payments.add, {
        billId: bill.billId,
        participantId: bobi,
        amountCents: 300,
      })
      await oweAgain()
      await deliver(TAP, [bobi], { markedCents: { [ani]: 300, [bobi]: 300 } })
      expect(await waiting()).toEqual([
        expect.objectContaining({ totalCents: 300 }),
      ])
    }
  })

  it('says that the Host knows of nothing when nothing is owed any more', async () => {
    const table = await setup()
    const { ani, deliver, waiting, arrival, oweAgain } = table
    // Confirmed earlier, so it is not this tap's money by hand.
    await deliver(TAP, [], { markedCents: { [ani]: 300 } })
    await confirmed(table)
    await oweAgain()
    await beerMoves(table, ani, null)
    await deliver(LATER_TAP, [], { markedCents: { [ani]: 300 } })
    expect(await waiting()).toEqual([])
    expect(await arrival(LATER_TAP)).toEqual({ sentCents: 0 })
  })

  /** „Получих“, so long before the tap arrives. */
  const received = async (
    { t, bill }: Table,
    participantId: Id<'participants'>,
    amountCents: number,
    msAgo: number,
  ) => {
    const id = await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId,
      amountCents,
    })
    await t.run((ctx) => ctx.db.patch(id, { paidAt: Date.now() - msAgo }))
  }
  /** Marked a minute ago; the Host's hand came before it, or after. */
  const A_MINUTE = { markedMsAgo: 60_000 }
  const BEFORE = 90_000
  const AFTER = 30_000

  it('money the Host marked by hand after the tap is the same money: only the rest waits', async () => {
    const table = await setup()
    const { ani, deliver, waiting, arrival, oweAgain } = table
    await received(table, ani, 100, AFTER)
    await oweAgain()
    await deliver(TAP, [], { ...A_MINUTE, markedCents: { [ani]: 300 } })
    expect(await waiting()).toEqual([
      expect.objectContaining({ totalCents: 200 }),
    ])
    expect(await arrival()).toEqual({ sentCents: 300 })
  })

  it('names nobody who paid earlier when the Host has all of it by hand', async () => {
    const table = await setup()
    const { t, bill, ani, deliver, arrival, oweAgain } = table
    const { sessionToken } = await joinAsGuest(t, bill, bill.seats['Боби'])
    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken,
      otherParticipantIds: [ani],
    })
    await confirmed(table)
    await oweAgain()
    await received(table, ani, 300, AFTER)
    await deliver(TAP, [], { ...A_MINUTE, markedCents: { [ani]: 300 } })
    expect(await arrival()).toEqual({ sentCents: 300 })
  })

  it('money by hand from before the tap hides nothing of it', async () => {
    const table = await setup()
    const { ani, deliver, waiting, arrival } = table
    await received(table, ani, 300, BEFORE)
    await deliver(TAP, [], { ...A_MINUTE, markedCents: { [ani]: 300 } })
    expect(await waiting()).toEqual([])
    expect(await arrival()).toEqual({ sentCents: 0 })
  })

  it('money given back, or for a seat covered since, counts for nothing', async () => {
    for (const age of [A_MINUTE, {}]) {
      const table = await setup()
      const { bill, ani, deliver, arrival } = table
      await received(table, ani, 300, AFTER)
      await beerMoves(table, ani, null)
      await bill.host.mutation(api.payments.refund, {
        billId: bill.billId,
        toParticipantId: ani,
        amountCents: 300,
      })
      await deliver(TAP, [], { ...age, markedCents: { [ani]: 300 } })
      expect(await arrival()).toEqual({ sentCents: 0 })
    }

    for (const age of [A_MINUTE, {}]) {
      const table = await setup()
      const { t, bill, ani, phone, deliver, arrival } = table
      const viki = bill.seats['Вики']
      await t.mutation(api.guestSessions.updateCoveredSeats, {
        ...phone,
        coveredParticipantIds: [viki],
      })
      await received(table, viki, 300, AFTER)
      await beerMoves(table, ani, null)
      await deliver(TAP, [], { ...age, markedCents: { [ani]: 300 } })
      expect(await arrival()).toEqual({ sentCents: 0 })
    }
  })

  it('money given back before the tap does not hide what the Host marked after it', async () => {
    const table = await setup()
    const { t, bill, ani, deliver, waiting, arrival, oweAgain } = table
    await received(table, ani, 300, BEFORE)
    await beerMoves(table, ani, null)
    await bill.host.mutation(api.payments.refund, {
      billId: bill.billId,
      toParticipantId: ani,
      amountCents: 300,
    })
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('payments').collect()) {
        if (row.refundToParticipantId)
          await ctx.db.patch(row._id, { paidAt: Date.now() - BEFORE + 1 })
      }
    })
    await oweAgain()
    await received(table, ani, 300, AFTER)
    await deliver(TAP, [], { ...A_MINUTE, markedCents: { [ani]: 300 } })
    expect(await waiting()).toEqual([])
    expect(await arrival()).toEqual({ sentCents: 300 })
  })

  it('what one of its people needs no more goes to the phone’s own seat first', async () => {
    const table = await setup()
    const { t, bill, ani } = table
    const { Боби: bobi, Вики: viki } = bill.seats
    const { sessionToken } = await joinAsGuest(t, bill, bobi)
    await beerMoves(table, viki, null)
    await hostTakesUnits(bill, bill.itemIds[0], [ani, bobi])
    await t.mutation(api.combinedPayments.deliverTransfer, {
      billId: bill.billId,
      sessionToken,
      intentId: TAP,
      otherParticipantIds: [ani, viki],
      markedCents: { [ani]: 300, [bobi]: 300, [viki]: 300 },
    })
    await confirmed(table)
    expect(await balanceOf(table, bobi)).toBe(0)
    expect(await balanceOf(table, ani)).toBe(300)
  })

  it('a line that came back after the Host marked it by hand where it was is not asked for again', async () => {
    const table = await setup()
    const { t, bill, ani, phone, deliver, waiting, arrival } = table
    const { Боби: bobi, Вики: viki } = bill.seats
    const beers = await t.run((ctx) =>
      ctx.db.query('itemAssignments').collect(),
    )
    const hers = beers.find((row) => row.participantId === ani)!
    const beerTo = (participantId: Id<'participants'>) =>
      t.run((ctx) => ctx.db.patch(hers._id, { participantId }))
    await beerTo(bobi)
    await received(table, bobi, 600, AFTER)
    await beerTo(ani)
    await reserve(t, { ...phone, otherParticipantIds: [viki] })
    await deliver(TAP, [bobi], {
      ...A_MINUTE,
      markedCents: { [ani]: 300, [bobi]: 300 },
    })
    expect(await waiting()).toEqual([])
    expect(await arrival()).toEqual({ sentCents: 600 })
    // The tap is over: what it was picked for holds nobody's seat any more.
    expect(
      await t.query(api.combinedPayments.getPendingForGuest, phone),
    ).toBeNull()
  })

  it('an age no phone can have is as good as none', async () => {
    const DAY = 24 * 60 * 60_000
    const sent = async (owes: boolean, markedMsAgo?: number) => {
      const table = await setup()
      const { ani, deliver, waiting, arrival, oweAgain } = table
      await received(table, ani, 300, BEFORE)
      if (owes) await oweAgain()
      await deliver(TAP, [], { markedMsAgo, markedCents: { [ani]: 300 } })
      return [(await waiting()).map((one) => one.totalCents), await arrival()]
    }
    for (const age of [undefined, NaN, Infinity, 1e300, DAY + 1, -1]) {
      // Too old would hide the one, too young would warn about the other.
      expect(await sent(true, age), String(age)).toEqual([
        [300],
        { sentCents: 300 },
      ])
      expect(await sent(false, age), String(age)).toEqual([
        [],
        { sentCents: 300 },
      ])
    }
    expect(await sent(true, DAY)).toEqual([[], { sentCents: 300 }])
  })

  it('a sum for a seat the tap does not pay for counts for nobody', async () => {
    const { bill, ani, deliver, waiting, oweAgain } = await setup()
    await oweAgain()
    await deliver(TAP, [], {
      markedCents: { [ani]: 300, [bill.seats['Вики']]: 300 },
    })
    expect(await waiting()).toEqual([
      expect.objectContaining({ coveredParticipantIds: [], totalCents: 300 }),
    ])
  })

  it('takes the sum marked for a merged seat along to the kept one', async () => {
    for (const into of ['other', 'own'] as const) {
      const { bill, ani, deliver, waiting, oweAgain } = await setup()
      const { Боби: bobi, Вики: viki } = bill.seats
      const kept = into === 'own' ? ani : viki
      await bill.host.mutation(api.participants.merge, {
        fromId: bobi,
        intoId: kept,
      })
      if (into === 'own') await oweAgain()
      else await hostTakesUnits(bill, bill.itemIds[0], [viki])
      await deliver(TAP, [bobi, viki], {
        markedCents: { [ani]: 300, [bobi]: 300, [viki]: 300 },
      })
      expect(await waiting(), into).toEqual([
        expect.objectContaining({
          coveredParticipantIds: [viki],
          totalCents: 900,
        }),
      ])
    }
  })

  it('from a page of before: a total stands for one seat only, and without any sum the bill decides', async () => {
    const sent = async (
      others: (table: Table) => Id<'participants'>[],
      markedCents?: number,
    ) => {
      const table = await setup()
      await table.oweAgain()
      await table.deliver(TAP, others(table), { markedCents })
      return (await table.waiting())[0].totalCents
    }
    expect(await sent(() => [], 300)).toBe(300)
    expect(await sent(({ bill }) => [bill.seats['Боби']], 600)).toBe(900)
    expect(await sent(() => [])).toBe(600)
  })

  it('cash is handed over later, for what the slip says then', async () => {
    const { ani, deliver, waiting, oweAgain } = await setup()
    await oweAgain()
    await deliver(TAP, [], { method: 'cash', markedCents: { [ani]: 300 } })
    expect(await waiting()).toEqual([
      expect.objectContaining({ method: 'cash', totalCents: 600 }),
    ])
  })

  it('refuses sums no phone can show', async () => {
    const { ani, deliver, waiting } = await setup()
    for (const cents of [-1, 1.5, NaN, Infinity]) {
      await expect(
        deliver(TAP, [], { markedCents: { [ani]: cents } }),
      ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.invalidMarked)
    }
    expect(await waiting()).toEqual([])
  })
})

describe('bounds, rate limits, and bill lifecycle', () => {
  /** As many taps as a bill remembers, all taken back. */
  const fill = ({ t, bill }: Table) =>
    t.run(async (ctx) => {
      for (let i = 0; i < PAY_INTENTS_PER_BILL; i++) {
        await ctx.db.insert('payIntents', {
          billId: bill.billId,
          intentId: `spam-0000-0000-4000-8000-${i}`,
          withdrawn: true,
        })
      }
    })
  const rows = ({ t }: Table) =>
    t.run((ctx) => ctx.db.query('payIntents').collect())

  it('caps withdrawn-id fanout and per-bill tap count while still accepting known taps', async () => {
    {
      const table = await setup()
      await table.deliver(TAP, [], {
        withdrawnIntentIds: Array.from(
          { length: 200 },
          (_, i) => `spam-0000-0000-4000-8000-${i}`,
        ),
      })
      expect((await rows(table)).length).toBeLessThanOrEqual(6)
    }

    {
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
    }
  })

  it('repeats count against the limit, also of a tap that arrived', async () => {
    const { deliver } = await setup()
    await expect(
      (async () => {
        for (let i = 0; i < 40; i++) await deliver()
      })(),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.tooManyRequests)
  })

  it('closing or deleting a bill (even when full) forgets taps and refuses later deliveries', async () => {
    // Closing a normal bill forgets taps and refuses replays or new taps.
    {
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
      expect(
        await t.run((ctx) => ctx.db.query('payIntents').collect()),
      ).toEqual([])

      await expect(deliver()).rejects.toThrow()
      await expect(deliver(LATER_TAP)).rejects.toThrow()
      expect(await paymentsFor(t, ani)).toHaveLength(1)
      expect(await waiting()).toEqual([])
    }

    // Deleting a bill deletes remembered taps.
    {
      const table = await setup()
      await table.deliver()
      await table.bill.host.mutation(api.bills.remove, {
        billId: table.bill.billId,
      })
      expect(await rows(table)).toEqual([])
    }

    // A full bill can still be finalized and deleted, clearing all payIntents.
    {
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
    }
  })
})
