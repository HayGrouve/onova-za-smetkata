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
  it('restores Units, list order, totals, payments and refunds, handles concurrent taps, and can repeat', async () => {
    const t = setupConvex()
    const { bill, pizza, beer, ani, bobi } = await sharedTable(t)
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
    const listed = async () =>
      (
        await bill.host.query(api.bills.get, { billId: bill.billId })
      ).participants.map((seat) => seat.name)

    const before = await t.run((ctx) => ctx.db.get(bill.billId))
    const beerBefore = await unitMembers(t, beer)
    const names = await seatNames(t, bill.billId)
    const listedBefore = await listed()

    const undoId = await removeSeat(bill, ani)
    expect(await seatNames(t, bill.billId)).not.toContain('Ани')

    // A repeated tap gives the same seat, once.
    const [first, second] = await Promise.all([
      undo(bill, undoId),
      undo(bill, undoId),
    ])
    expect(second).toEqual(first)
    const back = first.participantId

    expect(await seatNames(t, bill.billId)).toEqual(names)
    expect(await listed()).toEqual(listedBefore)
    expect((await unitMembers(t, pizza)).get(0)).toHaveLength(2)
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
    expect(
      (await paymentsFor(t, back)).map((row) => ({
        cents: row.amountCents,
        paidAt: row.paidAt,
        to: row.refundToParticipantId,
      })),
    ).toEqual([
      { cents: 500, paidAt: 1_500, to: undefined },
      { cents: -500, paidAt: 500, to: back },
    ])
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

    // Can be removed and undone again.
    const again = (await undo(bill, await removeSeat(bill, back))).participantId
    expect(new Set((await unitMembers(t, pizza)).get(0))).toEqual(
      new Set([bobi, again]),
    )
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
})

describe('phones and reservations after the undo', () => {
  it('reconnects the phone via seatMerges and reopens its rejected transfer on the restored seat', async () => {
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

    const request = await t.run((ctx) => ctx.db.get(requestId))
    expect(request?.payerParticipantId).toBe(participantId)
    expect(request?.rejectionSeenAt).toBeUndefined()
  })

  it('restores Covered seats, preserves Self-added creator rights, and cancels stale unsent Reservations', async () => {
    const t = setupConvex()
    const { bill, water, ani, bobi } = await sharedTable(t)
    const coveringPhone = await joinAsGuest(t, bill, bobi, [ani])

    const aniUndoId = await removeSeat(bill, ani)
    expect(
      (await sessionOf(t, coveringPhone.sessionToken))?.coveredParticipantIds,
    ).toEqual([])

    // Self-added seat: preserves addedByGuest, creatorTokenHash, sortOrder across undo.
    const { participantId: viki } = await t.mutation(
      api.guestSessions.joinAsNew,
      {
        billId: bill.billId,
        shareToken: bill.shareToken,
        name: 'Вики',
        sessionToken: `session-${crypto.randomUUID()}`,
      },
    )
    const vikiMade = await seatRow(t, viki)
    const vikiRestored = await undo(bill, await removeSeat(bill, viki))
    expect(await seatRow(t, vikiRestored.participantId)).toMatchObject({
      name: 'Вики',
      addedByGuest: true,
      creatorTokenHash: vikiMade?.creatorTokenHash,
      sortOrder: vikiMade?.sortOrder,
    })

    // Unsent Reservation for the smaller table is cancelled when Ани returns.
    await hostTakesUnits(bill, water, [vikiRestored.participantId])
    const request = await reserve(t, {
      billId: bill.billId,
      sessionToken: coveringPhone.sessionToken,
      otherParticipantIds: [vikiRestored.participantId],
    })

    const { participantId: aniBack } = await undo(bill, aniUndoId)
    expect(
      (await sessionOf(t, coveringPhone.sessionToken))?.coveredParticipantIds,
    ).toEqual([aniBack])
    expect((await t.run((ctx) => ctx.db.get(request.requestId)))?.status).toBe(
      'cancelled',
    )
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

  it('refuses undo without mutating when Units, items, or money changed', async () => {
    await refused(
      ({ bill, beer, bobi }) => hostTakesUnits(bill, beer, [bobi]),
      PARTICIPANT_MESSAGES.undoUnitChanged('Ани', 'Бира'),
    )
    await refused(
      ({ bill, pizza, bobi }) =>
        bill.host.mutation(api.assignments.releaseUnit, {
          itemIds: [pizza],
          participantId: bobi,
        }),
      PARTICIPANT_MESSAGES.undoUnitChanged('Ани', 'Пица'),
    )
    await refused(
      ({ bill, pizza }) =>
        bill.host.mutation(api.items.remove, { itemId: pizza }),
      PARTICIPANT_MESSAGES.undoItemChanged('Ани', 'Пица'),
    )
    await refused(
      ({ beer }, t) => t.run((ctx) => ctx.db.patch(beer, { quantity: 1 })),
      PARTICIPANT_MESSAGES.undoItemChanged('Ани', 'Бира'),
    )
    await refused(
      ({ bill, bobi }) =>
        bill.host.mutation(api.payments.add, {
          billId: bill.billId,
          participantId: bobi,
          amountCents: 100,
        }),
      PARTICIPANT_MESSAGES.undoMoneyChanged('Ани'),
    )
    await refused(async ({ bill, bobi }, t) => {
      const phone = await joinAsGuest(t, bill, bobi)
      await t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: phone.sessionToken,
        otherParticipantIds: [],
      })
    }, PARTICIPANT_MESSAGES.undoMoneyChanged('Ани'))
  })

  it('refuses undo on name clash, closed bill, 5-minute expiry, or non-Host caller', async () => {
    await refused(
      ({ bill }) =>
        bill.host.mutation(api.participants.add, {
          billId: bill.billId,
          name: 'ани',
        }),
      PARTICIPANT_MESSAGES.undoNameTaken('Ани'),
    )
    await refused(
      ({ bill }, t) => setBillStatus(t, bill.billId, 'final'),
      GUEST_FLOW_MESSAGES.billFinalNoEdit,
    )
    await refused(async () => {
      vi.setSystemTime(Date.now() + SEAT_UNDO_MS + 1)
    }, PARTICIPANT_MESSAGES.undoExpired)

    // Non-Host cannot restore.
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

describe('what is kept for the undo', () => {
  const kept = (t: TestConvex) =>
    t.run((ctx) => ctx.db.query('removedSeats').collect())

  it('is deleted with the bill and swept once the undo window expires', async () => {
    const t = setupConvex()
    const { bill, ani } = await sharedTable(t)
    await removeSeat(bill, ani)
    await bill.host.mutation(api.bills.remove, { billId: bill.billId })
    expect(await kept(t)).toEqual([])

    const t2 = setupConvex()
    const { bill: bill2, ani: ani2, bobi: bobi2 } = await sharedTable(t2)
    await removeSeat(bill2, ani2)
    vi.setSystemTime(Date.now() + SEAT_UNDO_MS + 1)
    await removeSeat(bill2, bobi2)
    expect((await kept(t2)).map((row) => row.name)).toEqual(['Боби'])
    vi.setSystemTime(Date.now() + SEAT_UNDO_MS + 1)
    await t2.mutation(internal.cleanup.run, {})
    expect(await kept(t2)).toEqual([])
  })
})
