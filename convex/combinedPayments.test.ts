// @vitest-environment edge-runtime
import { describe, expect, it, vi } from 'vitest'
import { api } from './_generated/api'
import { COMBINED_PAYMENT_MESSAGES } from '../shared/combined-payment-messages'
import { PAYMENT_MESSAGES } from '../shared/payment-messages'
import {
  hostTakesUnits,
  joinAsGuest,
  paymentsFor,
  reserve,
  seedBill,
  setupConvex,
} from './test.setup'
import type { TestConvex } from './test.setup'
import type { Id } from './_generated/dataModel'

/** Ани, Боби and Вики each have one €3 Бира. */
async function seedClaimedBill(t: TestConvex) {
  const bill = await seedBill(t, {
    guests: ['Ани', 'Боби', 'Вики'],
    items: [{ name: 'Бира', unitPriceCents: 300, quantity: 3 }],
  })
  await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
  return bill
}

const waitingSeats = async (
  t: TestConvex,
  bill: Awaited<ReturnType<typeof seedClaimedBill>>,
  sessionToken?: string,
) =>
  (
    await t.query(api.bills.getForGuest, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      sessionToken,
    })
  ).waitingTransferSeatIds

const rejectedFor = (
  t: TestConvex,
  bill: { billId: Id<'bills'> },
  sessionToken: string,
) =>
  t.query(api.combinedPayments.getRejectedForGuest, {
    billId: bill.billId,
    sessionToken,
  })

describe('paying own Share and paying for others', () => {
  it('solo transfer shows up for the Host right away, records on confirm, and refuses when nothing is owed', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const send = () =>
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [],
      })

    const { requestId, totalCents } = await send()
    expect(totalCents).toBe(300)
    expect(
      await bill.host.query(api.combinedPayments.listPendingForBill, {
        billId: bill.billId,
      }),
    ).toEqual([expect.objectContaining({ _id: requestId })])

    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })

    expect(await paymentsFor(t, bill.seats['Ани'])).toEqual([
      expect.objectContaining({ amountCents: 300 }),
    ])
    expect(
      await bill.host.query(api.combinedPayments.listPendingForBill, {
        billId: bill.billId,
      }),
    ).toEqual([])
    await expect(send()).rejects.toThrow(
      COMBINED_PAYMENT_MESSAGES.payerNothingOwed,
    )
  })

  it('a Reservation stays hidden until sent, drops when emptied, reprices on send, and pays every seat on confirm', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    const pending = () =>
      bill.host.query(api.combinedPayments.listPendingForBill, {
        billId: bill.billId,
      })

    // Unsent reservation is hidden from the Host and cannot be confirmed.
    const first = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
    expect(first.totalCents).toBe(600)
    expect(await pending()).toEqual([])
    await expect(
      bill.host.mutation(api.combinedPayments.confirm, {
        billId: bill.billId,
        requestId: first.requestId,
      }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.transferNotInitiated)

    // Picking nobody cancels the Reservation and frees the covered seat.
    expect(
      await t.mutation(api.combinedPayments.reserve, {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [],
      }),
    ).toBeNull()
    expect(await t.run((ctx) => ctx.db.get(first.requestId))).toMatchObject({
      status: 'cancelled',
    })
    const bobiOwn = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: bobi.sessionToken,
      otherParticipantIds: [],
    })
    expect(bobiOwn.totalCents).toBe(300)
    await t.mutation(api.combinedPayments.cancel, {
      billId: bill.billId,
      sessionToken: bobi.sessionToken,
      requestId: bobiOwn.requestId,
    })

    // Repricing on send drops a Guest who paid meanwhile, then confirm pays the rest.
    const second = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби'], bill.seats['Вики']],
    })
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Боби'],
      amountCents: 300,
    })
    const sent = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби'], bill.seats['Вики']],
    })
    expect(sent).toEqual({ requestId: second.requestId, totalCents: 600 })
    expect(await t.run((ctx) => ctx.db.get(sent.requestId))).toMatchObject({
      coveredParticipantIds: [bill.seats['Вики']],
      transferInitiatedAt: expect.any(Number),
    })
    expect(await pending()).toEqual([
      expect.objectContaining({ _id: sent.requestId, totalCents: 600 }),
    ])

    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId: sent.requestId,
    })
    for (const seat of [bill.seats['Ани'], bill.seats['Вики']]) {
      expect(await paymentsFor(t, seat)).toEqual([
        expect.objectContaining({
          amountCents: 300,
          note: COMBINED_PAYMENT_MESSAGES.combinedPaymentNote,
        }),
      ])
    }
    expect(await paymentsFor(t, bill.seats['Боби'])).toEqual([
      expect.objectContaining({ amountCents: 300 }),
    ])
  })

  it('includes Covered seats, keeps sent transfers idempotent and locked, and reuses cancelled rows', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'], [
      bill.seats['Вики'],
    ])
    const phone = { billId: bill.billId, sessionToken: ani.sessionToken }
    const send = () =>
      t.mutation(api.combinedPayments.recordTransfer, {
        ...phone,
        otherParticipantIds: [],
      })

    const first = await send()
    expect(first.totalCents).toBe(600)
    expect(await send()).toEqual(first)
    await expect(
      reserve(t, { ...phone, otherParticipantIds: [bill.seats['Боби']] }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.selectionLockedAfterTransfer)
    expect(
      await bill.host.query(api.combinedPayments.listPendingForBill, {
        billId: bill.billId,
      }),
    ).toEqual([
      expect.objectContaining({
        _id: first.requestId,
        coveredParticipantIds: [bill.seats['Вики']],
      }),
    ])

    // Repeated reserve/drop/send/cancel cycles reuse the phone's finished row.
    await t.mutation(api.combinedPayments.cancel, {
      ...phone,
      requestId: first.requestId,
    })
    for (let round = 0; round < 3; round++) {
      await reserve(t, { ...phone, otherParticipantIds: [bill.seats['Боби']] })
      await t.mutation(api.combinedPayments.reserve, {
        ...phone,
        otherParticipantIds: [],
      })
      const { requestId } = await send()
      await t.mutation(api.combinedPayments.cancel, { ...phone, requestId })
    }
    const rows = await t.run((ctx) =>
      ctx.db
        .query('combinedPaymentRequests')
        .withIndex('by_billId_status', (q) => q.eq('billId', bill.billId))
        .collect(),
    )
    expect(rows).toHaveLength(1)
  })

  it('double-pay locks prevent overlapping reservations and transfers across phones', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    const viki = await joinAsGuest(t, bill, bill.seats['Вики'])

    // Two phones cannot reserve the same seat, and a covered seat cannot send or reserve.
    await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Вики']],
    })
    await expect(
      reserve(t, {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        otherParticipantIds: [bill.seats['Вики']],
      }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.coveredPendingExists)

    for (const attempt of [
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: viki.sessionToken,
        otherParticipantIds: [],
      }),
      reserve(t, {
        billId: bill.billId,
        sessionToken: viki.sessionToken,
        otherParticipantIds: [bill.seats['Боби']],
      }),
    ]) {
      await expect(attempt).rejects.toThrow(
        COMBINED_PAYMENT_MESSAGES.payerCoveredByOther,
      )
    }

    // A Guest whose own transfer is pending cannot be covered, directly or by switching picks.
    await t.mutation(api.combinedPayments.reserve, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [],
    })
    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: bobi.sessionToken,
      otherParticipantIds: [],
    })
    await expect(
      reserve(t, {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [bill.seats['Боби']],
      }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.coveredPendingExists)

    await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Вики']],
    })
    await expect(
      reserve(t, {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [bill.seats['Боби']],
      }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.coveredPendingExists)
  })

  it('confirm records what was sent even if the Share shrank or a covered Guest paid meanwhile', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [bill.seats['Боби']],
      },
    )

    // After sending: Ани's beer moves to Вики (Ани owes 0) and Боби pays 3,00 € cash.
    await bill.host.mutation(api.assignments.leaveUnit, {
      itemId: bill.itemIds[0],
      unitIndex: 0,
      participantId: bill.seats['Ани'],
    })
    await bill.host.mutation(api.assignments.joinUnit, {
      itemId: bill.itemIds[0],
      unitIndex: 0,
      participantId: bill.seats['Вики'],
    })
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Боби'],
      amountCents: 300,
    })

    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })

    expect(await paymentsFor(t, bill.seats['Ани'])).toEqual([
      expect.objectContaining({ amountCents: 300 }),
    ])
    expect(await paymentsFor(t, bill.seats['Боби'])).toEqual([
      expect.objectContaining({ amountCents: 300 }),
      expect.objectContaining({
        amountCents: 300,
        paidByParticipantId: bill.seats['Ани'],
      }),
    ])
    const guestView = await t.query(api.bills.getForGuest, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      sessionToken: ani.sessionToken,
    })
    expect(
      guestView.participantBalances.find(
        (row) => row.participantId === bill.seats['Ани'],
      ),
    ).toMatchObject({ remainingCents: 0, overpaidCents: 300 })
  })
})

