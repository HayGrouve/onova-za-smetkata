// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { GUEST_FLOW_MESSAGES } from '../shared/guest-flow-messages'
import {
  PARTICIPANT_MESSAGES,
  SEAT_UNDO_MS,
} from '../shared/participant-messages'
import {
  hostTakesUnits,
  joinAsGuest,
  paymentsFor,
  reserve,
  seedBill,
  setBillStatus,
  setupConvex,
  unitMembers,
} from './test.setup'
import type { SeededBill, TestConvex } from './test.setup'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
})

async function removeSeat(bill: SeededBill, participantId: Id<'participants'>) {
  const { undoId } = await bill.host.mutation(api.participants.remove, {
    participantId,
  })
  return undoId
}

const undo = (bill: SeededBill, undoId: Id<'removedSeats'>) =>
  bill.host.mutation(api.participants.restore, { undoId })

const seatRow = (t: TestConvex, id: Id<'participants'>) =>
  t.run((ctx) => ctx.db.get(id))

async function seatNames(t: TestConvex, billId: Id<'bills'>) {
  const rows = await t.run((ctx) =>
    ctx.db
      .query('participants')
      .withIndex('by_billId', (q) => q.eq('billId', billId))
      .collect(),
  )
  return rows.sort((a, b) => a.sortOrder - b.sortOrder).map((seat) => seat.name)
}

async function sessionOf(t: TestConvex, sessionToken: string) {
  return await t.run((ctx) =>
    ctx.db
      .query('guestSessions')
      .withIndex('by_sessionToken', (q) => q.eq('sessionToken', sessionToken))
      .first(),
  )
}

/** Ани and Боби share a Пица and have a Бира each; the Вода is free. */
async function sharedTable(t: TestConvex) {
  const bill = await seedBill(t, {
    items: [
      { name: 'Пица', unitPriceCents: 1200 },
      { name: 'Бира', unitPriceCents: 300, quantity: 2 },
      { name: 'Вода', unitPriceCents: 200 },
    ],
  })
  const [pizza, beer, water] = bill.itemIds
  const { Ани: ani, Боби: bobi } = bill.seats
  await bill.host.mutation(api.assignments.shareUnit, {
    itemIds: [pizza],
    participantId: ani,
    withParticipantIds: [bobi],
  })
  await hostTakesUnits(bill, beer, [bobi, ani])
  return { bill, pizza, beer, water, ani, bobi }
}

