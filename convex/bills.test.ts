// @vitest-environment edge-runtime
import type { FunctionReturnType } from 'convex/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from './_generated/api'
import { GUEST_FLOW_MESSAGES } from '../shared/guest-flow-messages'
import { SUBSCRIPTION_MESSAGES } from '../shared/subscription-messages'
import { COMBINED_PAYMENT_MESSAGES } from '../shared/combined-payment-messages'
import { PARTICIPANT_MESSAGES } from '../shared/participant-messages'
import {
  HOST_IDENTITY,
  hostTakesUnits,
  joinAsGuest,
  reserve,
  seedBill,
  setBillStatus,
  setupConvex,
  startBill,
} from './test.setup'
import type { SeededBill, TestConvex } from './test.setup'

const STRANGER = { subject: 'user_stranger' }

type Host = ReturnType<TestConvex['withIdentity']>

async function nameBill(host: Host, billId: SeededBill['billId']) {
  await host.mutation(api.bills.update, { billId, restaurantName: 'Механа' })
}

async function payEveryGuest(bill: SeededBill, amountCents: number) {
  for (const participantId of Object.values(bill.seats)) {
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId,
      amountCents,
    })
  }
}

async function rowsOnBill(t: TestConvex, billId: SeededBill['billId']) {
  return await t.run(async (ctx) => {
    const count = async (rows: Promise<unknown[]>) => (await rows).length
    return {
      participants: await count(
        ctx.db
          .query('participants')
          .withIndex('by_billId', (q) => q.eq('billId', billId))
          .collect(),
      ),
      items: await count(
        ctx.db
          .query('items')
          .withIndex('by_billId', (q) => q.eq('billId', billId))
          .collect(),
      ),
      itemAssignments: await count(
        ctx.db
          .query('itemAssignments')
          .withIndex('by_billId', (q) => q.eq('billId', billId))
          .collect(),
      ),
      payments: await count(
        ctx.db
          .query('payments')
          .withIndex('by_billId', (q) => q.eq('billId', billId))
          .collect(),
      ),
      guestSessions: await count(
        ctx.db
          .query('guestSessions')
          .withIndex('by_billId', (q) => q.eq('billId', billId))
          .collect(),
      ),
      combinedPaymentRequests: await count(
        ctx.db
          .query('combinedPaymentRequests')
          .withIndex('by_billId_status', (q) => q.eq('billId', billId))
          .collect(),
      ),
    }
  })
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('creating a bill and quotas', () => {
  it('seats the Host under their Auth name, keeps the Host seat, and reports whether Home has any bills', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани'] })

    const { bill: doc, participants } = await bill.host.query(api.bills.get, {
      billId: bill.billId,
    })
    expect(doc.status).toBe('draft')
    expect(doc.shareToken).toBeTruthy()
    expect(participants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          _id: bill.hostSeat,
          name: HOST_IDENTITY.name,
        }),
      ]),
    )

    // The Host seat can never be removed, individually or via removeAllGuests.
    await expect(
      bill.host.mutation(api.participants.remove, {
        participantId: bill.hostSeat,
      }),
    ).rejects.toThrow(PARTICIPANT_MESSAGES.hostSeatStays)
    await bill.host.mutation(api.participants.removeAllGuests, {
      billId: bill.billId,
    })
    expect(
      (await t.run((ctx) => ctx.db.get(bill.billId)))?.hostParticipantId,
    ).toBe(bill.hostSeat)
    expect(await t.run((ctx) => ctx.db.get(bill.hostSeat))).not.toBeNull()

    // Home only checks whether the viewer has any bills (0 vs 1).
    const stranger = t.withIdentity(STRANGER)
    await stranger.mutation(api.users.ensureCurrent, {})
    expect(
      await stranger.query(api.hostOnboarding.getForViewer, {}),
    ).toMatchObject({ billCount: 0 })
    await startBill(bill.host)
    expect(
      await bill.host.query(api.hostOnboarding.getForViewer, {}),
    ).toMatchObject({ billCount: 1 })
  })

  it('caps a Free Host at five bills a month (including Напътствия), with no cap while billing is off', async () => {
    // Billing off: more than 5 bills allowed.
    const tOff = setupConvex()
    const hostOff = tOff.withIdentity(HOST_IDENTITY)
    for (let index = 0; index < 5; index++) await startBill(hostOff)
    await expect(hostOff.mutation(api.bills.create, {})).resolves.toBeTruthy()

    // Billing on: standard bills cap at 5.
    vi.stubEnv('BILLING_ENABLED', 'true')
    const tFree = setupConvex()
    const hostFree = tFree.withIdentity(HOST_IDENTITY)
    for (let index = 0; index < 5; index++) await startBill(hostFree)
    await expect(hostFree.mutation(api.bills.create, {})).rejects.toMatchObject(
      {
        data: {
          code: 'QUOTA_BILLS',
          message: SUBSCRIPTION_MESSAGES.QUOTA_BILLS,
        },
      },
    )

    // Billing on: guided onboarding bills share the same 5/month quota.
    const tGuided = setupConvex()
    const hostGuided = tGuided.withIdentity(HOST_IDENTITY)
    const firstBillId = await hostGuided.mutation(
      api.hostOnboarding.createFirstBill,
      {},
    )
    await nameBill(hostGuided, firstBillId)
    for (let index = 0; index < 3; index++) await startBill(hostGuided)
    await hostGuided.mutation(api.hostOnboarding.clearGuidedBill, {
      billId: firstBillId,
    })
    await nameBill(
      hostGuided,
      await hostGuided.mutation(api.hostOnboarding.startAnotherGuidedBill, {}),
    )

    const overQuota = { data: { code: 'QUOTA_BILLS' } }
    await expect(
      hostGuided.mutation(api.bills.create, {}),
    ).rejects.toMatchObject(overQuota)
    const guided = await hostGuided.query(api.hostOnboarding.getForViewer, {})
    await hostGuided.mutation(api.hostOnboarding.clearGuidedBill, {
      billId: guided.guidedBillId!,
    })
    await expect(
      hostGuided.mutation(api.hostOnboarding.startAnotherGuidedBill, {}),
    ).rejects.toMatchObject(overQuota)
  })

  it('reopens an untouched draft dated now without spending quota, never across Hosts or after any edit', async () => {
    vi.stubEnv('BILLING_ENABLED', 'true')
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const host = t.withIdentity(HOST_IDENTITY)

    const first = await host.mutation(api.bills.create, {})
    vi.setSystemTime(Date.now() + 3 * 86_400_000)
    for (let index = 0; index < 8; index++) {
      expect(await host.mutation(api.bills.create, {})).toBe(first)
    }
    const { bill } = await host.query(api.bills.get, { billId: first })
    expect(bill.date).toBe(Date.now())

    // Never reuses another Host's untouched draft.
    expect(
      await t.withIdentity(STRANGER).mutation(api.bills.create, {}),
    ).not.toBe(first)

    vi.unstubAllEnvs()
    // Touching a draft with a name, line, Guest, or setting makes the next create start fresh.
    const touches: Array<
      (h: Host, billId: SeededBill['billId']) => Promise<unknown>
    > = [
      nameBill,
      (h, billId) =>
        h.mutation(api.items.add, {
          billId,
          name: 'Бира',
          unitPriceCents: 300,
          quantity: 1,
        }),
      (h, billId) => h.mutation(api.participants.add, { billId, name: 'Ани' }),
      (h, billId) =>
        h.mutation(api.bills.setGuestsMayAdd, { billId, allowed: false }),
    ]
    for (const touch of touches) {
      const tTouch = setupConvex()
      const h = tTouch.withIdentity(HOST_IDENTITY)
      const draftId = await h.mutation(api.bills.create, {})
      await touch(h, draftId)
      expect(await h.mutation(api.bills.create, {})).not.toBe(draftId)
    }
  })

  it('enforces the hourly bill limit per Host, relaxed only on dev deployments and never on prod', async () => {
    vi.stubEnv('DEV_MODE', '')
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const host = t.withIdentity(HOST_IDENTITY)
    for (let index = 0; index < 60; index++) await startBill(host)

    const tooMany = 'Твърде много нови сметки за един час. Опитай по-късно.'
    await expect(host.mutation(api.bills.create, {})).rejects.toThrow(tooMany)
    await t.withIdentity(STRANGER).mutation(api.bills.create, {})

    vi.setSystemTime(Date.now() + 3_600_000)
    await expect(host.mutation(api.bills.create, {})).resolves.toBeTruthy()
    vi.useRealTimers()

    async function oneTooMany(deployment: string) {
      vi.stubEnv('DEV_MODE', 'true')
      vi.stubEnv('CONVEX_DEPLOYMENT', deployment)
      const h = setupConvex().withIdentity(HOST_IDENTITY)
      for (let index = 0; index < 60; index++) await startBill(h)
      return await h.mutation(api.bills.create, {}).then(
        () => 'created',
        () => 'refused',
      )
    }
    expect(await oneTooMany('dev:striped-shepherd-984')).toBe('created')
    expect(await oneTooMany('prod:coordinated-warbler-782')).toBe('refused')
  })
})