describe('high-value Shares, net-of-refund cash cap, and seat removal', () => {
  it('supports Shares above 9 999 € for transfers and Host cash (capped at Share)', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Боби'],
      items: [{ name: 'Кетъринг', unitPriceCents: 600_000, quantity: 4 }],
    })
    await hostTakesUnits(bill, bill.itemIds[0], [
      bill.seats['Ани'],
      bill.seats['Ани'],
      bill.seats['Боби'],
      bill.seats['Боби'],
    ])

    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [],
      },
    )
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })
    expect(await paymentsFor(t, bill.seats['Ани'])).toEqual([
      expect.objectContaining({ amountCents: 1_200_000 }),
    ])

    const payBobi = (amountCents: number) =>
      bill.host.mutation(api.payments.add, {
        billId: bill.billId,
        participantId: bill.seats['Боби'],
        amountCents,
      })
    await expect(payBobi(1_200_001)).rejects.toThrow('надвишава')
    await payBobi(1_200_000)
  })

  it('refunded money counts as unpaid for the cash cap and lets a zero-balance seat be removed', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Боби'],
      items: [{ name: 'Бира', unitPriceCents: 100, quantity: 6 }],
    })
    const ani = bill.seats['Ани']
    await hostTakesUnits(bill, bill.itemIds[0], Array(6).fill(ani))
    const phone = await joinAsGuest(t, bill, ani)
    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      {
        billId: bill.billId,
        sessionToken: phone.sessionToken,
        otherParticipantIds: [],
      },
    )
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })
    for (const unitIndex of [3, 4, 5]) {
      await bill.host.mutation(api.assignments.leaveUnit, {
        itemId: bill.itemIds[0],
        unitIndex,
        participantId: ani,
      })
    }
    await bill.host.mutation(api.payments.refund, {
      billId: bill.billId,
      toParticipantId: ani,
      amountCents: 300,
    })

    // Share rises to 4,00 € with 3,00 € net paid: cash is capped at 1,00 €.
    await bill.host.mutation(api.assignments.joinUnit, {
      itemId: bill.itemIds[0],
      unitIndex: 3,
      participantId: ani,
    })
    await expect(
      bill.host.mutation(api.payments.add, {
        billId: bill.billId,
        participantId: ani,
        amountCents: 101,
      }),
    ).rejects.toThrow('Сумата надвишава дължимото.')
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: ani,
      amountCents: 100,
    })

    // Once all units and net money are gone, the seat can be removed cleanly.
    await bill.host.mutation(api.payments.undoLast, {
      billId: bill.billId,
      participantId: ani,
    })
    for (const unitIndex of [0, 1, 2, 3]) {
      await bill.host.mutation(api.assignments.leaveUnit, {
        itemId: bill.itemIds[0],
        unitIndex,
        participantId: ani,
      })
    }
    await bill.host.mutation(api.payments.refund, {
      billId: bill.billId,
      toParticipantId: ani,
      amountCents: 300,
    })
    await bill.host.mutation(api.participants.remove, { participantId: ani })
    expect(await paymentsFor(t, ani)).toEqual([])
  })

  it('removing a seat cancels unsent reservations but is blocked while a sent transfer is pending', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Боби', 'Вики', 'Габи'],
      items: [{ name: 'Бира', unitPriceCents: 300, quantity: 4 }],
    })
    await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const viki = await joinAsGuest(t, bill, bill.seats['Вики'])

    // Unsent reservation is cancelled when the covered seat is removed.
    const unsent = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Габи']],
    })
    await bill.host.mutation(api.participants.remove, {
      participantId: bill.seats['Габи'],
    })
    expect(await t.run((ctx) => ctx.db.get(unsent.requestId))).toMatchObject({
      status: 'cancelled',
    })

    // Sent transfers block removing both covered and solo seats until settled.
    const covering = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
    const own = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: viki.sessionToken,
      otherParticipantIds: [],
    })
    const remove = (name: string) =>
      bill.host.mutation(api.participants.remove, {
        participantId: bill.seats[name],
      })

    for (const name of ['Боби', 'Вики']) {
      await expect(remove(name)).rejects.toThrow(
        COMBINED_PAYMENT_MESSAGES.participantHasTransfer,
      )
    }
    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId: own.requestId,
    })
    await remove('Вики')
    expect(
      await bill.host.query(api.combinedPayments.listPendingForBill, {
        billId: bill.billId,
      }),
    ).toEqual([expect.objectContaining({ _id: covering.requestId })])
  })
})