describe('undoing the removal of a person', () => {
  it('brings the seat back with its Units, its place and the totals as before', async () => {
    const t = setupConvex()
    const { bill, pizza, beer, ani, bobi } = await sharedTable(t)
    const before = await t.run((ctx) => ctx.db.get(bill.billId))
    const beerBefore = await unitMembers(t, beer)
    const names = await seatNames(t, bill.billId)

    const undoId = await removeSeat(bill, ani)
    expect(await seatNames(t, bill.billId)).not.toContain('Ани')
    const back = (await undo(bill, undoId)).participantId

    expect(await seatNames(t, bill.billId)).toEqual(names)
    expect(new Set((await unitMembers(t, pizza)).get(0))).toEqual(
      new Set([bobi, back]),
    )
    expect(await unitMembers(t, beer)).toEqual(
      new Map(
        [...beerBefore].map(([unit, ids]) => [
          unit,
          ids.map((id) => (id === ani ? back : id)),
        ]),
      ),
    )
    const after = await t.run((ctx) => ctx.db.get(bill.billId))
    expect(after?.listOutstandingCents).toBe(before?.listOutstandingCents)
    expect(after?.listFreeUnitCount).toBe(before?.listFreeUnitCount)
    expect(
      after?.listGuestBalances?.map(({ name, owedCents }) => [name, owedCents]),
    ).toEqual(
      before?.listGuestBalances?.map(({ name, owedCents }) => [
        name,
        owedCents,
      ]),
    )
  })

  it('the person stands where they stood in the list, for everyone', async () => {
    const t = setupConvex()
    const { bill, ani } = await sharedTable(t)
    const listed = async () => {
      const data = await bill.host.query(api.bills.get, { billId: bill.billId })
      return data.participants.map((seat) => seat.name)
    }
    const before = await listed()
    await undo(bill, await removeSeat(bill, ani))
    expect(await listed()).toEqual(before)
  })

  it('a repeated tap gives the same seat, once', async () => {
    const t = setupConvex()
    const { bill, pizza, ani } = await sharedTable(t)
    const undoId = await removeSeat(bill, ani)

    const [first, second] = await Promise.all([
      undo(bill, undoId),
      undo(bill, undoId),
    ])

    expect(second).toEqual(first)
    expect(
      (await seatNames(t, bill.billId)).filter((name) => name === 'Ани'),
    ).toHaveLength(1)
    expect((await unitMembers(t, pizza)).get(0)).toHaveLength(2)
  })

  it('a payment and its undoing refund come back with the seat', async () => {
    const t = setupConvex()
    const { bill, ani } = await sharedTable(t)
    await t.run(async (ctx) => {
      for (const amountCents of [500, -500]) {
        await ctx.db.insert('payments', {
          billId: bill.billId,
          participantId: ani,
          amountCents,
          paidAt: 1_000 + amountCents,
          ...(amountCents < 0 ? { refundToParticipantId: ani } : {}),
        })
      }
    })

    const undoId = await removeSeat(bill, ani)
    const { participantId } = await undo(bill, undoId)

    expect(
      (await paymentsFor(t, participantId)).map((row) => ({
        cents: row.amountCents,
        paidAt: row.paidAt,
        to: row.refundToParticipantId,
      })),
    ).toEqual([
      { cents: 500, paidAt: 1_500, to: undefined },
      { cents: -500, paidAt: 500, to: participantId },
    ])
  })

  it('two people sharing a Unit come back, whichever is undone first', async () => {
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      const t = setupConvex()
      const { bill, pizza, ani, bobi } = await sharedTable(t)
      const undoIds = [await removeSeat(bill, ani)]
      vi.setSystemTime(Date.now() + 5)
      undoIds.push(await removeSeat(bill, bobi))

      const back: Id<'participants'>[] = []
      for (const index of order) {
        back.push((await undo(bill, undoIds[index])).participantId)
      }

      expect(new Set((await unitMembers(t, pizza)).get(0))).toEqual(
        new Set(back),
      )
      expect(await seatNames(t, bill.billId)).toHaveLength(3)
    }
  })

  it('someone who had taken a freed Unit does not end up sharing it', async () => {
    for (const firstBack of ['Ани', 'Вики']) {
      const t = setupConvex()
      const { bill, beer, ani } = await sharedTable(t)
      const viki = await bill.host.mutation(api.participants.add, {
        billId: bill.billId,
        name: 'Вики',
      })
      const undoIds = { Ани: await removeSeat(bill, ani) } as Record<
        string,
        Id<'removedSeats'>
      >
      await hostTakesUnits(bill, beer, [viki])
      undoIds['Вики'] = await removeSeat(bill, viki)

      await undo(bill, undoIds[firstBack])
      const second = firstBack === 'Ани' ? 'Вики' : 'Ани'
      await expect(undo(bill, undoIds[second])).rejects.toThrow(
        PARTICIPANT_MESSAGES.undoUnitChanged(second, 'Бира'),
      )
    }
  })

  it('can be removed and undone again', async () => {
    const t = setupConvex()
    const { bill, pizza, ani, bobi } = await sharedTable(t)
    const first = (await undo(bill, await removeSeat(bill, ani))).participantId
    const second = (await undo(bill, await removeSeat(bill, first)))
      .participantId
    expect(new Set((await unitMembers(t, pizza)).get(0))).toEqual(
      new Set([bobi, second]),
    )
  })
})

