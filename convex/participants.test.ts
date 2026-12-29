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

describe('recent names', () => {
  it('lists names from the newest bills first, each name once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const older = await seedBill(t, { guests: ['Ани', 'Боби'] })
    vi.setSystemTime(Date.now() + 60_000)
    await seedBill(t, { guests: ['Вики', 'боби', 'Гошо'] })
    const hostName = (await t.run((ctx) => ctx.db.get(older.hostSeat)))?.name

    const names = await older.host.query(api.participants.listRecentNames, {})

    expect(names).toEqual([hostName, 'Вики', 'боби', 'Гошо', 'Ани'])
    expect(
      await older.host.query(api.participants.listRecentNames, { limit: 2 }),
    ).toEqual([hostName, 'Вики'])
  })

  it('still reads the seats of a bill that predates stored names', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби'] })
    await t.run((ctx) =>
      ctx.db.patch(bill.billId, { listParticipantNames: undefined }),
    )
    const hostName = (await t.run((ctx) => ctx.db.get(bill.hostSeat)))?.name

    expect(await bill.host.query(api.participants.listRecentNames, {})).toEqual(
      [hostName, 'Ани', 'Боби'],
    )
  })
})

describe('recent names leave out Self-added seats', () => {
  it('names Guests typed in themselves never show up in the Host’s quick-add list', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани'] })
    await t.mutation(api.guestSessions.joinAsNew, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      name: 'Ванката',
      sessionToken: `session-${crypto.randomUUID()}`,
    })
    const names = await bill.host.query(api.participants.listRecentNames, {})
    expect(names).toContain('Ани')
    expect(names).not.toContain('Ванката')
  })
})

describe('the Host renames a seat', () => {
  it('renames any seat, never to a name another seat has', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби'] })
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
  })

  it('only the Host, and only on a draft', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    await expect(
      t
        .withIdentity({ subject: 'user_stranger' })
        .mutation(api.participants.rename, {
          participantId: bill.seats['Ани'],
          name: 'Анна',
        }),
    ).rejects.toThrow()
    await setBillStatus(t, bill.billId, 'final')
    await expect(
      bill.host.mutation(api.participants.rename, {
        participantId: bill.seats['Ани'],
        name: 'Анна',
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.billFinalNoEdit)
  })
})