describe('a transfer waiting for the Host, seen from another phone', () => {
  /** Ани sends 3,00 €, then her phone goes quiet and loses the seat. */
  async function aniSentAndLeft(t: TestConvex) {
    const bill = await seedClaimedBill(t)
    const first = await joinAsGuest(t, bill, bill.seats['Ани'])
    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      {
        billId: bill.billId,
        sessionToken: first.sessionToken,
        otherParticipantIds: [],
      },
    )
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: first.sessionToken,
    })
    return { bill, first, requestId }
  }

  it('lists only sent transfers to other signed-in phones and keeps the original phone’s transfer on reclaim', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const viki = await joinAsGuest(t, bill, bill.seats['Вики'])

    await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
    expect(await waitingSeats(t, bill, viki.sessionToken)).toEqual([])

    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [bill.seats['Боби']],
      },
    )
    expect(await waitingSeats(t, bill, viki.sessionToken)).toEqual([
      bill.seats['Ани'],
      bill.seats['Боби'],
    ])
    // Sender sees its own pending state instead, and the bare share link sees nothing.
    expect(await waitingSeats(t, bill, ani.sessionToken)).toEqual([])
    expect(await waitingSeats(t, bill)).toEqual([])

    // Same phone releasing and reclaiming keeps its own transfer idempotently.
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
    })
    await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: bill.seats['Ани'],
      sessionToken: ani.sessionToken,
    })
    expect(await waitingSeats(t, bill, ani.sessionToken)).toEqual([])
    const again = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
    expect(again.requestId).toBe(requestId)
  })

  it('blocks another phone claiming or covering the seat until the Host rejects or confirms', async () => {
    const t = setupConvex()
    const { bill, requestId } = await aniSentAndLeft(t)

    // Another phone covering Ани sees her waiting seat and cannot send for both.
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'], [
      bill.seats['Ани'],
    ])
    expect(await waitingSeats(t, bill, bobi.sessionToken)).toEqual([
      bill.seats['Ани'],
    ])
    const sendBobi = () =>
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        otherParticipantIds: [],
      })
    await expect(sendBobi()).rejects.toThrow(
      COMBINED_PAYMENT_MESSAGES.coveredPendingExists,
    )
    await t.mutation(api.guestSessions.updateCoveredSeats, {
      billId: bill.billId,
      sessionToken: bobi.sessionToken,
      coveredParticipantIds: [],
    })
    const bobiSent = await sendBobi()
    expect(bobiSent.totalCents).toBe(300)
    await t.mutation(api.combinedPayments.cancel, {
      billId: bill.billId,
      sessionToken: bobi.sessionToken,
      requestId: bobiSent.requestId,
    })

    // A second phone taking Ани's seat sees it and cannot send or reserve until Host rejects.
    const second = await joinAsGuest(t, bill, bill.seats['Ани'])
    expect(await waitingSeats(t, bill, second.sessionToken)).toEqual([
      bill.seats['Ани'],
    ])
    const sendSecond = () =>
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: second.sessionToken,
        otherParticipantIds: [],
      })
    await expect(sendSecond()).rejects.toThrow(
      COMBINED_PAYMENT_MESSAGES.ownTransferWaiting,
    )
    await expect(
      reserve(t, {
        billId: bill.billId,
        sessionToken: second.sessionToken,
        otherParticipantIds: [bill.seats['Вики']],
      }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.ownTransferWaiting)

    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId,
    })
    expect(await waitingSeats(t, bill, second.sessionToken)).toEqual([])
    const resent = await sendSecond()
    expect(resent.totalCents).toBe(300)

    // Confirming leaves nothing waiting and nothing left to send.
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: second.sessionToken,
    })
    const third = await joinAsGuest(t, bill, bill.seats['Ани'])
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId: resent.requestId,
    })
    expect(await waitingSeats(t, bill, third.sessionToken)).toEqual([])
    await expect(
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: third.sessionToken,
        otherParticipantIds: [],
      }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.payerNothingOwed)
  })

  it('does not block paying for others when owed is 0, nor paying a new line when the waiting transfer only covered someone else', async () => {
    const t = setupConvex()

    // Case A: Ани's own transfer waits, Host records her cash (owed=0) → second phone may pay for Вики.
    const { bill: billA } = await aniSentAndLeft(t)
    const secondA = await joinAsGuest(t, billA, billA.seats['Ани'])
    await billA.host.mutation(api.payments.add, {
      billId: billA.billId,
      participantId: billA.seats['Ани'],
      amountCents: 300,
    })
    expect(
      (
        await t.mutation(api.combinedPayments.recordTransfer, {
          billId: billA.billId,
          sessionToken: secondA.sessionToken,
          otherParticipantIds: [billA.seats['Вики']],
        })
      ).totalCents,
    ).toBe(300)

    // Case B: Ани paid cash, sent only for Боби, left, then got a new 5,00 € Десерт.
    const billB = await seedClaimedBill(t)
    const ani = billB.seats['Ани']
    await billB.host.mutation(api.payments.add, {
      billId: billB.billId,
      participantId: ani,
      amountCents: 300,
    })
    const firstB = await joinAsGuest(t, billB, ani)
    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: billB.billId,
      sessionToken: firstB.sessionToken,
      otherParticipantIds: [billB.seats['Боби']],
    })
    await t.mutation(api.guestSessions.release, {
      billId: billB.billId,
      sessionToken: firstB.sessionToken,
    })
    const dessertId = await billB.host.mutation(api.items.add, {
      billId: billB.billId,
      name: 'Десерт',
      unitPriceCents: 500,
    })
    await hostTakesUnits(billB, dessertId, [ani])

    // Second phone on Ани sees only Боби waiting and can pay Ани's new line.
    const secondB = await joinAsGuest(t, billB, ani)
    expect(await waitingSeats(t, billB, secondB.sessionToken)).toEqual([
      billB.seats['Боби'],
    ])
    const aniNew = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: billB.billId,
      sessionToken: secondB.sessionToken,
      otherParticipantIds: [],
    })
    expect(aniNew.totalCents).toBe(500)
    await t.mutation(api.combinedPayments.cancel, {
      billId: billB.billId,
      sessionToken: secondB.sessionToken,
      requestId: aniNew.requestId,
    })
    await t.mutation(api.guestSessions.release, {
      billId: billB.billId,
      sessionToken: secondB.sessionToken,
    })

    // Another phone covering Ани can also pay for both seats.
    const viki = await joinAsGuest(t, billB, billB.seats['Вики'], [ani])
    expect(
      (
        await t.mutation(api.combinedPayments.recordTransfer, {
          billId: billB.billId,
          sessionToken: viki.sessionToken,
          otherParticipantIds: [],
        })
      ).totalCents,
    ).toBe(800)
  })
})