describe('ownership, Guest privacy, and share links', () => {
  it('blocks non-owners from reading or mutating a bill and hides whether it is final', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    await seedBill(t, { hostIdentity: STRANGER })
    const { billId } = bill

    for (const caller of [t.withIdentity(STRANGER), t]) {
      await expect(caller.query(api.bills.get, { billId })).rejects.toThrow()
      for (const attempt of [
        caller.mutation(api.bills.update, { billId, restaurantName: 'Хак' }),
        caller.mutation(api.bills.setGuestsMayAdd, { billId, allowed: false }),
        caller.mutation(api.bills.finalize, { billId }),
        caller.mutation(api.bills.rotateShareToken, { billId }),
        caller.mutation(api.bills.remove, { billId }),
        caller.mutation(api.participants.add, { billId, name: 'Хак' }),
        caller.mutation(api.items.add, {
          billId,
          name: 'Хак',
          unitPriceCents: 1,
        }),
      ]) {
        await expect(attempt).rejects.toThrow()
      }
    }
    expect(await rowsOnBill(t, billId)).toMatchObject({
      participants: 3,
      items: 1,
    })

    // On a final bill, a stranger still gets an auth error rather than leaking final status.
    await setBillStatus(t, billId, 'final')
    await expect(
      t.withIdentity(STRANGER).mutation(api.assignments.assignAll, {
        billId,
        participantIds: [],
      }),
    ).rejects.not.toThrow(GUEST_FLOW_MESSAGES.billFinalNoEdit)
  })

  it('requires a valid share link, hides owner data and other phones’ transfers, and rotates safely', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби', 'Вики'] })
    const [itemId] = bill.itemIds
    await bill.host.mutation(api.items.update, { itemId, quantity: 3 })
    await hostTakesUnits(bill, itemId, Object.values(bill.seats))
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Вики'],
      amountCents: 300,
    })

    // Invalid token or malformed bill ID both fail as invalidShareLink.
    await expect(
      t.query(api.bills.getForGuest, {
        billId: bill.billId,
        shareToken: 'guessed',
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.invalidShareLink)
    const malformed = { billId: 'notarealid', shareToken: bill.shareToken }
    await expect(t.query(api.bills.getForGuest, malformed)).rejects.toThrow(
      GUEST_FLOW_MESSAGES.invalidShareLink,
    )
    await expect(
      t.query(api.guestSessions.listActiveForBill, malformed),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.invalidShareLink)

    // Owner fields are stripped from Guest view.
    const anonView = await t.query(api.bills.getForGuest, {
      billId: bill.billId,
      shareToken: bill.shareToken,
    })
    expect(anonView.bill).not.toHaveProperty('ownerId')
    expect(anonView.bill).not.toHaveProperty('shareToken')
    expect(anonView.myPayments).toEqual([])

    // Each Guest phone sees every seat's balances, but only its own sent transfer.
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    const sent = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: bobi.sessionToken,
      otherParticipantIds: [],
    })
    const moneyAsSeenBy = async (sessionToken: string) =>
      Object.fromEntries(
        (
          await t.query(api.bills.getForGuest, {
            billId: bill.billId,
            shareToken: bill.shareToken,
            sessionToken,
          })
        ).participantBalances.map((row) => [
          row.participantId,
          {
            owedCents: row.owedCents,
            remainingCents: row.remainingCents,
            sent: row.sent,
          },
        ]),
      )

    const onAnisPhone = await moneyAsSeenBy(ani.sessionToken)
    expect(onAnisPhone[bill.seats['Ани']]).toEqual({
      owedCents: 300,
      remainingCents: 300,
      sent: null,
    })
    expect(onAnisPhone[bill.seats['Боби']].sent).toBeNull()
    expect(onAnisPhone[bill.seats['Вики']]).toMatchObject({
      owedCents: 300,
      remainingCents: 0,
    })
    expect(
      (await moneyAsSeenBy(bobi.sessionToken))[bill.seats['Боби']].sent,
    ).toEqual({
      requestId: sent.requestId,
      totalCents: 300,
      payerId: bill.seats['Боби'],
    })

    // Rotating the link keeps self-added seats, works on a closed bill, and invalidates the old token.
    const { participantId: selfAdded } = await t.mutation(
      api.guestSessions.joinAsNew,
      {
        billId: bill.billId,
        shareToken: bill.shareToken,
        name: 'Иван',
        sessionToken: `session-${crypto.randomUUID()}`,
      },
    )
    await setBillStatus(t, bill.billId, 'final')
    const beforeRotate = await t.run((ctx) => ctx.db.get(bill.billId))
    const { shareToken: rotated } = await bill.host.mutation(
      api.bills.rotateShareToken,
      { billId: bill.billId },
    )
    expect(await t.run((ctx) => ctx.db.get(selfAdded))).not.toBeNull()
    await expect(
      t.query(api.bills.getForGuest, {
        billId: bill.billId,
        shareToken: bill.shareToken,
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.invalidShareLink)
    expect(
      (
        await t.query(api.bills.getForGuest, {
          billId: bill.billId,
          shareToken: rotated,
        })
      ).bill.status,
    ).toBe('final')
    expect(await t.run((ctx) => ctx.db.get(bill.billId))).toEqual({
      ...beforeRotate,
      shareToken: rotated,
    })
  })
})

