// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from './_generated/api'
import { CLAIM_MESSAGES } from '../shared/claim-messages'
import { GUEST_FLOW_MESSAGES } from '../shared/guest-flow-messages'
import { GUEST_SESSION_TTL_MS } from '../shared/validation/constants'
import {
  hostTakesUnits,
  joinAsGuest,
  seedBill,
  setBillStatus,
  setupConvex,
  unitMembers,
} from './test.setup'

afterEach(() => {
  vi.useRealTimers()
})

/** „Бира“ printed on two lines: one Claim group of four Units. */
const twoBeerLines = [
  { name: 'Бира', unitPriceCents: 300, quantity: 2 },
  { name: 'Бира', unitPriceCents: 300, quantity: 2 },
]

describe('taking, releasing, and sharing Units', () => {
  it('claims distinct Units across a Claim group, exhausts cleanly, and releases only solo Units', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { items: twoBeerLines })
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    const take = (guest: typeof ani) =>
      t.mutation(api.assignments.takeUnit, {
        itemIds: bill.itemIds,
        ...guest,
      })

    const taken = [
      await take(ani),
      await take(bobi),
      await take(ani),
      await take(bobi),
    ]
    expect(taken).toEqual([
      { itemId: bill.itemIds[0], unitIndex: 0 },
      { itemId: bill.itemIds[0], unitIndex: 1 },
      { itemId: bill.itemIds[1], unitIndex: 0 },
      { itemId: bill.itemIds[1], unitIndex: 1 },
    ])
    for (const itemId of bill.itemIds) {
      for (const members of (await unitMembers(t, itemId)).values()) {
        expect(members).toHaveLength(1)
      }
    }
    await expect(take(ani)).rejects.toThrow(CLAIM_MESSAGES.noFreeUnits)

    // Releasing gives back only the last solo Unit, never a shared one.
    const t2 = setupConvex()
    const bill2 = await seedBill(t2, {
      items: [{ name: 'Бира', unitPriceCents: 300, quantity: 3 }],
    })
    const [itemId] = bill2.itemIds
    const ani2 = await joinAsGuest(t2, bill2, bill2.seats['Ани'])
    await t2.mutation(api.assignments.shareUnit, {
      itemIds: [itemId],
      ...ani2,
      withParticipantIds: [bill2.seats['Боби']],
    })
    await t2.mutation(api.assignments.takeUnit, { itemIds: [itemId], ...ani2 })

    await expect(
      t2.mutation(api.assignments.releaseUnit, { itemIds: [itemId], ...ani2 }),
    ).resolves.toEqual({ itemId, unitIndex: 1 })
    await expect(
      t2.mutation(api.assignments.releaseUnit, { itemIds: [itemId], ...ani2 }),
    ).rejects.toThrow(CLAIM_MESSAGES.noSoloUnitToRelease)

    const members = await unitMembers(t2, itemId)
    expect(members.get(0)).toEqual([bill2.seats['Ани'], bill2.seats['Боби']])
    expect(members.has(1)).toBe(false)
  })

  it('takeFreeUnits claims all remaining free Units, leaveUnits undoes only that batch, and blocks non-holders', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      items: [
        { name: 'Бира', unitPriceCents: 300, quantity: 80 },
        { name: 'Бира', unitPriceCents: 300, quantity: 2 },
      ],
    })
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    const group = { itemIds: bill.itemIds, ...ani }

    const bobiUnit = await t.mutation(api.assignments.takeUnit, {
      itemIds: bill.itemIds,
      ...bobi,
    })
    const aniFirst = await t.mutation(api.assignments.takeUnit, group)
    const taken = await t.mutation(api.assignments.takeFreeUnits, group)

    // More than the 60 taps/min per-phone throttle.
    expect(taken).toHaveLength(80)
    const firstLine = await unitMembers(t, bill.itemIds[0])
    expect(firstLine.get(0)).toEqual([bill.seats['Боби']])
    expect(firstLine.get(1)).toEqual([bill.seats['Ани']])
    await expect(
      t.mutation(api.assignments.takeFreeUnits, group),
    ).rejects.toThrow(CLAIM_MESSAGES.noFreeUnits)

    // Another phone cannot undo for Ани.
    await expect(
      t.mutation(api.assignments.leaveUnits, {
        billId: bill.billId,
        units: [aniFirst],
        participantId: ani.participantId,
        sessionToken: bobi.sessionToken,
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionExpired)

    // Undo releases only what takeFreeUnits claimed, keeping prior units intact.
    await t.mutation(api.assignments.leaveUnits, {
      billId: bill.billId,
      units: taken,
      ...ani,
    })
    expect(bobiUnit).toEqual({ itemId: bill.itemIds[0], unitIndex: 0 })
    expect(aniFirst).toEqual({ itemId: bill.itemIds[0], unitIndex: 1 })
    expect([...(await unitMembers(t, bill.itemIds[0])).keys()]).toEqual([0, 1])
    expect((await unitMembers(t, bill.itemIds[1])).size).toBe(0)
  })

  it('shareUnit lets any current member edit the Shared Unit, blocks non-members, and rejects cross-bill seats', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби', 'Вики'] })
    const other = await seedBill(t, { guests: ['Чужд'] })
    const [itemId] = bill.itemIds
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])

    await expect(
      t.mutation(api.assignments.shareUnit, {
        itemIds: [itemId],
        ...ani,
        withParticipantIds: [other.seats['Чужд']],
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.participantNotOnBill)

    const unit = await t.mutation(api.assignments.shareUnit, {
      itemIds: [itemId],
      ...ani,
      withParticipantIds: [bill.seats['Боби']],
    })
    expect((await unitMembers(t, itemId)).get(unit.unitIndex)).toEqual([
      bill.seats['Ани'],
      bill.seats['Боби'],
    ])

    await t.mutation(api.assignments.shareUnit, {
      itemIds: [itemId],
      ...bobi,
      unit,
      withParticipantIds: [bill.seats['Вики']],
    })
    expect((await unitMembers(t, itemId)).get(unit.unitIndex)).toEqual([
      bill.seats['Боби'],
      bill.seats['Вики'],
    ])

    await expect(
      t.mutation(api.assignments.shareUnit, {
        itemIds: [itemId],
        ...ani,
        unit,
        withParticipantIds: [],
      }),
    ).rejects.toThrow(CLAIM_MESSAGES.notOnUnit)
  })
})

