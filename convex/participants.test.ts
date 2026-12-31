// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { COMBINED_PAYMENT_MESSAGES } from '../shared/combined-payment-messages'
import {
  GUEST_FLOW_MESSAGES,
  SEAT_MERGE_MESSAGES,
} from '../shared/guest-flow-messages'
import {
  hostTakesUnits,
  joinAsGuest,
  paymentsFor,
  seedBill,
  setBillStatus,
  setupConvex,
  unitMembers,
} from './test.setup'
import type { TestConvex } from './test.setup'
import { GUEST_SESSION_TTL_MS } from '../shared/validation/constants'

afterEach(() => {
  vi.useRealTimers()
})

describe('recent names and renaming', () => {
  it('lists recent names newest-first without duplicates, ignores self-added seats, and falls back on legacy bills', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const older = await seedBill(t, { guests: ['Ани', 'Боби'] })
    await t.run((ctx) =>
      ctx.db.patch(older.billId, { listParticipantNames: undefined }),
    )
    const hostName = (await t.run((ctx) => ctx.db.get(older.hostSeat)))?.name
    expect(
      await older.host.query(api.participants.listRecentNames, {}),
    ).toEqual([hostName, 'Ани', 'Боби'])

    vi.setSystemTime(Date.now() + 60_000)
    const newer = await seedBill(t, { guests: ['Вики', 'боби', 'Гошо'] })
    await t.mutation(api.guestSessions.joinAsNew, {
      billId: newer.billId,
      shareToken: newer.shareToken,
      name: 'Ванката',
      sessionToken: `session-${crypto.randomUUID()}`,
    })

    const names = await older.host.query(api.participants.listRecentNames, {})
    expect(names).toEqual([hostName, 'Вики', 'боби', 'Гошо', 'Ани'])
    expect(names).not.toContain('Ванката')
    expect(
      await older.host.query(api.participants.listRecentNames, { limit: 2 }),
    ).toEqual([hostName, 'Вики'])
  })

  it('renames a seat uniquely, only by the Host and only on a draft', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби'] })
    await expect(
      t
        .withIdentity({ subject: 'user_stranger' })
        .mutation(api.participants.rename, {
          participantId: bill.seats['Ани'],
          name: 'Анна',
        }),
    ).rejects.toThrow()

    await bill.host.mutation(api.participants.rename, {
      participantId: bill.seats['Ани'],
      name: 'Анна',
    })
    expect((await t.run((ctx) => ctx.db.get(bill.seats['Ани'])))!.name).toBe(
      'Анна',
    )
    await expect(
      bill.host.mutation(api.participants.rename, {
        participantId: bill.seats['Ани'],
        name: 'боби',
      }),
    ).rejects.toThrow()

    await setBillStatus(t, bill.billId, 'final')
    await expect(
      bill.host.mutation(api.participants.rename, {
        participantId: bill.seats['Ани'],
        name: 'Анита',
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.billFinalNoEdit)
  })
})