describe('a rejected transfer', () => {
  async function sentAndRejected(t: TestConvex) {
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [],
      },
    )
    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId,
    })
    return { bill, ani, requestId }
  }

  async function endSession(t: TestConvex, sessionToken: string) {
    await t.run(async (ctx) => {
      const session = await ctx.db
        .query('guestSessions')
        .withIndex('by_sessionToken', (q) => q.eq('sessionToken', sessionToken))
        .unique()
      if (session) await ctx.db.delete(session._id)
    })
  }

  it('stays private to the sender token across reconnects, survives a dropped reservation, and clears on dismiss', async () => {
    const t = setupConvex()
    const { bill, ani, requestId } = await sentAndRejected(t)
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])

    // Private to the sender phone; another Guest sees null and cannot dismiss.
    expect(await rejectedFor(t, bill, bobi.sessionToken)).toBeNull()
    await expect(
      t.mutation(api.combinedPayments.dismissRejection, {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        requestId,
      }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.requestNotFound)

    // Dropping a new Reservation does not hide the rejection notice.
    await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
    await t.mutation(api.combinedPayments.reserve, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [],
    })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toEqual({
      requestId,
      totalCents: 300,
    })

    // After session expiry, a different phone on the seat never sees it, but the same token does.
    await endSession(t, ani.sessionToken)
    const otherPhone = await joinAsGuest(t, bill, bill.seats['Ани'])
    expect(await rejectedFor(t, bill, otherPhone.sessionToken)).toBeNull()
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()

    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: otherPhone.sessionToken,
    })
    await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: bill.seats['Ани'],
      sessionToken: ani.sessionToken,
    })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toEqual({
      requestId,
      totalCents: 300,
    })

    await t.mutation(api.combinedPayments.dismissRejection, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      requestId,
    })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()
  })

  it('clears permanently on a new transfer (even if cancelled or confirmed) and still shows for cover-only transfers', async () => {
    const t = setupConvex()
    const { bill, ani } = await sentAndRejected(t)
    const phone = { billId: bill.billId, sessionToken: ani.sessionToken }

    // Sending a new transfer clears the notice permanently, even if later cancelled or reserved again.
    const second = await t.mutation(api.combinedPayments.recordTransfer, {
      ...phone,
      otherParticipantIds: [],
    })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()
    await t.mutation(api.combinedPayments.cancel, {
      ...phone,
      requestId: second.requestId,
    })
    await reserve(t, { ...phone, otherParticipantIds: [bill.seats['Боби']] })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()

    // Confirming a resent transfer never brings back the old rejection.
    await t.mutation(api.combinedPayments.reserve, {
      ...phone,
      otherParticipantIds: [],
    })
    const third = await t.mutation(api.combinedPayments.recordTransfer, {
      ...phone,
      otherParticipantIds: [],
    })
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId: third.requestId,
    })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()

    // Now that Ани owes 0 herself, a rejected cover-only transfer for Вики still notifies her.
    const forViki = { ...phone, otherParticipantIds: [bill.seats['Вики']] }
    await reserve(t, forViki)
    const coverReq = await t.mutation(
      api.combinedPayments.recordTransfer,
      forViki,
    )
    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId: coverReq.requestId,
    })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toEqual({
      requestId: coverReq.requestId,
      totalCents: 300,
    })
  })

  it('clears permanently when settled by Share drop, pre-reject payment, or another Guest’s confirmed cover', async () => {
    const t = setupConvex()
    const { bill, ani } = await sentAndRejected(t)

    // Share drops to 0 → clears and stays gone even when the seat owes again.
    const aniBeer = {
      itemId: bill.itemIds[0],
      unitIndex: 0,
      participantId: bill.seats['Ани'],
    }
    await bill.host.mutation(api.assignments.leaveUnit, aniBeer)
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()
    await bill.host.mutation(api.assignments.joinUnit, aniBeer)
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()

    // Confirmed cover from another Guest clears a subsequent rejection.
    const resent = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [],
    })
    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId: resent.requestId,
    })
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    const cover = {
      billId: bill.billId,
      sessionToken: bobi.sessionToken,
      otherParticipantIds: [bill.seats['Ани']],
    }
    await reserve(t, cover)
    const coverSent = await t.mutation(
      api.combinedPayments.recordTransfer,
      cover,
    )
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId: coverSent.requestId,
    })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()

    // Settled in cash before Host rejects → stays gone even after a tip adds new balance.
    const viki = await joinAsGuest(t, bill, bill.seats['Вики'])
    const vikiReq = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: viki.sessionToken,
      otherParticipantIds: [],
    })
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Вики'],
      amountCents: 300,
    })
    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId: vikiReq.requestId,
    })
    expect(await rejectedFor(t, bill, viki.sessionToken)).toBeNull()
    await bill.host.mutation(api.bills.update, {
      billId: bill.billId,
      tipCents: 60,
    })
    expect(await rejectedFor(t, bill, viki.sessionToken)).toBeNull()
  })

  it('clears once cash (partial or full, including in the same millisecond) is recorded after rejection', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(5_000)
      const t = setupConvex()
      const { bill, ani } = await sentAndRejected(t)

      // Partial cash in the exact same millisecond as rejection clears the notice.
      await bill.host.mutation(api.payments.add, {
        billId: bill.billId,
        participantId: bill.seats['Ани'],
        amountCents: 100,
      })
      expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()

      // Full cash recorded later also clears a rejection notice.
      const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
      const bobiReq = await t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        otherParticipantIds: [],
      })
      vi.setSystemTime(6_000)
      await bill.host.mutation(api.combinedPayments.reject, {
        billId: bill.billId,
        requestId: bobiReq.requestId,
      })
      vi.setSystemTime(7_000)
      await bill.host.mutation(api.payments.add, {
        billId: bill.billId,
        participantId: bill.seats['Боби'],
        amountCents: 300,
      })
      expect(await rejectedFor(t, bill, bobi.sessionToken)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('privacy projections and authorization', () => {
  it('each screen gets only its own projection of a request and hides other Guests’ payment amounts', async () => {
    const t = setupConvex()

    // Request projections for payer, Host, and covered Guest.
    const billA = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, billA, billA.seats['Ани'])
    const bobiA = await joinAsGuest(t, billA, billA.seats['Боби'])
    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      {
        billId: billA.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [billA.seats['Боби']],
      },
    )
    const onScreen = {
      _id: requestId,
      coveredParticipantIds: [billA.seats['Боби']],
      totalCents: 600,
      transferInitiatedAt: expect.any(Number),
    }
    expect(
      await t.query(api.combinedPayments.getPendingForGuest, {
        billId: billA.billId,
        sessionToken: ani.sessionToken,
      }),
    ).toEqual({
      ...onScreen,
      // Its own request only: what it pays for each seat.
      amountBySeat: {
        [billA.seats['Ани']]: 300,
        [billA.seats['Боби']]: 300,
      },
    })
    expect(
      await billA.host.query(api.combinedPayments.listPendingForBill, {
        billId: billA.billId,
      }),
    ).toEqual([
      {
        ...onScreen,
        payerParticipantId: billA.seats['Ани'],
        seats: [
          { participantId: billA.seats['Ани'], cents: 300 },
          { participantId: billA.seats['Боби'], cents: 300 },
        ],
      },
    ])
    expect(
      await t.query(api.combinedPayments.getPendingCoverForGuest, {
        billId: billA.billId,
        sessionToken: bobiA.sessionToken,
      }),
    ).toEqual({ payerName: 'Ани', coveredAmountCents: 300, sent: true })

    // getForGuest counts only this phone's money as sentByMeCents and hides others' paidCents.
    const billB = await seedClaimedBill(t)
    await billB.host.mutation(api.payments.add, {
      billId: billB.billId,
      participantId: billB.seats['Вики'],
      amountCents: 100,
    })
    await billB.host.mutation(api.payments.add, {
      billId: billB.billId,
      participantId: billB.seats['Ани'],
      amountCents: 300,
    })
    const bobiB = await joinAsGuest(t, billB, billB.seats['Боби'], [
      billB.seats['Вики'],
    ])
    const sent = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: billB.billId,
      sessionToken: bobiB.sessionToken,
      otherParticipantIds: [],
    })
    expect(sent.totalCents).toBe(500)
    await billB.host.mutation(api.combinedPayments.confirm, {
      billId: billB.billId,
      requestId: sent.requestId,
    })
    const view = await t.query(api.bills.getForGuest, {
      billId: billB.billId,
      shareToken: billB.shareToken,
      sessionToken: bobiB.sessionToken,
    })
    expect(view.sentByMeCents).toBe(500)
    const row = (name: string) =>
      view.participantBalances.find(
        (balance) => balance.participantId === billB.seats[name],
      )
    expect(row('Вики')).toMatchObject({ paidCents: 300 })
    expect(row('Ани')).not.toHaveProperty('paidCents')
  })

  it('another phone cannot act on someone else’s request, and only the Host can confirm, reject, refund, or undoRefund', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    await seedBill(t, { hostIdentity: { subject: 'user_stranger' } })
    const stranger = t.withIdentity({ subject: 'user_stranger' })
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])

    // Боби cannot cancel or send Ани's reservation; he can only send his own.
    const anis = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Вики']],
    })
    await expect(
      t.mutation(api.combinedPayments.cancel, {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        requestId: anis.requestId,
      }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.requestNotFound)

    const bobis = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: bobi.sessionToken,
      otherParticipantIds: [],
    })
    expect(bobis.requestId).not.toBe(anis.requestId)
    const anisRow = await t.run((ctx) => ctx.db.get(anis.requestId))
    expect(anisRow?.status).toBe('pending')
    expect(anisRow?.transferInitiatedAt).toBeUndefined()

    // Stranger cannot confirm or reject; Host rejects Боби's transfer cleanly.
    for (const action of [
      api.combinedPayments.confirm,
      api.combinedPayments.reject,
    ]) {
      await expect(
        stranger.mutation(action, {
          billId: bill.billId,
          requestId: bobis.requestId,
        }),
      ).rejects.toThrow()
    }
    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId: bobis.requestId,
    })
    expect(await t.run((ctx) => ctx.db.get(bobis.requestId))).toMatchObject({
      status: 'rejected',
    })
    expect(await paymentsFor(t, bill.seats['Боби'])).toEqual([])

    // Create overpay for Ани, then verify stranger cannot refund or undoRefund.
    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Вики']],
    })
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId: anis.requestId,
    })
    await bill.host.mutation(api.assignments.leaveUnit, {
      itemId: bill.itemIds[0],
      unitIndex: 2,
      participantId: bill.seats['Вики'],
    })
    await expect(
      stranger.mutation(api.payments.refund, {
        billId: bill.billId,
        toParticipantId: bill.seats['Ани'],
        amountCents: 300,
      }),
    ).rejects.toThrow()
    await expect(
      stranger.mutation(api.payments.undoRefund, {
        billId: bill.billId,
        toParticipantId: bill.seats['Ани'],
      }),
    ).rejects.toThrow()
  })
})