describe('seat-actor authorization and validation', () => {
  it('enforces session ownership across seats and bills, allows Covered seats and Host bypass, and blocks strangers', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби', 'Вики'] })
    const otherBill = await seedBill(t)
    await seedBill(t, { hostIdentity: { subject: 'user_stranger' } })
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'], [
      bill.seats['Вики'],
    ])
    const take = (args: { participantId: string; sessionToken?: string }) =>
      t.mutation(api.assignments.takeUnit, {
        itemIds: bill.itemIds,
        participantId: args.participantId as (typeof bill.seats)[string],
        sessionToken: args.sessionToken,
      })

    // Cannot act for an uncovered seat, without a session, or across bills.
    await expect(
      take({
        participantId: bill.seats['Боби'],
        sessionToken: ani.sessionToken,
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionExpired)
    await expect(take({ participantId: bill.seats['Ани'] })).rejects.toThrow(
      GUEST_FLOW_MESSAGES.sessionRequired,
    )
    await expect(
      t.mutation(api.assignments.takeUnit, {
        itemIds: otherBill.itemIds,
        participantId: otherBill.seats['Ани'],
        sessionToken: ani.sessionToken,
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionExpired)

    // Signed-in stranger is treated like an unauthenticated Guest.
    const stranger = t.withIdentity({ subject: 'user_stranger' })
    await expect(
      stranger.mutation(api.assignments.takeUnit, {
        itemIds: bill.itemIds,
        participantId: bill.seats['Ани'],
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionRequired)
    await expect(
      stranger.mutation(api.assignments.assignAll, {
        billId: bill.billId,
        participantIds: [],
      }),
    ).rejects.toThrow()

    // Covered seat works under the holding phone; Host paints any seat without a session.
    await expect(
      take({
        participantId: bill.seats['Вики'],
        sessionToken: ani.sessionToken,
      }),
    ).resolves.toMatchObject({ unitIndex: 0 })
    await bill.host.mutation(api.assignments.takeUnit, {
      itemIds: bill.itemIds,
      participantId: bill.seats['Боби'],
    })
    expect((await unitMembers(t, bill.itemIds[0])).get(1)).toEqual([
      bill.seats['Боби'],
    ])
  })

  it('rejects claims from an expired session and opens the seat to a new phone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])

    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    await expect(
      t.mutation(api.assignments.takeUnit, { itemIds: bill.itemIds, ...ani }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionExpired)

    const newPhone = await joinAsGuest(t, bill, bill.seats['Ани'])
    await expect(
      t.mutation(api.assignments.takeUnit, {
        itemIds: bill.itemIds,
        ...newPhone,
      }),
    ).resolves.toMatchObject({ unitIndex: 0 })
  })

  it('rejects cross-bill Claim groups, out-of-range Unit indices, and any claim on a final bill', async () => {
    const t = setupConvex()
    const billA = await seedBill(t)
    const billB = await seedBill(t)
    const ani = await joinAsGuest(t, billA, billA.seats['Ани'])

    await expect(
      t.mutation(api.assignments.takeUnit, {
        itemIds: [...billA.itemIds, ...billB.itemIds],
        ...ani,
      }),
    ).rejects.toThrow(CLAIM_MESSAGES.invalidItems)

    await expect(
      t.mutation(api.assignments.joinUnit, {
        itemId: billA.itemIds[0],
        unitIndex: 2,
        ...ani,
      }),
    ).rejects.toThrow('Невалиден номер на бройка.')

    await setBillStatus(t, billA.billId, 'final')
    await expect(
      t.mutation(api.assignments.takeUnit, { itemIds: billA.itemIds, ...ani }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.billFinalNoEdit)
    await expect(
      billA.host.mutation(api.assignments.assignAll, {
        billId: billA.billId,
        participantIds: [],
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.billFinalNoEdit)
  })
})

describe('Host bulk assignment (assignAll)', () => {
  it('fills only unclaimed Units on empty and partly claimed lines, excluding paid and transfer-pending seats', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Боби', 'Мария'],
      items: [
        { name: 'Бира', unitPriceCents: 300, quantity: 3 },
        { name: 'Салата', unitPriceCents: 800, quantity: 1 },
      ],
    })
    const [beer, salad] = bill.itemIds
    await hostTakesUnits(bill, beer, [bill.seats['Мария'], bill.seats['Ани']])
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Мария'],
      amountCents: 300,
    })
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [],
    })

    await bill.host.mutation(api.assignments.assignAll, {
      billId: bill.billId,
      mode: 'unassigned_only',
      participantIds: [bill.hostSeat, bill.seats['Боби']],
    })

    const beerUnits = await unitMembers(t, beer)
    expect(beerUnits.get(0)).toEqual([bill.seats['Мария']])
    expect(beerUnits.get(1)).toEqual([bill.seats['Ани']])
    expect(beerUnits.get(2)).toEqual([bill.hostSeat, bill.seats['Боби']])
    expect((await unitMembers(t, salad)).get(0)).toEqual([
      bill.hostSeat,
      bill.seats['Боби'],
    ])
  })

  it('refuses a stale participant set or an older client omitting participantIds', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      items: [{ name: 'Хляб', unitPriceCents: 300, quantity: 2 }],
    })
    const [bread] = bill.itemIds
    await expect(
      bill.host.mutation(api.assignments.assignAll, {
        billId: bill.billId,
        mode: 'unassigned_only',
      }),
    ).rejects.toThrow(CLAIM_MESSAGES.splitNeedsReload)
    expect((await unitMembers(t, bread)).get(0)).toBeUndefined()

    await hostTakesUnits(bill, bread, [bill.seats['Ани']])
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
      amountCents: 300,
    })
    await expect(
      bill.host.mutation(api.assignments.assignAll, {
        billId: bill.billId,
        participantIds: [bill.hostSeat, bill.seats['Ани'], bill.seats['Боби']],
      }),
    ).rejects.toThrow(CLAIM_MESSAGES.splitSeatsChanged)
    expect((await unitMembers(t, bread)).get(1)).toBeUndefined()
  })
})