describe('the Host merges two seats of one person', () => {
  async function seedTwoSeats(t: TestConvex) {
    const bill = await seedBill(t, {
      guests: ['Иван', 'Ванката', 'Ани'],
      items: [
        { name: 'Бира', unitPriceCents: 300, quantity: 2 },
        { name: 'Салата', unitPriceCents: 600, quantity: 1 },
      ],
    })
    return bill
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
    // Ванката took a beer; both are on the salad with Ани.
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

  describe('while a rejected transfer is still open', () => {
    /** Вања's phone paid for Ванката and Ани; the Host did not see the money. */
    async function rejectedForTwo(t: TestConvex) {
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
      return { bill, phone, notice, requestId }
    }

    // The merged seat is paid last: until then the notice is still open.
    it.each([
      { from: 'Ванката', into: 'Иван', cash: { Ани: 300, Иван: 300 } },
      { from: 'Ани', into: 'Иван', cash: { Ванката: 300, Иван: 300 } },
      { from: 'Ани', into: 'Ванката', cash: { Ванката: 600 } },
    ])(
      '$from merged into $into: the phone hears about it until it is paid',
      async ({ from, into, cash }) => {
        const t = setupConvex()
        const { bill, notice, requestId } = await rejectedForTwo(t)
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
      },
    )
  })

  it('the phone holding the merged-away seat now holds the kept seat', async () => {
    const t = setupConvex()
    const bill = await seedTwoSeats(t)
    const vanka = await joinAsGuest(t, bill, bill.seats['Ванката'])
    await bill.host.mutation(api.participants.merge, {
      fromId: bill.seats['Ванката'],
      intoId: bill.seats['Иван'],
    })
    expect(
      await t.query(api.guestSessions.listActiveForBill, {
        billId: bill.billId,
        shareToken: bill.shareToken,
      }),
    ).toEqual([{ participantId: bill.seats['Иван'] }])
    await t.mutation(api.guestSessions.heartbeat, {
      billId: bill.billId,
      participantId: bill.seats['Иван'],
      sessionToken: vanka.sessionToken,
    })
  })

  it('the phone lets go instead when another phone holds the kept seat', async () => {
    const t = setupConvex()
    const bill = await seedTwoSeats(t)
    const vanka = await joinAsGuest(t, bill, bill.seats['Ванката'])
    await joinAsGuest(t, bill, bill.seats['Иван'])
    await bill.host.mutation(api.participants.merge, {
      fromId: bill.seats['Ванката'],
      intoId: bill.seats['Иван'],
    })
    expect(
      await t.query(api.guestSessions.listActiveForBill, {
        billId: bill.billId,
        shareToken: bill.shareToken,
      }),
    ).toEqual([{ participantId: bill.seats['Иван'] }])
    await expect(
      t.mutation(api.guestSessions.heartbeat, {
        billId: bill.billId,
        participantId: bill.seats['Иван'],
        sessionToken: vanka.sessionToken,
      }),
    ).rejects.toThrow()
  })

  it('merged into the Host seat, the phone lets go and no phone covers the Host', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Иван', 'Ванката', 'Ани'] })
    const { Ванката: vanka, Ани: ani, Иван: ivan } = bill.seats
    const ivanPhone = await joinAsGuest(t, bill, ivan)
    await joinAsGuest(t, bill, ani, [vanka])
    await bill.host.mutation(api.participants.merge, {
      fromId: vanka,
      intoId: bill.hostSeat,
    })
    await bill.host.mutation(api.participants.merge, {
      fromId: ivan,
      intoId: bill.hostSeat,
    })
    expect(
      await t.query(api.guestSessions.listActiveForBill, {
        billId: bill.billId,
        shareToken: bill.shareToken,
      }),
    ).toEqual([{ participantId: ani }])
    await expect(
      t.mutation(api.guestSessions.heartbeat, {
        billId: bill.billId,
        participantId: bill.hostSeat,
        sessionToken: ivanPhone.sessionToken,
      }),
    ).rejects.toThrow()
  })

  it('the bill remembers the merge, so that phone is told which seat it became', async () => {
    const t = setupConvex()
    const bill = await seedTwoSeats(t)
    await bill.host.mutation(api.participants.merge, {
      fromId: bill.seats['Ванката'],
      intoId: bill.seats['Иван'],
    })
    const forPhone = (seatIds?: string[]) =>
      t.query(api.bills.getForGuest, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        seatIds,
      })
    expect((await forPhone([bill.seats['Ванката']])).seatMerges).toEqual([
      {
        fromId: bill.seats['Ванката'],
        fromName: 'Ванката',
        intoId: bill.seats['Иван'],
      },
    ])
    // Every other link holder learns nothing about the table's merges.
    expect((await forPhone()).seatMerges).toEqual([])
    expect((await forPhone([bill.seats['Иван']])).seatMerges).toEqual([])
  })

  it('a chain of merges comes back whole for the first seat', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Мими', 'Мари', 'Мария'] })
    const { Мими: mimi, Мари: mari, Мария: maria } = bill.seats
    await bill.host.mutation(api.participants.merge, {
      fromId: mimi,
      intoId: mari,
    })
    await bill.host.mutation(api.participants.merge, {
      fromId: mari,
      intoId: maria,
    })
    const forGuest = await t.query(api.bills.getForGuest, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      seatIds: [mimi],
    })
    expect(forGuest.seatMerges.map((merge) => merge.intoId)).toEqual([
      mari,
      maria,
    ])
  })

  it('a phone covering the merged-away seat covers the kept seat instead', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Иван', 'Ванката', 'Ани'] })
    const { Иван: ivan, Ванката: vanka, Ани: ani } = bill.seats
    await joinAsGuest(t, bill, ani, [vanka])
    await bill.host.mutation(api.participants.merge, {
      fromId: vanka,
      intoId: ivan,
    })
    expect(
      await t.query(api.guestSessions.listActiveForBill, {
        billId: bill.billId,
        shareToken: bill.shareToken,
      }),
    ).toEqual(
      expect.arrayContaining([
        { participantId: ani },
        { participantId: ivan, heldByParticipantId: ani },
      ]),
    )
  })

  it('a merge is a fresh decision: what the Host freed from either seat no longer holds a phone back', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби', 'Дани'] })
    const { Ани: ani, Боби: bobi, Дани: dani } = bill.seats
    const phone = await joinAsGuest(t, bill, ani, [dani])
    await bill.host.mutation(api.guestSessions.freeSeat, {
      participantId: dani,
    })
    const cover = () =>
      t.mutation(api.guestSessions.updateCoveredSeats, {
        billId: bill.billId,
        sessionToken: phone.sessionToken,
        coveredParticipantIds: [dani],
      })
    await expect(cover()).rejects.toThrow(GUEST_FLOW_MESSAGES.coverFreedByHost)
    await bill.host.mutation(api.participants.merge, {
      fromId: bobi,
      intoId: dani,
    })
    await cover()
  })

  it('a phone whose freed cover is merged into its own seat stays on it when it comes back', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби'] })
    const { Ани: ani, Боби: bobi } = bill.seats
    const phone = await joinAsGuest(t, bill, ani, [bobi])
    await bill.host.mutation(api.guestSessions.freeSeat, {
      participantId: bobi,
    })
    await bill.host.mutation(api.participants.merge, {
      fromId: bobi,
      intoId: ani,
    })
    // The phone opens the link again.
    await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: ani,
      sessionToken: phone.sessionToken,
      coveredParticipantIds: [],
    })
    const session = await t.run((ctx) =>
      ctx.db
        .query('guestSessions')
        .withIndex('by_billId', (q) => q.eq('billId', bill.billId))
        .filter((q) => q.eq(q.field('sessionToken'), phone.sessionToken))
        .first(),
    )
    expect(session?.participantId).toBe(ani)
  })

  it('a phone that slept on the kept seat never ends up covering its own seat', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Иван', 'Ванката'] })
    const { Иван: ivan, Ванката: vanka } = bill.seats
    const phone = await joinAsGuest(t, bill, ivan, [vanka])
    // Lapsed, so nothing counts the kept seat as taken.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    await bill.host.mutation(api.participants.merge, {
      fromId: vanka,
      intoId: ivan,
    })
    const session = await t.run((ctx) =>
      ctx.db
        .query('guestSessions')
        .withIndex('by_billId', (q) => q.eq('billId', bill.billId))
        .filter((q) => q.eq(q.field('sessionToken'), phone.sessionToken))
        .first(),
    )
    expect(session?.participantId).toBe(ivan)
    expect(session?.coveredParticipantIds).toEqual([])
    vi.useRealTimers()
  })

  it('the cover just goes when another phone already holds the kept seat', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Иван', 'Ванката', 'Ани'] })
    const { Иван: ivan, Ванката: vanka, Ани: ani } = bill.seats
    await joinAsGuest(t, bill, ani, [vanka])
    await joinAsGuest(t, bill, ivan)
    await bill.host.mutation(api.participants.merge, {
      fromId: vanka,
      intoId: ivan,
    })
    const active = await t.query(api.guestSessions.listActiveForBill, {
      billId: bill.billId,
      shareToken: bill.shareToken,
    })
    expect(active).toHaveLength(2)
    expect(active).toEqual(
      expect.arrayContaining([{ participantId: ani }, { participantId: ivan }]),
    )
  })

  it('is refused while a Sent transfer pays for either seat', async () => {
    const t = setupConvex()
    const bill = await seedTwoSeats(t)
    const { Иван: ivan, Ванката: vanka } = bill.seats
    await hostTakesUnits(bill, bill.itemIds[0], [ivan, vanka])
    const ivanPhone = await joinAsGuest(t, bill, ivan)
    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ivanPhone.sessionToken,
      otherParticipantIds: [],
    })

    for (const [fromId, intoId] of [
      [vanka, ivan],
      [ivan, vanka],
    ]) {
      await expect(
        bill.host.mutation(api.participants.merge, { fromId, intoId }),
      ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.participantHasTransfer)
    }
    expect(await t.run((ctx) => ctx.db.get(vanka))).not.toBeNull()
  })

  it('the Host seat may take a seat in but never merges away', async () => {
    const t = setupConvex()
    const bill = await seedTwoSeats(t)
    await expect(
      bill.host.mutation(api.participants.merge, {
        fromId: bill.hostSeat,
        intoId: bill.seats['Иван'],
      }),
    ).rejects.toThrow(SEAT_MERGE_MESSAGES.hostSeatAway)
    await bill.host.mutation(api.participants.merge, {
      fromId: bill.seats['Ванката'],
      intoId: bill.hostSeat,
    })
    expect(await t.run((ctx) => ctx.db.get(bill.seats['Ванката']))).toBeNull()
  })

  it('a seat with a payment never merges into the Host seat, where the money would not count', async () => {
    const t = setupConvex()
    const bill = await seedTwoSeats(t)
    const vanka = bill.seats['Ванката']
    await hostTakesUnits(bill, bill.itemIds[0], [vanka])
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
    // Into a Guest seat the payment moves along.
    await bill.host.mutation(api.participants.merge, {
      fromId: vanka,
      intoId: bill.seats['Иван'],
    })
    expect(await paymentsFor(t, bill.seats['Иван'])).toHaveLength(1)
  })

  it('only the Host, only on a draft, and never a seat into itself', async () => {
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