describe('giving overpay back', () => {
  /**
   * Вики paid 1,00 € in cash, then Ани's transfer covered Вики's other
   * 2,00 €; then the Host moved Вики's beer to Боби.
   */
  async function overpaidByTwo(t: TestConvex) {
    const bill = await seedClaimedBill(t)
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Вики'],
      amountCents: 100,
    })
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Вики']],
    })
    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [bill.seats['Вики']],
      },
    )
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })
    await bill.host.mutation(api.assignments.leaveUnit, {
      itemId: bill.itemIds[0],
      unitIndex: 2,
      participantId: bill.seats['Вики'],
    })
    await bill.host.mutation(api.assignments.joinUnit, {
      itemId: bill.itemIds[0],
      unitIndex: 2,
      participantId: bill.seats['Боби'],
    })
    return { bill, ani }
  }

  const vikiAs = async (
    t: TestConvex,
    bill: Awaited<ReturnType<typeof seedClaimedBill>>,
    sessionToken: string,
  ) => {
    const view = await t.query(api.bills.getForGuest, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      sessionToken,
    })
    return {
      viki: view.participantBalances.find(
        (row) => row.participantId === bill.seats['Вики'],
      ),
      sentByMeCents: view.sentByMeCents,
    }
  }

  const refundsTo = async (
    t: TestConvex,
    bill: Awaited<ReturnType<typeof seedClaimedBill>>,
    to: string,
  ) =>
    (
      await t.run((ctx) =>
        ctx.db
          .query('payments')
          .withIndex('by_billId', (q) => q.eq('billId', bill.billId))
          .collect(),
      )
    ).filter((row) => row.refundToParticipantId === to)

  it('splits overpay newest-first per phone, guards stale refund amounts, and records „Върнах ги“ once', async () => {
    const t = setupConvex()
    const { bill, ani } = await overpaidByTwo(t)

    // Each phone sees only its own overpay slice.
    expect(await vikiAs(t, bill, ani.sessionToken)).toMatchObject({
      viki: { overpaid: [{ toId: bill.seats['Ани'], cents: 200 }] },
      sentByMeCents: 500,
    })
    const viki = await joinAsGuest(t, bill, bill.seats['Вики'])
    expect((await vikiAs(t, bill, viki.sessionToken)).viki).toMatchObject({
      overpaid: [{ toId: bill.seats['Вики'], cents: 100 }],
      overpaidCents: 100,
    })

    // Stale amount is refused; exact amount records once and flips guest view to returned.
    const giveBack = (amountCents: number) =>
      bill.host.mutation(api.payments.refund, {
        billId: bill.billId,
        toParticipantId: bill.seats['Ани'],
        amountCents,
      })
    await expect(giveBack(150)).rejects.toThrow(
      PAYMENT_MESSAGES.refundAmountChanged,
    )
    expect((await giveBack(200)).amountCents).toBe(200)
    expect((await vikiAs(t, bill, ani.sessionToken)).viki).toMatchObject({
      overpaid: [],
      returned: [{ toId: bill.seats['Ани'], cents: 200 }],
    })
    await expect(giveBack(200)).rejects.toThrow(
      PAYMENT_MESSAGES.nothingToReturn,
    )
  })

  it('refunds across multiple seats with one timestamp, undoes newest batch only, and lets either undoRefund or undoLast revert a batch', async () => {
    const t = setupConvex()
    const { bill, ani } = await overpaidByTwo(t)
    const toAni = bill.seats['Ани']

    const base = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      // Two separate refunds at different timestamps: undoRefund reverts only the newest.
      vi.setSystemTime(base + 1_000)
      await bill.host.mutation(api.payments.refund, {
        billId: bill.billId,
        toParticipantId: toAni,
        amountCents: 200,
      })
      await bill.host.mutation(api.assignments.joinUnit, {
        itemId: bill.itemIds[0],
        unitIndex: 0,
        participantId: bill.seats['Вики'],
      })
      vi.setSystemTime(base + 2_000)
      await bill.host.mutation(api.payments.refund, {
        billId: bill.billId,
        toParticipantId: toAni,
        amountCents: 150,
      })
      expect(
        (await refundsTo(t, bill, toAni)).map((r) => r.amountCents),
      ).toEqual(expect.arrayContaining([-200, -150]))

      await bill.host.mutation(api.payments.undoRefund, {
        billId: bill.billId,
        toParticipantId: toAni,
      })
      expect(await refundsTo(t, bill, toAni)).toEqual([
        expect.objectContaining({
          participantId: bill.seats['Вики'],
          amountCents: -200,
        }),
      ])
      await bill.host.mutation(api.payments.undoRefund, {
        billId: bill.billId,
        toParticipantId: toAni,
      })
      await expect(
        bill.host.mutation(api.payments.undoRefund, {
          billId: bill.billId,
          toParticipantId: toAni,
        }),
      ).rejects.toThrow()

      // Now Ани is 1,50 € over on both Ани and Вики (3,00 € total): one refund hits both seats.
      await expect(
        bill.host.mutation(api.payments.refund, {
          billId: bill.billId,
          toParticipantId: toAni,
          amountCents: 200,
        }),
      ).rejects.toThrow(PAYMENT_MESSAGES.refundAmountChanged)
      vi.setSystemTime(base + 3_000)
      expect(
        (
          await bill.host.mutation(api.payments.refund, {
            billId: bill.billId,
            toParticipantId: toAni,
            amountCents: 300,
          })
        ).amountCents,
      ).toBe(300)

      const rows = await refundsTo(t, bill, toAni)
      expect(
        rows.map((row) => [row.participantId, row.amountCents]).sort(),
      ).toEqual(
        [
          [bill.seats['Ани'], -150],
          [bill.seats['Вики'], -150],
        ].sort(),
      )
      expect(new Set(rows.map((row) => row.paidAt)).size).toBe(1)
      expect((await vikiAs(t, bill, ani.sessionToken)).viki).toMatchObject({
        overpaid: [],
        returned: [{ toId: toAni, cents: 150 }],
      })

      // undoLast on one seat reverts the entire multi-seat refund batch.
      await bill.host.mutation(api.payments.undoLast, {
        billId: bill.billId,
        participantId: bill.seats['Вики'],
      })
      expect(await refundsTo(t, bill, toAni)).toEqual([])
      expect(await paymentsFor(t, bill.seats['Вики'])).toHaveLength(2)
      expect((await vikiAs(t, bill, ani.sessionToken)).viki).toMatchObject({
        overpaid: [{ toId: toAni, cents: 150 }],
        returned: [],
      })

      // undoRefund also reverts the entire multi-seat refund batch.
      vi.setSystemTime(base + 4_000)
      await bill.host.mutation(api.payments.refund, {
        billId: bill.billId,
        toParticipantId: toAni,
        amountCents: 300,
      })
      await bill.host.mutation(api.payments.undoRefund, {
        billId: bill.billId,
        toParticipantId: toAni,
      })
      expect(await refundsTo(t, bill, toAni)).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('assignAll includes a Share-0 seat holding overpay (unrefunded or refunded), and finalize does not wait for refunds', async () => {
    const t = setupConvex()
    const { bill } = await overpaidByTwo(t)

    // Unrefunded overpay on Share-0 seat Вики: assignAll succeeds.
    const bread1 = await bill.host.mutation(api.items.add, {
      billId: bill.billId,
      name: 'Хляб',
      unitPriceCents: 200,
    })
    await bill.host.mutation(api.assignments.assignAll, {
      billId: bill.billId,
      participantIds: [bill.hostSeat, bill.seats['Боби'], bill.seats['Вики']],
    })
    await bill.host.mutation(api.items.remove, { itemId: bread1 })

    // Refunded overpay on Share-0 seat Вики: assignAll still succeeds.
    for (const [to, amountCents] of [
      [bill.seats['Ани'], 200],
      [bill.seats['Вики'], 100],
    ] as const) {
      await bill.host.mutation(api.payments.refund, {
        billId: bill.billId,
        toParticipantId: to,
        amountCents,
      })
    }
    const bread2 = await bill.host.mutation(api.items.add, {
      billId: bill.billId,
      name: 'Хляб',
      unitPriceCents: 200,
    })
    await bill.host.mutation(api.assignments.assignAll, {
      billId: bill.billId,
      participantIds: [bill.hostSeat, bill.seats['Боби'], bill.seats['Вики']],
    })
    await bill.host.mutation(api.items.remove, { itemId: bread2 })

    // Restore open overpay, pay Боби's 6,00 €, and verify finalize closes without altering payments.
    for (const to of [bill.seats['Ани'], bill.seats['Вики']]) {
      await bill.host.mutation(api.payments.undoRefund, {
        billId: bill.billId,
        toParticipantId: to,
      })
    }
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Боби'],
      amountCents: 600,
    })
    const before = await paymentsFor(t, bill.seats['Вики'])
    await bill.host.mutation(api.bills.finalize, { billId: bill.billId })
    expect(await t.run((ctx) => ctx.db.get(bill.billId))).toMatchObject({
      status: 'final',
    })
    expect(await paymentsFor(t, bill.seats['Вики'])).toEqual(before)
  })

  it('nets a sender’s shortfall when net overpaid, preserves full overpay when still owing, and wires into listGuestBalances and finalize', async () => {
    const t = setupConvex()

    // Case 1: Боби is net overpaid (+0,47 € own, -0,09 € Мария) → refund nets to 0,38 € and bill closes.
    const bill1 = await seedBill(t, {
      guests: ['Боби', 'Мария'],
      items: [
        { name: 'Супа', unitPriceCents: 453, quantity: 1 },
        { name: 'Салата', unitPriceCents: 509, quantity: 1 },
      ],
    })
    await hostTakesUnits(bill1, bill1.itemIds[0], [bill1.seats['Боби']])
    await hostTakesUnits(bill1, bill1.itemIds[1], [bill1.seats['Мария']])
    await t.run(async (ctx) => {
      await ctx.db.insert('payments', {
        billId: bill1.billId,
        participantId: bill1.seats['Боби'],
        amountCents: 500,
        paidAt: 1,
      })
      await ctx.db.insert('payments', {
        billId: bill1.billId,
        participantId: bill1.seats['Мария'],
        amountCents: 500,
        paidAt: 1,
        paidByParticipantId: bill1.seats['Боби'],
      })
    })
    const giveBack1 = (amountCents: number) =>
      bill1.host.mutation(api.payments.refund, {
        billId: bill1.billId,
        toParticipantId: bill1.seats['Боби'],
        amountCents,
      })
    await expect(giveBack1(47)).rejects.toThrow(
      PAYMENT_MESSAGES.refundAmountChanged,
    )
    expect((await giveBack1(38)).amountCents).toBe(38)
    await bill1.host.mutation(api.bills.finalize, { billId: bill1.billId })
    expect(await t.run((ctx) => ctx.db.get(bill1.billId))).toMatchObject({
      status: 'final',
    })

    // Case 2: Боби is still net owing (+6 € own, -8 € Мария) → gets all 6 € back, summary shows 8 € on Мария, finalize waits until paid.
    const bill2 = await seedBill(t, {
      guests: ['Боби', 'Мария'],
      items: [
        { name: 'Пържола', unitPriceCents: 1400, quantity: 1 },
        { name: 'Десерт', unitPriceCents: 1800, quantity: 1 },
      ],
    })
    await hostTakesUnits(bill2, bill2.itemIds[0], [bill2.seats['Боби']])
    await hostTakesUnits(bill2, bill2.itemIds[1], [bill2.seats['Мария']])
    await t.run(async (ctx) => {
      await ctx.db.insert('payments', {
        billId: bill2.billId,
        participantId: bill2.seats['Боби'],
        amountCents: 2000,
        paidAt: 1,
      })
      await ctx.db.insert('payments', {
        billId: bill2.billId,
        participantId: bill2.seats['Мария'],
        amountCents: 1000,
        paidAt: 1,
        paidByParticipantId: bill2.seats['Боби'],
      })
    })
    await bill2.host.mutation(api.bills.update, {
      billId: bill2.billId,
      restaurantName: 'Механа',
    })
    const summary = await t.run((ctx) => ctx.db.get(bill2.billId))
    expect(
      summary?.listGuestBalances?.find(
        (row) => row.participantId === bill2.seats['Мария'],
      )?.balanceCents,
    ).toBe(800)

    const giveBack2 = (amountCents: number) =>
      bill2.host.mutation(api.payments.refund, {
        billId: bill2.billId,
        toParticipantId: bill2.seats['Боби'],
        amountCents,
      })
    const cashMaria = (amountCents: number) =>
      bill2.host.mutation(api.payments.add, {
        billId: bill2.billId,
        participantId: bill2.seats['Мария'],
        amountCents,
      })
    const close2 = () =>
      bill2.host.mutation(api.bills.finalize, { billId: bill2.billId })

    expect((await giveBack2(600)).amountCents).toBe(600)
    await bill2.host.mutation(api.payments.undoRefund, {
      billId: bill2.billId,
      toParticipantId: bill2.seats['Боби'],
    })
    await cashMaria(200)
    await expect(close2()).rejects.toThrow()
    await expect(giveBack2(400)).rejects.toThrow(
      PAYMENT_MESSAGES.refundAmountChanged,
    )
    expect((await giveBack2(600)).amountCents).toBe(600)
    await expect(close2()).rejects.toThrow()
    await cashMaria(600)
    await close2()
  })

  it('seat removal and removeAllGuests block active or cross-seat payments atomically, and allow removal once refunded', async () => {
    const t = setupConvex()

    // Part 1: active payments and cross-seat payments block removal until refunded, preserving others' payments.
    const { bill } = await overpaidByTwo(t)
    await expect(
      bill.host.mutation(api.participants.remove, {
        participantId: bill.seats['Вики'],
      }),
    ).rejects.toThrow(PAYMENT_MESSAGES.seatHasPayments('Вики'))
    await expect(
      bill.host.mutation(api.participants.removeAllGuests, {
        billId: bill.billId,
      }),
    ).rejects.toThrow(PAYMENT_MESSAGES.seatHasPayments('Ани'))

    await bill.host.mutation(api.payments.undoLast, {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
    })
    await expect(
      bill.host.mutation(api.participants.remove, {
        participantId: bill.seats['Ани'],
      }),
    ).rejects.toThrow(PAYMENT_MESSAGES.seatPaidForOthers('Ани'))

    await bill.host.mutation(api.payments.refund, {
      billId: bill.billId,
      toParticipantId: bill.seats['Ани'],
      amountCents: 200,
    })
    await bill.host.mutation(api.participants.remove, {
      participantId: bill.seats['Ани'],
    })
    expect(await paymentsFor(t, bill.seats['Вики'])).toEqual([
      expect.objectContaining({ amountCents: 100 }),
    ])
    const viki = await joinAsGuest(t, bill, bill.seats['Вики'])
    expect((await vikiAs(t, bill, viki.sessionToken)).viki).toMatchObject({
      overpaid: [{ toId: bill.seats['Вики'], cents: 100 }],
      returned: [],
    })

    // Part 2: removeAllGuests checks every guest before deleting any seat or assignment.
    const bill2 = await seedBill(t, { guests: ['Ани', 'Боби'] })
    await hostTakesUnits(bill2, bill2.itemIds[0], [bill2.seats['Ани']])
    await t.run((ctx) =>
      ctx.db.insert('payments', {
        billId: bill2.billId,
        participantId: bill2.seats['Боби'],
        amountCents: 300,
        paidAt: Date.now(),
      }),
    )
    await expect(
      bill2.host.mutation(api.participants.removeAllGuests, {
        billId: bill2.billId,
      }),
    ).rejects.toThrow(PAYMENT_MESSAGES.seatHasPayments('Боби'))
    const left = await t.run(async (ctx) => ({
      ani: await ctx.db.get(bill2.seats['Ани']),
      bobi: await ctx.db.get(bill2.seats['Боби']),
      aniUnits: await ctx.db
        .query('itemAssignments')
        .withIndex('by_participantId', (q) =>
          q.eq('participantId', bill2.seats['Ани']),
        )
        .collect(),
    }))
    expect(left.ani).not.toBeNull()
    expect(left.bobi).not.toBeNull()
    expect(left.aniUnits).toHaveLength(1)
    expect(await paymentsFor(t, bill2.seats['Боби'])).toHaveLength(1)
  })
})