describe('phones after the undo', () => {
  it('the phone that sat there finds its seat under the new id and takes it again', async () => {
    const t = setupConvex()
    const { bill, ani } = await sharedTable(t)
    const phone = await joinAsGuest(t, bill, ani)

    const undoId = await removeSeat(bill, ani)
    const { participantId } = await undo(bill, undoId)

    const seen = await t.query(api.bills.getForGuest, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      sessionToken: phone.sessionToken,
      seatIds: [ani],
    })
    expect(seen.seatMerges).toEqual([
      { fromId: ani, fromName: 'Ани', intoId: participantId, restored: true },
    ])
    await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId,
      sessionToken: phone.sessionToken,
    })
    expect((await sessionOf(t, phone.sessionToken))?.participantId).toBe(
      participantId,
    )
  })

  it('a phone that covered the seat covers it again', async () => {
    const t = setupConvex()
    const { bill, ani, bobi } = await sharedTable(t)
    const phone = await joinAsGuest(t, bill, bobi, [ani])

    const undoId = await removeSeat(bill, ani)
    expect(
      (await sessionOf(t, phone.sessionToken))?.coveredParticipantIds,
    ).toEqual([])
    const { participantId } = await undo(bill, undoId)

    expect(
      (await sessionOf(t, phone.sessionToken))?.coveredParticipantIds,
    ).toEqual([participantId])
  })

  it('a Self-added seat stays its phone’s own to rename', async () => {
    const t = setupConvex()
    const { bill } = await sharedTable(t)
    const { participantId } = await t.mutation(api.guestSessions.joinAsNew, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      name: 'Вики',
      sessionToken: `session-${crypto.randomUUID()}`,
    })
    const made = await seatRow(t, participantId)

    const back = await undo(bill, await removeSeat(bill, participantId))

    expect(await seatRow(t, back.participantId)).toMatchObject({
      name: 'Вики',
      addedByGuest: true,
      creatorTokenHash: made?.creatorTokenHash,
      sortOrder: made?.sortOrder,
    })
  })

  it('„не вижда превода ти“ is open again, about the seat that is back', async () => {
    const t = setupConvex()
    const { bill, ani } = await sharedTable(t)
    const phone = await joinAsGuest(t, bill, ani)
    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      {
        billId: bill.billId,
        sessionToken: phone.sessionToken,
        otherParticipantIds: [],
      },
    )
    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId,
    })

    const undoId = await removeSeat(bill, ani)
    const { participantId } = await undo(bill, undoId)

    const request = await t.run((ctx) => ctx.db.get(requestId))
    expect(request?.payerParticipantId).toBe(participantId)
    expect(request?.rejectionSeenAt).toBeUndefined()
  })
})