describe('finalizing and locking a bill', () => {
  it('requires claimed Units, settled Guests, and resolved transfers while cancelling unsent ones', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Боби', 'Вики'],
      items: [{ name: 'Бира', unitPriceCents: 300, quantity: 3 }],
    })
    const finalize = () =>
      bill.host.mutation(api.bills.finalize, { billId: bill.billId })

    await expect(finalize()).rejects.toThrow('Има 3 ничии бройки.')

    await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
    await expect(finalize()).rejects.toThrow(
      'Маркирай всички участници като платили',
    )

    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    const sent = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [],
    })
    const unsent = await reserve(t, {
      billId: bill.billId,
      sessionToken: bobi.sessionToken,
      otherParticipantIds: [bill.seats['Вики']],
    })
    await payEveryGuest(bill, 300)

    await expect(finalize()).rejects.toThrow(
      COMBINED_PAYMENT_MESSAGES.transfersAwaitingHost,
    )
    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId: sent.requestId,
    })
    await finalize()

    expect(await t.run((ctx) => ctx.db.get(bill.billId))).toMatchObject({
      status: 'final',
    })
    expect(await t.run((ctx) => ctx.db.get(unsent.requestId))).toMatchObject({
      status: 'cancelled',
    })
    expect(
      await bill.host.query(api.combinedPayments.listPendingForBill, {
        billId: bill.billId,
      }),
    ).toEqual([])
  })

  it('logs out Guest phones, blocks all edits, and is idempotent on repeat finalize', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    const { billId, host } = bill
    const [itemId] = bill.itemIds
    const groupId = await host.mutation(api.friendGroups.create, {
      name: 'Колеги',
      memberNames: ['Вики'],
    })
    await hostTakesUnits(bill, itemId, Object.values(bill.seats))
    await payEveryGuest(bill, 300)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])

    await host.mutation(api.bills.finalize, { billId })
    expect((await rowsOnBill(t, billId)).guestSessions).toBe(0)

    for (const attempt of [
      () =>
        host.mutation(api.bills.update, { billId, restaurantName: 'Друго' }),
      () =>
        host.mutation(api.bills.setGuestsMayAdd, { billId, allowed: false }),
      () =>
        host.mutation(api.items.add, {
          billId,
          name: 'Хляб',
          unitPriceCents: 200,
        }),
      () => host.mutation(api.items.update, { itemId, unitPriceCents: 1 }),
      () => host.mutation(api.items.remove, { itemId }),
      () => host.mutation(api.participants.add, { billId, name: 'Вики' }),
      () =>
        host.mutation(api.participants.remove, {
          participantId: bill.seats['Ани'],
        }),
      () => host.mutation(api.friendGroups.addToBill, { billId, groupId }),
      () =>
        host.mutation(api.payments.undoLast, {
          billId,
          participantId: bill.seats['Ани'],
        }),
      () =>
        host.mutation(api.assignments.assignAll, {
          billId,
          participantIds: [],
        }),
    ]) {
      await expect(attempt()).rejects.toThrow(
        /Сметката е (приключена|завършена)/,
      )
    }
    await expect(
      t.mutation(api.assignments.releaseUnit, {
        itemIds: bill.itemIds,
        ...ani,
      }),
    ).rejects.toThrow(/Сметката е (приключена|завършена)|Сесията изтече/)

    expect(await rowsOnBill(t, billId)).toMatchObject({
      participants: 3,
      items: 1,
      itemAssignments: 2,
      payments: 2,
    })

    // A second finalize changes nothing and preserves phones reading the closed bill.
    await joinAsGuest(t, bill, bill.seats['Ани'])
    const stored = () =>
      t.run(async (ctx) => ({
        bill: await ctx.db.get(billId),
        sessions: await ctx.db.query('guestSessions').collect(),
      }))
    const before = await stored()
    expect(before.sessions).toHaveLength(1)
    vi.setSystemTime(Date.now() + 61_000)
    await host.mutation(api.bills.finalize, { billId })
    expect(await stored()).toEqual(before)
  })
})