describe('„Те са мои“ (takeLeftovers)', () => {
  /** Ани has one of three beers; the rest is free, and a salad is shared. */
  async function billWithLeftovers() {
    const t = setupConvex()
    const bill = await seedBill(t, {
      items: [
        { name: 'Бира', unitPriceCents: 300, quantity: 3 },
        { name: 'Салата', unitPriceCents: 900, quantity: 1 },
        { name: 'Вода', unitPriceCents: 200, quantity: 1 },
      ],
    })
    const [beer, salad, water] = bill.itemIds
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    await t.mutation(api.assignments.takeUnit, { itemIds: [beer], ...ani })
    await t.mutation(api.assignments.shareUnit, {
      itemIds: [salad],
      ...ani,
      withParticipantIds: [bill.hostSeat],
    })
    const seen = [
      { itemId: beer, unitIndex: 1 },
      { itemId: beer, unitIndex: 2 },
      { itemId: water, unitIndex: 0 },
    ]
    return { t, bill, ani, beer, salad, water, seen }
  }

  it('gives the Host exactly the free Units, and the undo only those', async () => {
    const { t, bill, ani, beer, salad, water, seen } = await billWithLeftovers()
    await bill.host.mutation(api.assignments.takeLeftovers, {
      billId: bill.billId,
      units: seen,
    })

    const host = bill.hostSeat
    const aniSeat = bill.seats['Ани']
    expect(await unitMembers(t, beer)).toEqual(
      new Map([
        [0, [aniSeat]],
        [1, [host]],
        [2, [host]],
      ]),
    )
    expect((await unitMembers(t, salad)).get(0)).toHaveLength(2)
    expect((await unitMembers(t, water)).get(0)).toEqual([host])

    // Ани joins the water before the undo: that one stays as it is.
    await t.mutation(api.assignments.joinUnit, {
      itemId: water,
      unitIndex: 0,
      ...ani,
    })
    await expect(
      bill.host.mutation(api.assignments.undoLeftovers, {
        billId: bill.billId,
        units: seen,
      }),
    ).resolves.toEqual({ kept: 1 })
    expect(await unitMembers(t, beer)).toEqual(new Map([[0, [aniSeat]]]))
    expect((await unitMembers(t, salad)).get(0)).toHaveLength(2)
    expect((await unitMembers(t, water)).get(0)).toEqual([host, aniSeat])
  })

  it('changes nothing when the free Units are not the ones the Host saw', async () => {
    const { t, bill, ani, beer, water, seen } = await billWithLeftovers()
    const take = (units: typeof seen) =>
      bill.host.mutation(api.assignments.takeLeftovers, {
        billId: bill.billId,
        units,
      })

    // One more was free than the Host saw.
    await expect(take(seen.slice(1))).rejects.toThrow(
      CLAIM_MESSAGES.leftoversChanged,
    )
    // One of them went to Ани meanwhile.
    await t.mutation(api.assignments.takeUnit, { itemIds: [beer], ...ani })
    await expect(take(seen)).rejects.toThrow(CLAIM_MESSAGES.leftoversChanged)
    expect((await unitMembers(t, beer)).has(2)).toBe(false)
    expect((await unitMembers(t, water)).size).toBe(0)
  })

  it('is for the owner of a draft only', async () => {
    const { t, bill, water, seen } = await billWithLeftovers()
    const args = { billId: bill.billId, units: seen }
    const stranger = t.withIdentity({ subject: 'user_other' })
    for (const action of [
      api.assignments.takeLeftovers,
      api.assignments.undoLeftovers,
    ]) {
      await expect(t.mutation(action, args)).rejects.toThrow()
      await expect(stranger.mutation(action, args)).rejects.toThrow()
    }
    await setBillStatus(t, bill.billId, 'final')
    await expect(
      bill.host.mutation(api.assignments.takeLeftovers, args),
    ).rejects.toThrow()
    await expect(
      bill.host.mutation(api.assignments.undoLeftovers, args),
    ).rejects.toThrow()
    expect((await unitMembers(t, water)).size).toBe(0)
  })
})