describe('the undo is refused, and changes nothing', () => {
  async function refused(
    change: (
      table: Awaited<ReturnType<typeof sharedTable>>,
      t: TestConvex,
    ) => Promise<unknown>,
    message: string,
  ) {
    const t = setupConvex()
    const table = await sharedTable(t)
    const undoId = await removeSeat(table.bill, table.ani)
    await change(table, t)
    const names = await seatNames(t, table.bill.billId)
    const units = await unitMembers(t, table.pizza)
    await expect(undo(table.bill, undoId)).rejects.toThrow(message)
    expect(await seatNames(t, table.bill.billId)).toEqual(names)
    expect(await unitMembers(t, table.pizza)).toEqual(units)
  }

  it('when someone took one of the Units', () =>
    refused(
      ({ bill, beer, bobi }) => hostTakesUnits(bill, beer, [bobi]),
      PARTICIPANT_MESSAGES.undoUnitChanged('Ани', 'Бира'),
    ))

  it('when the person who shared a Unit let go of it', () =>
    refused(
      ({ bill, pizza, bobi }) =>
        bill.host.mutation(api.assignments.releaseUnit, {
          itemIds: [pizza],
          participantId: bobi,
        }),
      PARTICIPANT_MESSAGES.undoUnitChanged('Ани', 'Пица'),
    ))

  it('when a line was deleted', () =>
    refused(
      ({ bill, pizza }) =>
        bill.host.mutation(api.items.remove, { itemId: pizza }),
      PARTICIPANT_MESSAGES.undoItemChanged('Ани', 'Пица'),
    ))

  it('when the line’s count changed', () =>
    refused(
      ({ beer }, t) => t.run((ctx) => ctx.db.patch(beer, { quantity: 1 })),
      PARTICIPANT_MESSAGES.undoItemChanged('Ани', 'Бира'),
    ))

  it('when a payment was made', () =>
    refused(
      ({ bill, bobi }) =>
        bill.host.mutation(api.payments.add, {
          billId: bill.billId,
          participantId: bobi,
          amountCents: 100,
        }),
      PARTICIPANT_MESSAGES.undoMoneyChanged('Ани'),
    ))

  it('when a transfer was marked as sent', () =>
    refused(async ({ bill, bobi }, t) => {
      const phone = await joinAsGuest(t, bill, bobi)
      await t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: phone.sessionToken,
        otherParticipantIds: [],
      })
    }, PARTICIPANT_MESSAGES.undoMoneyChanged('Ани')))

  it('when the name is on the bill again', () =>
    refused(
      ({ bill }) =>
        bill.host.mutation(api.participants.add, {
          billId: bill.billId,
          name: 'ани',
        }),
      PARTICIPANT_MESSAGES.undoNameTaken('Ани'),
    ))

  it('when the bill is closed', () =>
    refused(
      ({ bill }, t) => setBillStatus(t, bill.billId, 'final'),
      GUEST_FLOW_MESSAGES.billFinalNoEdit,
    ))

  it('after five minutes', () =>
    refused(async () => {
      vi.setSystemTime(Date.now() + SEAT_UNDO_MS + 1)
    }, PARTICIPANT_MESSAGES.undoExpired))

  it('to anyone but the Host of the bill', async () => {
    const t = setupConvex()
    const { bill, ani } = await sharedTable(t)
    const undoId = await removeSeat(bill, ani)
    const other = t.withIdentity({ subject: 'user_other', name: 'Друг' })
    await other.mutation(api.bills.create, {})
    await expect(
      other.mutation(api.participants.restore, { undoId }),
    ).rejects.toThrow()
    expect(await seatNames(t, bill.billId)).not.toContain('Ани')
  })
})

describe('an unsent Reservation', () => {
  it('for the smaller table goes, so the Pay step prices the seat back in', async () => {
    const t = setupConvex()
    const { bill, water, ani, bobi } = await sharedTable(t)
    const phone = await joinAsGuest(t, bill, bobi, [ani])
    const undoId = await removeSeat(bill, ani)
    const vikiSeat = await bill.host.mutation(api.participants.add, {
      billId: bill.billId,
      name: 'Вики',
    })
    await hostTakesUnits(bill, water, [vikiSeat])
    const request = await reserve(t, {
      billId: bill.billId,
      sessionToken: phone.sessionToken,
      otherParticipantIds: [vikiSeat],
    })
    await undo(bill, undoId)
    expect((await t.run((ctx) => ctx.db.get(request.requestId)))?.status).toBe(
      'cancelled',
    )
  })
})

describe('what is kept for the undo', () => {
  const kept = (t: TestConvex) =>
    t.run((ctx) => ctx.db.query('removedSeats').collect())

  it('goes with the bill', async () => {
    const t = setupConvex()
    const { bill, ani } = await sharedTable(t)
    await removeSeat(bill, ani)
    await bill.host.mutation(api.bills.remove, { billId: bill.billId })
    expect(await kept(t)).toEqual([])
  })

  it('is swept once the time is up', async () => {
    const t = setupConvex()
    const { bill, ani, bobi } = await sharedTable(t)
    await removeSeat(bill, ani)
    vi.setSystemTime(Date.now() + SEAT_UNDO_MS + 1)
    await removeSeat(bill, bobi)
    expect((await kept(t)).map((row) => row.name)).toEqual(['Боби'])
    vi.setSystemTime(Date.now() + SEAT_UNDO_MS + 1)
    await t.mutation(internal.cleanup.run, {})
    expect(await kept(t)).toEqual([])
  })
})