describe('deleting and searching bills', () => {
  it('deletes the bill and every child record on it', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
      amountCents: 300,
    })
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: bobi.sessionToken,
      otherParticipantIds: [],
    })

    await bill.host.mutation(api.bills.remove, { billId: bill.billId })

    expect(await t.run((ctx) => ctx.db.get(bill.billId))).toBeNull()
    expect(await rowsOnBill(t, bill.billId)).toEqual({
      participants: 0,
      items: 0,
      itemAssignments: 0,
      payments: 0,
      guestSessions: 0,
      combinedPaymentRequests: 0,
    })
  })

  it('finds older matches past 25 newer bills and pages without skipping or repeating', async () => {
    const t = setupConvex()
    const old = await seedBill(t, {
      restaurantName: 'Механа Старата',
      guests: [],
    })
    const cafeIds: string[] = []
    for (let i = 0; i < 5; i++) {
      const billId = await old.host.mutation(api.bills.create, {})
      await old.host.mutation(api.bills.update, {
        billId,
        restaurantName: `Кафе ${i}`,
      })
      cafeIds.push(billId)
      for (let j = 0; j < 5; j++) await startBill(old.host, 'Бистро')
    }

    const firstPage = await old.host.query(api.bills.listWithSummary, {
      paginationOpts: { numItems: 20, cursor: null },
      search: 'механа',
    })
    expect(firstPage.page.map((row) => row.bill._id)).toEqual([old.billId])
    expect(firstPage.isDone).toBe(true)

    const seen: string[] = []
    let cursor: string | null = null
    for (let pages = 0; pages < 10; pages++) {
      const result: FunctionReturnType<typeof api.bills.listWithSummary> =
        await old.host.query(api.bills.listWithSummary, {
          paginationOpts: { numItems: 2, cursor },
          search: 'кафе',
        })
      seen.push(...result.page.map((row) => row.bill._id))
      if (result.isDone) break
      cursor = result.continueCursor
    }
    expect(seen).toEqual([...cafeIds].reverse())
  })
})