describe('the Host merges two seats of one person', () => {
  async function seedTwoSeats(t: TestConvex) {
    return await seedBill(t, {
      guests: ['Иван', 'Ванката', 'Ани'],
      items: [
        { name: 'Бира', unitPriceCents: 300, quantity: 2 },
        { name: 'Салата', unitPriceCents: 600, quantity: 1 },
      ],
    })
  }

  async function rowsOf(t: TestConvex, participantId: Id<'participants'>) {
    return await t.run((ctx) =>
      ctx.db
        .query('itemAssignments')
        .withIndex('by_participantId', (q) =>
          q.eq('participantId', participantId),
        )
        .collect(),
    )
  }

  it('moves Units and payments into the kept seat; a Unit both share counts once', async () => {
    const t = setupConvex()
    const bill = await seedTwoSeats(t)
    const [beer, salad] = bill.itemIds
    const { Иван: ivan, Ванката: vanka, Ани: ani } = bill.seats
    await hostTakesUnits(bill, beer, [vanka])
    for (const participantId of [ivan, vanka, ani]) {
      await bill.host.mutation(api.assignments.joinUnit, {
        itemId: salad,
        unitIndex: 0,
        participantId,
      })
    }
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: vanka,
      amountCents: 200,
    })

    await bill.host.mutation(api.participants.merge, {
      fromId: vanka,
      intoId: ivan,
    })

    expect(await t.run((ctx) => ctx.db.get(vanka))).toBeNull()
    expect(await unitMembers(t, beer)).toEqual(new Map([[0, [ivan]]]))
    expect(new Set((await unitMembers(t, salad)).get(0))).toEqual(
      new Set([ivan, ani]),
    )
    expect(await rowsOf(t, ivan)).toHaveLength(2)
    expect(await paymentsFor(t, ivan)).toEqual([
      expect.objectContaining({ amountCents: 200 }),
    ])
  })

  it('keeps an open rejected-transfer notice alive across merges until the merged seat is paid', async () => {
    const cases: Array<{
      from: string
      into: string
      cash: Record<string, number>
    }> = [
      { from: 'Ванката', into: 'Иван', cash: { Ани: 300, Иван: 300 } },
      { from: 'Ани', into: 'Иван', cash: { Ванката: 300, Иван: 300 } },
      { from: 'Ани', into: 'Ванката', cash: { Ванката: 600 } },
    ]
    for (const { from, into, cash } of cases) {
      const t = setupConvex()
      const bill = await seedTwoSeats(t)
      const { Ванката: vanka, Ани: ani } = bill.seats
      await hostTakesUnits(bill, bill.itemIds[0], [vanka, ani])
      const phone = await joinAsGuest(t, bill, vanka, [ani])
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
      const notice = () =>
        t.query(api.combinedPayments.getRejectedForGuest, {
          billId: bill.billId,
          sessionToken: phone.sessionToken,
        })

      await bill.host.mutation(api.participants.merge, {
        fromId: bill.seats[from],
        intoId: bill.seats[into],
      })
      for (const [name, amountCents] of Object.entries(cash)) {
        expect(await notice()).toEqual({ requestId, totalCents: 600 })
        await bill.host.mutation(api.payments.add, {
          billId: bill.billId,
          participantId: bill.seats[name],
          amountCents,
        })
      }
      expect(await notice()).toBeNull()
    }
  })

  it('migrates a holding phone to the kept seat, or drops it when kept seat is held or is the Host seat', async () => {
    // 1. Free kept seat: phone migrates to it.
    const t1 = setupConvex()
    const bill1 = await seedTwoSeats(t1)
    const vanka1 = await joinAsGuest(t1, bill1, bill1.seats['Ванката'])
    await bill1.host.mutation(api.participants.merge, {
      fromId: bill1.seats['Ванката'],
      intoId: bill1.seats['Иван'],
    })
    expect(
      await t1.query(api.guestSessions.listActiveForBill, {
        billId: bill1.billId,
        shareToken: bill1.shareToken,
      }),
    ).toEqual([{ participantId: bill1.seats['Иван'] }])
    await t1.mutation(api.guestSessions.heartbeat, {
      billId: bill1.billId,
      participantId: bill1.seats['Иван'],
      sessionToken: vanka1.sessionToken,
    })

    // 2. Kept seat already held: merged-away phone lets go.
    const t2 = setupConvex()
    const bill2 = await seedTwoSeats(t2)
    const vanka2 = await joinAsGuest(t2, bill2, bill2.seats['Ванката'])
    await joinAsGuest(t2, bill2, bill2.seats['Иван'])
    await bill2.host.mutation(api.participants.merge, {
      fromId: bill2.seats['Ванката'],
      intoId: bill2.seats['Иван'],
    })
    expect(
      await t2.query(api.guestSessions.listActiveForBill, {
        billId: bill2.billId,
        shareToken: bill2.shareToken,
      }),
    ).toEqual([{ participantId: bill2.seats['Иван'] }])
    await expect(
      t2.mutation(api.guestSessions.heartbeat, {
        billId: bill2.billId,
        participantId: bill2.seats['Иван'],
        sessionToken: vanka2.sessionToken,
      }),
    ).rejects.toThrow()

    // 3. Merged into Host seat: phone lets go and no phone covers the Host.
    const t3 = setupConvex()
    const bill3 = await seedBill(t3, { guests: ['Иван', 'Ванката', 'Ани'] })
    const { Ванката: vanka3, Ани: ani3, Иван: ivan3 } = bill3.seats
    const ivanPhone = await joinAsGuest(t3, bill3, ivan3)
    await joinAsGuest(t3, bill3, ani3, [vanka3])
    await bill3.host.mutation(api.participants.merge, {
      fromId: vanka3,
      intoId: bill3.hostSeat,
    })
    await bill3.host.mutation(api.participants.merge, {
      fromId: ivan3,
      intoId: bill3.hostSeat,
    })
    expect(
      await t3.query(api.guestSessions.listActiveForBill, {
        billId: bill3.billId,
        shareToken: bill3.shareToken,
      }),
    ).toEqual([{ participantId: ani3 }])
    await expect(
      t3.mutation(api.guestSessions.heartbeat, {
        billId: bill3.billId,
        participantId: bill3.hostSeat,
        sessionToken: ivanPhone.sessionToken,
      }),
    ).rejects.toThrow()
  })

  it('updates covered seats on merge: transfers, drops conflicts, resets Host-freed covers, and avoids self-cover', async () => {
    // 1. Covering phone covers the kept seat instead.
    const t1 = setupConvex()
    const b1 = await seedBill(t1, { guests: ['Иван', 'Ванката', 'Ани'] })
    await joinAsGuest(t1, b1, b1.seats['Ани'], [b1.seats['Ванката']])
    await b1.host.mutation(api.participants.merge, {
      fromId: b1.seats['Ванката'],
      intoId: b1.seats['Иван'],
    })
    expect(
      await t1.query(api.guestSessions.listActiveForBill, {
        billId: b1.billId,
        shareToken: b1.shareToken,
      }),
    ).toEqual(
      expect.arrayContaining([
        { participantId: b1.seats['Ани'] },
        {
          participantId: b1.seats['Иван'],
          heldByParticipantId: b1.seats['Ани'],
        },
      ]),
    )

    // 2. Cover drops when another phone already holds the kept seat.
    const t2 = setupConvex()
    const b2 = await seedBill(t2, { guests: ['Иван', 'Ванката', 'Ани'] })
    await joinAsGuest(t2, b2, b2.seats['Ани'], [b2.seats['Ванката']])
    await joinAsGuest(t2, b2, b2.seats['Иван'])
    await b2.host.mutation(api.participants.merge, {
      fromId: b2.seats['Ванката'],
      intoId: b2.seats['Иван'],
    })
    const active2 = await t2.query(api.guestSessions.listActiveForBill, {
      billId: b2.billId,
      shareToken: b2.shareToken,
    })
    expect(active2).toHaveLength(2)
    expect(active2).toEqual(
      expect.arrayContaining([
        { participantId: b2.seats['Ани'] },
        { participantId: b2.seats['Иван'] },
      ]),
    )

    // 3. Merge clears Host-freed cover restriction on kept seat.
    const t3 = setupConvex()
    const b3 = await seedBill(t3, { guests: ['Ани', 'Боби', 'Дани'] })
    const p3 = await joinAsGuest(t3, b3, b3.seats['Ани'], [b3.seats['Дани']])
    await b3.host.mutation(api.guestSessions.freeSeat, {
      participantId: b3.seats['Дани'],
    })
    const coverDani = () =>
      t3.mutation(api.guestSessions.updateCoveredSeats, {
        billId: b3.billId,
        sessionToken: p3.sessionToken,
        coveredParticipantIds: [b3.seats['Дани']],
      })
    await expect(coverDani()).rejects.toThrow(
      GUEST_FLOW_MESSAGES.coverFreedByHost,
    )
    await b3.host.mutation(api.participants.merge, {
      fromId: b3.seats['Боби'],
      intoId: b3.seats['Дани'],
    })
    await coverDani()

    // 4. Freed cover merged into phone's own seat keeps phone on its seat when reclaiming.
    const t4 = setupConvex()
    const b4 = await seedBill(t4, { guests: ['Ани', 'Боби'] })
    const p4 = await joinAsGuest(t4, b4, b4.seats['Ани'], [b4.seats['Боби']])
    await b4.host.mutation(api.guestSessions.freeSeat, {
      participantId: b4.seats['Боби'],
    })
    await b4.host.mutation(api.participants.merge, {
      fromId: b4.seats['Боби'],
      intoId: b4.seats['Ани'],
    })
    await t4.mutation(api.guestSessions.claim, {
      billId: b4.billId,
      shareToken: b4.shareToken,
      participantId: b4.seats['Ани'],
      sessionToken: p4.sessionToken,
      coveredParticipantIds: [],
    })
    const s4 = await t4.run((ctx) =>
      ctx.db
        .query('guestSessions')
        .withIndex('by_billId', (q) => q.eq('billId', b4.billId))
        .filter((q) => q.eq(q.field('sessionToken'), p4.sessionToken))
        .first(),
    )
    expect(s4?.participantId).toBe(b4.seats['Ани'])

    // 5. Lapsed phone on kept seat never ends up covering its own seat.
    vi.useFakeTimers({ toFake: ['Date'] })
    const t5 = setupConvex()
    const b5 = await seedBill(t5, { guests: ['Иван', 'Ванката'] })
    const p5 = await joinAsGuest(t5, b5, b5.seats['Иван'], [
      b5.seats['Ванката'],
    ])
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    await b5.host.mutation(api.participants.merge, {
      fromId: b5.seats['Ванката'],
      intoId: b5.seats['Иван'],
    })
    const s5 = await t5.run((ctx) =>
      ctx.db
        .query('guestSessions')
        .withIndex('by_billId', (q) => q.eq('billId', b5.billId))
        .filter((q) => q.eq(q.field('sessionToken'), p5.sessionToken))
        .first(),
    )
    expect(s5?.participantId).toBe(b5.seats['Иван'])
    expect(s5?.coveredParticipantIds).toEqual([])
  })

  it('reveals merge history and transitive chains only for the affected seatIds', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Мими', 'Мари', 'Мария'] })
    const { Мими: mimi, Мари: mari, Мария: maria } = bill.seats
    await bill.host.mutation(api.participants.merge, {
      fromId: mimi,
      intoId: mari,
    })
    const forPhone = (seatIds?: string[]) =>
      t.query(api.bills.getForGuest, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        seatIds,
      })

    expect((await forPhone([mimi])).seatMerges).toEqual([
      { fromId: mimi, fromName: 'Мими', intoId: mari },
    ])
    expect((await forPhone()).seatMerges).toEqual([])
    expect((await forPhone([mari])).seatMerges).toEqual([])

    await bill.host.mutation(api.participants.merge, {
      fromId: mari,
      intoId: maria,
    })
    expect((await forPhone([mimi])).seatMerges.map((m) => m.intoId)).toEqual([
      mari,
      maria,
    ])
  })

  it('refuses merging when a Sent transfer is pending, when merging the Host seat away, or when moving paid money into the Host seat', async () => {
    const t = setupConvex()
    const bill = await seedTwoSeats(t)
    const { Иван: ivan, Ванката: vanka } = bill.seats
    await hostTakesUnits(bill, bill.itemIds[0], [ivan, vanka])

    // Sent transfer blocks merge in either direction.
    const ivanPhone = await joinAsGuest(t, bill, ivan)
    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      {
        billId: bill.billId,
        sessionToken: ivanPhone.sessionToken,
        otherParticipantIds: [],
      },
    )
    for (const [fromId, intoId] of [
      [vanka, ivan],
      [ivan, vanka],
    ]) {
      await expect(
        bill.host.mutation(api.participants.merge, { fromId, intoId }),
      ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.participantHasTransfer)
    }
    expect(await t.run((ctx) => ctx.db.get(vanka))).not.toBeNull()
    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId,
    })

    // Host seat can never merge away.
    await expect(
      bill.host.mutation(api.participants.merge, {
        fromId: bill.hostSeat,
        intoId: ivan,
      }),
    ).rejects.toThrow(SEAT_MERGE_MESSAGES.hostSeatAway)

    // Paid seat cannot merge into the Host seat (where money wouldn't count), but can merge into a Guest seat.
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: vanka,
      amountCents: 200,
    })
    await expect(
      bill.host.mutation(api.participants.merge, {
        fromId: vanka,
        intoId: bill.hostSeat,
      }),
    ).rejects.toThrow(SEAT_MERGE_MESSAGES.paidIntoHost('Ванката'))
    expect(await paymentsFor(t, vanka)).toHaveLength(1)

    await bill.host.mutation(api.participants.merge, {
      fromId: vanka,
      intoId: ivan,
    })
    expect(await paymentsFor(t, ivan)).toHaveLength(1)

    // Unpaid seat can merge into the Host seat.
    await bill.host.mutation(api.participants.merge, {
      fromId: bill.seats['Ани'],
      intoId: bill.hostSeat,
    })
    expect(await t.run((ctx) => ctx.db.get(bill.seats['Ани']))).toBeNull()
  })

  it('allows merges only by the Host, only on a draft, and never into the same seat', async () => {
    const t = setupConvex()
    const bill = await seedTwoSeats(t)
    const args = { fromId: bill.seats['Ванката'], intoId: bill.seats['Иван'] }
    await expect(
      t
        .withIdentity({ subject: 'user_stranger' })
        .mutation(api.participants.merge, args),
    ).rejects.toThrow()
    await expect(
      bill.host.mutation(api.participants.merge, {
        fromId: args.intoId,
        intoId: args.intoId,
      }),
    ).rejects.toThrow(SEAT_MERGE_MESSAGES.sameSeat)
    await setBillStatus(t, bill.billId, 'final')
    await expect(
      bill.host.mutation(api.participants.merge, args),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.billFinalNoEdit)
  })
})