describe('editing details and bookkeeping', () => {
  it('names a bill „Сметка 31.12“ when nobody did: it moves with the date, gives way to a real name and never replaces one', async () => {
    const t = setupConvex()
    const { host, billId } = await seedBill(t, {
      restaurantName: '',
      guests: [],
    })
    const name = async () => {
      const row = await t.run((ctx) => ctx.db.get(billId))
      return [row?.restaurantName, row?.restaurantNameIsDefault ?? false]
    }
    const update = (patch: { restaurantName?: string; date?: number }) =>
      host.mutation(api.bills.update, { billId, ...patch })
    const fill = () => host.mutation(api.bills.fillDefaultName, { billId })

    // 23:30 on New Year's Eve at the table, still 21:30 UTC.
    await update({ date: Date.UTC(2026, 11, 31, 21, 30) })
    await fill()
    expect(await name()).toEqual(['Сметка 31.12', true])
    await update({ date: Date.UTC(2027, 0, 5, 10) })
    expect(await name()).toEqual(['Сметка 05.01', true])

    await update({ restaurantName: 'Механа' })
    await fill()
    await update({ date: Date.UTC(2027, 0, 6, 10) })
    expect(await name()).toEqual(['Механа', false])
  })

  it('closes a bill that never got a name, and names it then', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { restaurantName: '', guests: [] })
    const row = () => t.run((ctx) => ctx.db.get(bill.billId))
    const hostId = (await row())!.hostParticipantId!
    await hostTakesUnits(bill, bill.itemIds[0], [hostId, hostId])
    await bill.host.mutation(api.bills.finalize, { billId: bill.billId })
    expect(await row()).toMatchObject({
      status: 'final',
      restaurantName: expect.stringMatching(/^Сметка \d{2}\.\d{2}$/),
    })
  })

  it('a bill left nameless before names were optional is ready on Home, as stored and after it gets a name', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { restaurantName: '', guests: ['Ани'] })
    await hostTakesUnits(bill, bill.itemIds[0], [
      bill.seats['Ани'],
      bill.seats['Ани'],
    ])
    // What `touchBill` wrote while a bill without a name was not Prepared.
    await t.run((ctx) =>
      ctx.db.patch(bill.billId, {
        listPrepared: false,
        listFirstIncompleteStep: 1,
      }),
    )
    const home = async () =>
      (await bill.host.query(api.bills.homeOverview, {})).openBills[0]
    const ready = { nextAction: 'collect', firstIncompleteStep: 4 }
    expect(await home()).toMatchObject(ready)

    await bill.host.mutation(api.bills.fillDefaultName, { billId: bill.billId })
    expect(await home()).toMatchObject(ready)
    expect(await t.run((ctx) => ctx.db.get(bill.billId))).toMatchObject({
      listPrepared: true,
      listFirstIncompleteStep: 4,
    })
  })

  it('a Guest reads „Сметка 31.12“ while the name is empty, and the Host still sees it empty', async () => {
    const t = setupConvex()
    const { host, billId, shareToken } = await seedBill(t, { guests: ['Ани'] })
    await host.mutation(api.bills.update, {
      billId,
      restaurantName: '',
      date: Date.UTC(2026, 11, 31, 21, 30),
    })
    const guest = await t.query(api.bills.getForGuest, { billId, shareToken })
    expect(guest.bill.restaurantName).toBe('Сметка 31.12')
    const mine = await host.query(api.bills.get, { billId })
    expect(mine.bill.restaurantName).toBe('')
  })

  it('keeps sortOrder unique after removals and toggles guestsMayAdd for Guests', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Боби', 'Вики'],
      items: [
        { name: 'Бира', unitPriceCents: 300 },
        { name: 'Вода', unitPriceCents: 150 },
      ],
    })
    await bill.host.mutation(api.participants.remove, {
      participantId: bill.seats['Боби'],
    })
    await bill.host.mutation(api.items.remove, { itemId: bill.itemIds[0] })
    await bill.host.mutation(api.participants.add, {
      billId: bill.billId,
      name: 'Гошо',
    })
    await bill.host.mutation(api.items.add, {
      billId: bill.billId,
      name: 'Хляб',
      unitPriceCents: 200,
    })

    const { participants, items } = await bill.host.query(api.bills.get, {
      billId: bill.billId,
    })
    for (const rows of [participants, items]) {
      const orders = rows.map((row) => row.sortOrder)
      expect(new Set(orders).size).toBe(orders.length)
    }

    const guestView = () =>
      t.query(api.bills.getForGuest, {
        billId: bill.billId,
        shareToken: bill.shareToken,
      })
    expect((await guestView()).bill.guestsMayAdd).toBe(true)
    await bill.host.mutation(api.bills.setGuestsMayAdd, {
      billId: bill.billId,
      allowed: false,
    })
    expect((await guestView()).bill.guestsMayAdd).toBe(false)
    await bill.host.mutation(api.bills.setGuestsMayAdd, {
      billId: bill.billId,
      allowed: true,
    })
    expect((await guestView()).bill.guestsMayAdd).toBe(true)
    expect(
      (await t.run((ctx) => ctx.db.get(bill.billId)))!.guestsMayAdd,
    ).toBeUndefined()
  })

  it('debounces updatedAt on non-summary edits for a minute, while summary changes write immediately', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    const [itemId] = bill.itemIds
    const billRow = () => t.run((ctx) => ctx.db.get(bill.billId))
    const before = await billRow()

    vi.setSystemTime(Date.now() + 10_000)
    await bill.host.mutation(api.items.update, { itemId, name: 'Наливна' })
    await bill.host.mutation(api.items.update, { itemId, name: 'Наливна' })
    expect(await billRow()).toEqual(before)

    vi.setSystemTime(Date.now() + 61_000)
    await bill.host.mutation(api.items.update, { itemId, name: 'Бира' })
    expect((await billRow())?.updatedAt).toBe(Date.now())

    vi.setSystemTime(Date.now() + 1_000)
    await hostTakesUnits(bill, itemId, [bill.seats['Ани']])
    const afterTake = await billRow()
    expect(afterTake?.updatedAt).toBe(Date.now())

    vi.setSystemTime(Date.now() + 1_000)
    await bill.host.mutation(api.participants.add, {
      billId: bill.billId,
      name: 'Вики',
    })
    const afterAdd = await billRow()
    expect(afterAdd?.listParticipantNames).toContain('Вики')
    expect(afterAdd?.updatedAt).toBe(Date.now())
    expect(afterAdd?.listGuestBalances).not.toEqual(
      afterTake?.listGuestBalances,
    )
  })
})
