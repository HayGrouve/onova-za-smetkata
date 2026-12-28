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

describe('a Guest paying their own Share', () => {
  it('shows up for the Host right away and is recorded on confirm', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])

    const { requestId, totalCents } = await t.mutation(
      api.combinedPayments.recordTransfer,
      {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [],
      },
    )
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
  })

  it('a Guest with nothing left to pay cannot start a payment', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
      amountCents: 300,
    })
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])

    await expect(
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [],
      }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.payerNothingOwed)
  })
})

describe('paying for others', () => {
  it('stays hidden until Revolut opens, then pays every seat on confirm', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const pending = () =>
      bill.host.query(api.combinedPayments.listPendingForBill, {
        billId: bill.billId,
      })

    const { requestId, totalCents } = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
    expect(totalCents).toBe(600)
    expect(await pending()).toEqual([])
    await expect(
      bill.host.mutation(api.combinedPayments.confirm, {
        billId: bill.billId,
        requestId,
      }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.transferNotInitiated)

    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
    expect(await pending()).toEqual([
      expect.objectContaining({ _id: requestId, totalCents: 600 }),
    ])
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })

    for (const seat of [bill.seats['Ани'], bill.seats['Боби']]) {
      expect(await paymentsFor(t, seat)).toEqual([
        expect.objectContaining({
          amountCents: 300,
          note: COMBINED_PAYMENT_MESSAGES.combinedPaymentNote,
        }),
      ])
    }
    expect(await paymentsFor(t, bill.seats['Вики'])).toEqual([])
  })

  it('one seat cannot be in two pay-for-others requests', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    const cover = (sessionToken: string) =>
      reserve(t, {
        billId: bill.billId,
        sessionToken,
        otherParticipantIds: [bill.seats['Вики']],
      })

    await cover(ani.sessionToken)
    await expect(cover(bobi.sessionToken)).rejects.toThrow(
      COMBINED_PAYMENT_MESSAGES.coveredPendingExists,
    )
  })

  it('a Guest whose own transfer is on its way cannot be paid for again', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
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

    // Switching an existing pick over to Боби is refused the same way.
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

  it('a Guest someone else is paying for cannot send their own transfer', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })

    for (const attempt of [
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        otherParticipantIds: [],
      }),
      reserve(t, {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        otherParticipantIds: [bill.seats['Вики']],
      }),
    ]) {
      await expect(attempt).rejects.toThrow(
        COMBINED_PAYMENT_MESSAGES.payerCoveredByOther,
      )
    }
  })

  it('confirm records what was sent even if the covered Guest paid meanwhile', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const { requestId } = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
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
    // Боби paid twice: the second 3,00 € came from Ани's transfer.
    expect(await paymentsFor(t, bill.seats['Боби'])).toEqual([
      expect.objectContaining({ amountCents: 300 }),
      expect.objectContaining({
        amountCents: 300,
        paidByParticipantId: bill.seats['Ани'],
      }),
    ])
  })
})

describe('a transfer the Share shrank under', () => {
  it('confirm records the amount the Guest sent, so the seat is overpaid', async () => {
    const t = setupConvex()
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
    // The Host gives Ани's beer to Боби after Ани sent 3,00 €.
    await bill.host.mutation(api.assignments.leaveUnit, {
      itemId: bill.itemIds[0],
      unitIndex: 0,
      participantId: bill.seats['Ани'],
    })
    await bill.host.mutation(api.assignments.joinUnit, {
      itemId: bill.itemIds[0],
      unitIndex: 0,
      participantId: bill.seats['Боби'],
    })

    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })

    expect(await paymentsFor(t, bill.seats['Ани'])).toEqual([
      expect.objectContaining({ amountCents: 300 }),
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

  it('cash by hand is still capped at what the seat owes', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    await expect(
      bill.host.mutation(api.payments.add, {
        billId: bill.billId,
        participantId: bill.seats['Ани'],
        amountCents: 301,
      }),
    ).rejects.toThrow('Сумата надвишава дължимото.')
    expect(await paymentsFor(t, bill.seats['Ани'])).toEqual([])
  })
})

describe('a Share above 9 999 €', () => {
  async function seedWedding(t: TestConvex) {
    const bill = await seedBill(t, {
      guests: ['Ани'],
      items: [{ name: 'Кетъринг', unitPriceCents: 600_000, quantity: 2 }],
    })
    await hostTakesUnits(bill, bill.itemIds[0], [
      bill.seats['Ани'],
      bill.seats['Ани'],
    ])
    return bill
  }

  it('is confirmed when it comes as a transfer', async () => {
    const t = setupConvex()
    const bill = await seedWedding(t)
    const { sessionToken } = await joinAsGuest(t, bill, bill.seats['Ани'])
    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      { billId: bill.billId, sessionToken, otherParticipantIds: [] },
    )
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })
    expect(await paymentsFor(t, bill.seats['Ани'])).toEqual([
      expect.objectContaining({ amountCents: 1_200_000 }),
    ])
  })

  it('is recorded by the Host as cash, and never above the Share', async () => {
    const t = setupConvex()
    const bill = await seedWedding(t)
    const pay = (amountCents: number) =>
      bill.host.mutation(api.payments.add, {
        billId: bill.billId,
        participantId: bill.seats['Ани'],
        amountCents,
      })
    await expect(pay(1_200_001)).rejects.toThrow('надвишава')
    await pay(1_200_000)
  })
})

describe('money that went back counts as not paid', () => {
  /** Ани sends 6,00 € for six 1,00 € beers, then three go back: 3,00 € over. */
  async function aniOverpaidThree(t: TestConvex) {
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
    return { bill, ani }
  }

  it('caps cash at the Share minus what was paid net of refunds', async () => {
    const t = setupConvex()
    const { bill, ani } = await aniOverpaidThree(t)
    // A beer comes back: Share 4,00 €, paid 6,00 € with 3,00 € returned.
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
  })

  it('lets a seat go once all its money went back', async () => {
    const t = setupConvex()
    const { bill, ani } = await aniOverpaidThree(t)
    for (const unitIndex of [0, 1, 2]) {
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
})

describe('one request per phone, priced when it is sent', () => {
  it('sending prices afresh: a Guest who paid meanwhile drops out', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const { requestId } = await reserve(t, {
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

    expect(sent).toEqual({ requestId, totalCents: 600 })
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
      coveredParticipantIds: [bill.seats['Вики']],
      transferInitiatedAt: expect.any(Number),
    })
  })

  it('picking nobody drops the Reservation and frees the seat', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    const { requestId } = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })

    expect(
      await t.mutation(api.combinedPayments.reserve, {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [],
      }),
    ).toBeNull()
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
      status: 'cancelled',
    })
    await expect(
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        otherParticipantIds: [],
      }),
    ).resolves.toMatchObject({ totalCents: 300 })
  })

  it('Covered seats are always in the request; a sent one is not sent twice', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'], [
      bill.seats['Вики'],
    ])
    const send = () =>
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [],
      })

    const first = await send()
    expect(first.totalCents).toBe(600)
    expect(await send()).toEqual(first)
    await expect(
      reserve(t, {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [bill.seats['Боби']],
      }),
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
  })
})

describe('when a seat leaves the bill', () => {
  it('removing a Participant cancels unsent requests that pay for or cover them', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const covering = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })

    await bill.host.mutation(api.participants.remove, {
      participantId: bill.seats['Боби'],
    })

    expect(await t.run((ctx) => ctx.db.get(covering.requestId))).toMatchObject({
      status: 'cancelled',
    })
  })

  it('a seat with a sent transfer stays until the Host settles the transfer', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const vicky = await joinAsGuest(t, bill, bill.seats['Вики'])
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
      sessionToken: vicky.sessionToken,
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

  it('a second phone on the seat sees it and cannot send again', async () => {
    const t = setupConvex()
    const { bill, requestId } = await aniSentAndLeft(t)
    const second = await joinAsGuest(t, bill, bill.seats['Ани'])

    expect(await waitingSeats(t, bill, second.sessionToken)).toEqual([
      bill.seats['Ани'],
    ])
    const send = () =>
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: second.sessionToken,
        otherParticipantIds: [],
      })
    await expect(send()).rejects.toThrow(
      COMBINED_PAYMENT_MESSAGES.ownTransferWaiting,
    )
    await expect(
      reserve(t, {
        billId: bill.billId,
        sessionToken: second.sessionToken,
        otherParticipantIds: [bill.seats['Вики']],
      }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.ownTransferWaiting)

    // „Не виждам превода“ clears it: the seat can be paid again.
    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId,
    })
    expect(await waitingSeats(t, bill, second.sessionToken)).toEqual([])
    expect((await send()).totalCents).toBe(300)
  })

  it('confirming it leaves nothing to send', async () => {
    const t = setupConvex()
    const { bill, requestId } = await aniSentAndLeft(t)
    const second = await joinAsGuest(t, bill, bill.seats['Ани'])
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })
    expect(await waitingSeats(t, bill, second.sessionToken)).toEqual([])
    await expect(
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: second.sessionToken,
        otherParticipantIds: [],
      }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.payerNothingOwed)
  })

  it('a phone covering the seat sees it and cannot send for both', async () => {
    const t = setupConvex()
    const { bill } = await aniSentAndLeft(t)
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'], [
      bill.seats['Ани'],
    ])
    expect(await waitingSeats(t, bill, bobi.sessionToken)).toEqual([
      bill.seats['Ани'],
    ])
    const send = () =>
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        otherParticipantIds: [],
      })
    await expect(send()).rejects.toThrow(
      COMBINED_PAYMENT_MESSAGES.coveredPendingExists,
    )

    // Without Ани the phone pays its own Share.
    await t.mutation(api.guestSessions.updateCoveredSeats, {
      billId: bill.billId,
      sessionToken: bobi.sessionToken,
      coveredParticipantIds: [],
    })
    expect((await send()).totalCents).toBe(300)
  })

  it('a seat another phone sent for is listed too; an unsent pick is not', async () => {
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
    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
    expect(await waitingSeats(t, bill, viki.sessionToken)).toEqual([
      bill.seats['Ани'],
      bill.seats['Боби'],
    ])
    // Its own transfer is told by „Чака“, and the link alone tells nothing.
    expect(await waitingSeats(t, bill, ani.sessionToken)).toEqual([])
    expect(await waitingSeats(t, bill)).toEqual([])
  })

  it('a seat that owes nothing may still pay for others meanwhile', async () => {
    const t = setupConvex()
    const { bill } = await aniSentAndLeft(t)
    const second = await joinAsGuest(t, bill, bill.seats['Ани'])
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
      amountCents: 300,
    })
    const sent = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: second.sessionToken,
      otherParticipantIds: [bill.seats['Вики']],
    })
    expect(sent.totalCents).toBe(300)
  })

  describe('that was only for someone else', () => {
    /** Ани paid in cash, sent 3,00 € only for Боби, left; now she owes 5,00 €. */
    async function aniSentForBobi(t: TestConvex) {
      const bill = await seedClaimedBill(t)
      const ani = bill.seats['Ани']
      await bill.host.mutation(api.payments.add, {
        billId: bill.billId,
        participantId: ani,
        amountCents: 300,
      })
      const first = await joinAsGuest(t, bill, ani)
      await t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: first.sessionToken,
        otherParticipantIds: [bill.seats['Боби']],
      })
      await t.mutation(api.guestSessions.release, {
        billId: bill.billId,
        sessionToken: first.sessionToken,
      })
      const itemId = await bill.host.mutation(api.items.add, {
        billId: bill.billId,
        name: 'Десерт',
        unitPriceCents: 500,
      })
      await hostTakesUnits(bill, itemId, [ani])
      return { bill, ani }
    }

    it('does not keep the sender from paying a new line of their own', async () => {
      const t = setupConvex()
      const { bill, ani } = await aniSentForBobi(t)
      const second = await joinAsGuest(t, bill, ani)
      expect(await waitingSeats(t, bill, second.sessionToken)).toEqual([
        bill.seats['Боби'],
      ])
      const sent = await t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: second.sessionToken,
        otherParticipantIds: [],
      })
      expect(sent.totalCents).toBe(500)
    })

    it('nor someone else from paying it for them', async () => {
      const t = setupConvex()
      const { bill, ani } = await aniSentForBobi(t)
      const viki = await joinAsGuest(t, bill, bill.seats['Вики'], [ani])
      const sent = await t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: viki.sessionToken,
        otherParticipantIds: [],
      })
      expect(sent.totalCents).toBe(800)
    })
  })

  it('the same phone coming back keeps its transfer', async () => {
    const t = setupConvex()
    const { bill, first, requestId } = await aniSentAndLeft(t)
    await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: bill.seats['Ани'],
      sessionToken: first.sessionToken,
    })
    expect(await waitingSeats(t, bill, first.sessionToken)).toEqual([])
    const again = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: first.sessionToken,
      otherParticipantIds: [],
    })
    expect(again.requestId).toBe(requestId)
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
  const rejectedFor = (
    t: TestConvex,
    bill: { billId: Id<'bills'> },
    sessionToken: string,
  ) =>
    t.query(api.combinedPayments.getRejectedForGuest, {
      billId: bill.billId,
      sessionToken,
    })

  it('tells the phone that sent it, until it is dismissed', async () => {
    const t = setupConvex()
    const { bill, ani, requestId } = await sentAndRejected(t)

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

  it('stays private to that phone', async () => {
    const t = setupConvex()
    const { bill, requestId } = await sentAndRejected(t)
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])

    expect(await rejectedFor(t, bill, bobi.sessionToken)).toBeNull()
    await expect(
      t.mutation(api.combinedPayments.dismissRejection, {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        requestId,
      }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.requestNotFound)
  })

  it('is forgotten once the phone sends a new transfer', async () => {
    const t = setupConvex()
    const { bill, ani } = await sentAndRejected(t)
    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [],
    })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()
  })

  it('goes away once the Host records the money in cash', async () => {
    const t = setupConvex()
    const { bill, ani } = await sentAndRejected(t)
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
      amountCents: 300,
    })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()
  })

  it('goes away once another Guest covers the seat and is confirmed', async () => {
    const t = setupConvex()
    const { bill, ani } = await sentAndRejected(t)
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    await reserve(t, {
      billId: bill.billId,
      sessionToken: bobi.sessionToken,
      otherParticipantIds: [bill.seats['Ани']],
    })
    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        otherParticipantIds: [bill.seats['Ани']],
      },
    )
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()
  })

  it('goes away once the seat has nothing left to pay', async () => {
    const t = setupConvex()
    const { bill, ani } = await sentAndRejected(t)
    // The Host gives Ани's beer to Боби: her Share is now 0.
    await bill.host.mutation(api.assignments.leaveUnit, {
      itemId: bill.itemIds[0],
      unitIndex: 0,
      participantId: bill.seats['Ани'],
    })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()
  })

  it('stays gone when the seat owes again after it was settled', async () => {
    const t = setupConvex()
    const { bill, ani } = await sentAndRejected(t)
    const beer = {
      itemId: bill.itemIds[0],
      unitIndex: 0,
      participantId: bill.seats['Ани'],
    }
    await bill.host.mutation(api.assignments.leaveUnit, beer)
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()

    // The Host gives the beer back hours later: no old „Плати пак“.
    await bill.host.mutation(api.assignments.joinUnit, beer)
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()
  })

  it('stays gone when it was settled before the Host rejected it', async () => {
    const t = setupConvex()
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
    // Ани pays her 3,00 € in cash while the transfer waits; then the Host
    // rejects the transfer: nothing to tell her.
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
      amountCents: 300,
    })
    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId,
    })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()

    // A 0,60 € tip: Ани owes 0,20 € more, but no old „Плати пак“.
    await bill.host.mutation(api.bills.update, {
      billId: bill.billId,
      tipCents: 60,
    })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()
  })

  async function endSession(t: TestConvex, sessionToken: string) {
    // The phone sat in Revolut past its session.
    await t.run(async (ctx) => {
      const session = await ctx.db
        .query('guestSessions')
        .withIndex('by_sessionToken', (q) => q.eq('sessionToken', sessionToken))
        .unique()
      if (session) await ctx.db.delete(session._id)
    })
  }

  it('goes away once part of it is paid in cash after the rejection', async () => {
    const t = setupConvex()
    const { bill, ani } = await sentAndRejected(t)
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
      amountCents: 100,
    })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()
  })

  it('counts cash in the same millisecond as the rejection as after it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(5_000)
      const t = setupConvex()
      const { bill, ani } = await sentAndRejected(t)
      await bill.host.mutation(api.payments.add, {
        billId: bill.billId,
        participantId: bill.seats['Ани'],
        amountCents: 100,
      })
      expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows when the transfer only paid for someone else', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    // Ани paid her own beer in cash, then sends 3,00 € for Вики.
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
      amountCents: 300,
    })
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const forViki = {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Вики']],
    }
    await reserve(t, forViki)
    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      forViki,
    )
    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId,
    })

    expect(await rejectedFor(t, bill, ani.sessionToken)).toEqual({
      requestId,
      totalCents: 300,
    })
  })

  it('is not brought back after a resent transfer was confirmed', async () => {
    const t = setupConvex()
    const { bill, ani } = await sentAndRejected(t)
    // Resend without closing the notice; the Host confirms this one.
    const resent = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [],
    })
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId: resent.requestId,
    })
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()
  })

  it('is not hidden by a Reservation the phone dropped', async () => {
    const t = setupConvex()
    const { bill, ani, requestId } = await sentAndRejected(t)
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
  })

  it('never reaches another phone that takes the seat', async () => {
    const t = setupConvex()
    const { bill, ani } = await sentAndRejected(t)
    await endSession(t, ani.sessionToken)
    const otherPhone = await joinAsGuest(t, bill, bill.seats['Ани'])

    expect(await rejectedFor(t, bill, otherPhone.sessionToken)).toBeNull()
    expect(await rejectedFor(t, bill, ani.sessionToken)).toBeNull()
  })

  it('is still there when the same phone comes back with its token', async () => {
    const t = setupConvex()
    const { bill, ani, requestId } = await sentAndRejected(t)
    await endSession(t, ani.sessionToken)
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
  })
})

describe('requests a phone is done with', () => {
  async function rowsOf(t: TestConvex, billId: Id<'bills'>) {
    return await t.run((ctx) =>
      ctx.db
        .query('combinedPaymentRequests')
        .withIndex('by_billId_status', (q) => q.eq('billId', billId))
        .collect(),
    )
  }

  it('give way to the next one when the Guest changes their mind', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const { sessionToken } = await joinAsGuest(t, bill, bill.seats['Ани'])
    const phone = { billId: bill.billId, sessionToken }
    for (let round = 0; round < 4; round++) {
      await reserve(t, {
        ...phone,
        otherParticipantIds: [bill.seats['Боби']],
      })
      await t.mutation(api.combinedPayments.reserve, {
        ...phone,
        otherParticipantIds: [],
      })
      const { requestId } = await t.mutation(
        api.combinedPayments.recordTransfer,
        { ...phone, otherParticipantIds: [] },
      )
      await t.mutation(api.combinedPayments.cancel, { ...phone, requestId })
    }
    expect(await rowsOf(t, bill.billId)).toHaveLength(1)
  })

  it('a rejection the phone answered with a new transfer never comes back', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const { sessionToken } = await joinAsGuest(t, bill, bill.seats['Ани'])
    const phone = { billId: bill.billId, sessionToken }
    const first = await t.mutation(api.combinedPayments.recordTransfer, {
      ...phone,
      otherParticipantIds: [],
    })
    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId: first.requestId,
    })
    const second = await t.mutation(api.combinedPayments.recordTransfer, {
      ...phone,
      otherParticipantIds: [],
    })
    await t.mutation(api.combinedPayments.cancel, {
      ...phone,
      requestId: second.requestId,
    })
    await reserve(t, { ...phone, otherParticipantIds: [bill.seats['Боби']] })
    expect(
      await t.query(api.combinedPayments.getRejectedForGuest, phone),
    ).toBeNull()
  })
})

it('each screen gets only what it shows of a request', async () => {
  const t = setupConvex()
  const bill = await seedClaimedBill(t)
  const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
  const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
  const { requestId } = await t.mutation(api.combinedPayments.recordTransfer, {
    billId: bill.billId,
    sessionToken: ani.sessionToken,
    otherParticipantIds: [bill.seats['Боби']],
  })
  const onScreen = {
    _id: requestId,
    coveredParticipantIds: [bill.seats['Боби']],
    totalCents: 600,
    transferInitiatedAt: expect.any(Number),
  }
  const as = (sessionToken: string) => ({ billId: bill.billId, sessionToken })
  expect(
    await t.query(
      api.combinedPayments.getPendingForGuest,
      as(ani.sessionToken),
    ),
  ).toEqual(onScreen)
  expect(
    await bill.host.query(api.combinedPayments.listPendingForBill, {
      billId: bill.billId,
    }),
  ).toEqual([{ ...onScreen, payerParticipantId: bill.seats['Ани'] }])
  // The covered Guest hears who pays and their own part, not the whole sum.
  expect(
    await t.query(
      api.combinedPayments.getPendingCoverForGuest,
      as(bobi.sessionToken),
    ),
  ).toEqual({ payerName: 'Ани', coveredAmountCents: 300 })
})

describe('who may act on a pay request', () => {
  it('another phone cannot send or cancel someone else’s request', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    const { requestId } = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Вики']],
    })

    await expect(
      t.mutation(api.combinedPayments.cancel, {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        requestId,
      }),
    ).rejects.toThrow(COMBINED_PAYMENT_MESSAGES.requestNotFound)
    // Боби's phone can only ever send its own request.
    const own = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: bobi.sessionToken,
      otherParticipantIds: [],
    })
    expect(own.requestId).not.toBe(requestId)
    const anis = await t.run((ctx) => ctx.db.get(requestId))
    expect(anis?.status).toBe('pending')
    expect(anis?.transferInitiatedAt).toBeUndefined()
  })

  it('only the Host confirms or rejects', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    await seedBill(t, { hostIdentity: { subject: 'user_stranger' } })
    const stranger = t.withIdentity({ subject: 'user_stranger' })
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [],
      },
    )

    for (const action of [
      api.combinedPayments.confirm,
      api.combinedPayments.reject,
    ]) {
      await expect(
        stranger.mutation(action, { billId: bill.billId, requestId }),
      ).rejects.toThrow()
    }

    await bill.host.mutation(api.combinedPayments.reject, {
      billId: bill.billId,
      requestId,
    })
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
      status: 'rejected',
    })
    expect(await paymentsFor(t, bill.seats['Ани'])).toEqual([])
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

  it('splits the overpay by who sent it, newest first', async () => {
    const t = setupConvex()
    const { bill, ani } = await overpaidByTwo(t)

    // Ани's phone sees only the 2,00 € that goes back to Ани.
    expect(await vikiAs(t, bill, ani.sessionToken)).toMatchObject({
      viki: { overpaid: [{ toId: bill.seats['Ани'], cents: 200 }] },
      sentByMeCents: 500,
    })
    const viki = await joinAsGuest(t, bill, bill.seats['Вики'])
    expect((await vikiAs(t, bill, viki.sessionToken)).viki).toMatchObject({
      overpaid: [{ toId: bill.seats['Вики'], cents: 100 }],
      overpaidCents: 100,
    })
  })

  it("counts only this phone's money as sent, and hides others' payments", async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    // Вики pays 1,00 € in cash herself; Боби's phone covers her and sends
    // the rest with his own 3,00 €.
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Вики'],
      amountCents: 100,
    })
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
      amountCents: 300,
    })
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'], [
      bill.seats['Вики'],
    ])
    const { requestId, totalCents } = await t.mutation(
      api.combinedPayments.recordTransfer,
      {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        otherParticipantIds: [],
      },
    )
    expect(totalCents).toBe(500)
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })
    const view = await t.query(api.bills.getForGuest, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      sessionToken: bobi.sessionToken,
    })
    expect(view.sentByMeCents).toBe(500)
    const row = (name: string) =>
      view.participantBalances.find(
        (balance) => balance.participantId === bill.seats[name],
      )
    expect(row('Вики')).toMatchObject({ paidCents: 300 })
    expect(row('Ани')).not.toHaveProperty('paidCents')
  })

  it('records „Върнах ги“ as a refund the guest sees, once', async () => {
    const t = setupConvex()
    const { bill, ani } = await overpaidByTwo(t)

    const back = await bill.host.mutation(api.payments.refund, {
      billId: bill.billId,
      toParticipantId: bill.seats['Ани'],
      amountCents: 200,
    })
    expect(back.amountCents).toBe(200)
    expect((await vikiAs(t, bill, ani.sessionToken)).viki).toMatchObject({
      overpaid: [],
      returned: [{ toId: bill.seats['Ани'], cents: 200 }],
    })
    await expect(
      bill.host.mutation(api.payments.refund, {
        billId: bill.billId,
        toParticipantId: bill.seats['Ани'],
        amountCents: 200,
      }),
    ).rejects.toThrow(PAYMENT_MESSAGES.nothingToReturn)
  })

  it('„Върнах ги“ is refused when the amount moved since the Host looked', async () => {
    const t = setupConvex()
    const bill = await seedClaimedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const solo = {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [],
    }
    const { requestId } = await t.mutation(
      api.combinedPayments.recordTransfer,
      solo,
    )
    await bill.host.mutation(api.combinedPayments.confirm, {
      billId: bill.billId,
      requestId,
    })
    // Вики shares Ани's beer: the Host sees „Ани даде 1,50 € повече.“
    await bill.host.mutation(api.assignments.joinUnit, {
      itemId: bill.itemIds[0],
      unitIndex: 0,
      participantId: bill.seats['Вики'],
    })
    // Before the Host taps, Боби joins the beer too: 2,00 € now.
    await bill.host.mutation(api.assignments.joinUnit, {
      itemId: bill.itemIds[0],
      unitIndex: 0,
      participantId: bill.seats['Боби'],
    })
    const giveBack = (amountCents: number) =>
      bill.host.mutation(api.payments.refund, {
        billId: bill.billId,
        toParticipantId: bill.seats['Ани'],
        amountCents,
      })

    await expect(giveBack(150)).rejects.toThrow(
      PAYMENT_MESSAGES.refundAmountChanged,
    )
    expect(await paymentsFor(t, bill.seats['Ани'])).toHaveLength(1)
    expect((await giveBack(200)).amountCents).toBe(200)
  })

  it('closing does not wait for money to give back, and records nothing', async () => {
    const t = setupConvex()
    const { bill } = await overpaidByTwo(t)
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

  /** Вики shares Ани's beer: Ани is 1,50 € over on Вики and on her own seat. */
  async function aniOverOnTwoSeats(t: TestConvex) {
    const { bill, ani } = await overpaidByTwo(t)
    await bill.host.mutation(api.assignments.joinUnit, {
      itemId: bill.itemIds[0],
      unitIndex: 0,
      participantId: bill.seats['Вики'],
    })
    return { bill, ani }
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

  it('one „Върнах ги“ gives a person back their money on every seat', async () => {
    const t = setupConvex()
    const { bill, ani } = await aniOverOnTwoSeats(t)
    const toAni = bill.seats['Ани']

    await expect(
      bill.host.mutation(api.payments.refund, {
        billId: bill.billId,
        toParticipantId: toAni,
        amountCents: 200,
      }),
    ).rejects.toThrow(PAYMENT_MESSAGES.refundAmountChanged)
    const back = await bill.host.mutation(api.payments.refund, {
      billId: bill.billId,
      toParticipantId: toAni,
      amountCents: 300,
    })
    expect(back.amountCents).toBe(300)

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
  })

  it.each(['undoRefund', 'undoLast'] as const)(
    'one undo (%s) takes the whole „Върнах ги“ back',
    async (how) => {
      const t = setupConvex()
      const { bill, ani } = await aniOverOnTwoSeats(t)
      const toAni = bill.seats['Ани']
      await bill.host.mutation(api.payments.refund, {
        billId: bill.billId,
        toParticipantId: toAni,
        amountCents: 300,
      })

      if (how === 'undoRefund') {
        await bill.host.mutation(api.payments.undoRefund, {
          billId: bill.billId,
          toParticipantId: toAni,
        })
      } else {
        // The seat sheet's „Отмени последно плащане“ on Вики.
        await bill.host.mutation(api.payments.undoLast, {
          billId: bill.billId,
          participantId: bill.seats['Вики'],
        })
      }

      expect(await refundsTo(t, bill, toAni)).toEqual([])
      expect(await paymentsFor(t, bill.seats['Вики'])).toHaveLength(2)
      expect((await vikiAs(t, bill, ani.sessionToken)).viki).toMatchObject({
        overpaid: [{ toId: toAni, cents: 150 }],
        returned: [],
      })
      await expect(
        bill.host.mutation(api.payments.undoRefund, {
          billId: bill.billId,
          toParticipantId: toAni,
        }),
      ).rejects.toThrow()
    },
  )

  it('„Отмени връщането“ takes back only the newest refund', async () => {
    const t = setupConvex()
    const { bill } = await overpaidByTwo(t)
    const toAni = bill.seats['Ани']
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      // First 2,00 € back from Вики's seat.
      vi.setSystemTime(1_000)
      await bill.host.mutation(api.payments.refund, {
        billId: bill.billId,
        toParticipantId: toAni,
        amountCents: 200,
      })
      // Вики shares Ани's beer: Ани is now 1,50 € over on her own seat.
      await bill.host.mutation(api.assignments.joinUnit, {
        itemId: bill.itemIds[0],
        unitIndex: 0,
        participantId: bill.seats['Вики'],
      })
      vi.setSystemTime(2_000)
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
    } finally {
      vi.useRealTimers()
    }
    expect(await refundsTo(t, bill, toAni)).toEqual([
      expect.objectContaining({
        participantId: bill.seats['Вики'],
        amountCents: -200,
      }),
    ])
  })

  it('only the Host gives money back or undoes it', async () => {
    const t = setupConvex()
    const { bill } = await overpaidByTwo(t)
    const stranger = t.withIdentity({ subject: 'someone-else' })
    await expect(
      stranger.mutation(api.payments.refund, {
        billId: bill.billId,
        toParticipantId: bill.seats['Ани'],
        amountCents: 200,
      }),
    ).rejects.toThrow()
    await expect(
      stranger.mutation(api.payments.undoRefund, {
        billId: bill.billId,
        toParticipantId: bill.seats['Ани'],
      }),
    ).rejects.toThrow()
  })

  it.each([false, true])(
    'a seat with a Share of 0 holding overpay is in the split (refunded: %s)',
    async (refunded) => {
      const t = setupConvex()
      const { bill } = await overpaidByTwo(t)
      if (refunded) {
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
      }
      await bill.host.mutation(api.items.add, {
        billId: bill.billId,
        name: 'Хляб',
        unitPriceCents: 200,
      })
      // Ани paid her own Share; Вики's Share is 0, so the money on her seat
      // paid nothing toward it.
      await bill.host.mutation(api.assignments.assignAll, {
        billId: bill.billId,
        participantIds: [bill.hostSeat, bill.seats['Боби'], bill.seats['Вики']],
      })
    },
  )

  it('a few cents short after a refund and a removed line still closes', async () => {
    // Ани and Боби each had a 1,00 € soup, the Host a 2,00 € bread; tip
    // 0,03 €, so each Guest owes 1,01 €. Ани's transfer was 1,13 €.
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Боби'],
      items: [
        { name: 'Супа', unitPriceCents: 100, quantity: 2 },
        { name: 'Хляб', unitPriceCents: 200, quantity: 1 },
      ],
      tipCents: 3,
    })
    await hostTakesUnits(bill, bill.itemIds[0], [
      bill.seats['Ани'],
      bill.seats['Боби'],
    ])
    await hostTakesUnits(bill, bill.itemIds[1], [bill.hostSeat])
    await t.run((ctx) =>
      ctx.db.insert('payments', {
        billId: bill.billId,
        participantId: bill.seats['Ани'],
        amountCents: 113,
        paidAt: 1,
      }),
    )
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Боби'],
      amountCents: 101,
    })
    await bill.host.mutation(api.payments.refund, {
      billId: bill.billId,
      toParticipantId: bill.seats['Ани'],
      amountCents: 12,
    })
    // The bread goes: each Guest's tip becomes 0,02 €, a cent more than paid.
    await bill.host.mutation(api.items.remove, { itemId: bill.itemIds[1] })
    const { participants } = await bill.host.query(api.bills.get, {
      billId: bill.billId,
    })
    expect(participants).toHaveLength(3)

    await bill.host.mutation(api.bills.finalize, { billId: bill.billId })
    expect(await t.run((ctx) => ctx.db.get(bill.billId))).toMatchObject({
      status: 'final',
    })
  })

  it('„Върнах ги“ nets the sender’s shortfall on a seat they paid for', async () => {
    // Боби paid 5,00 € for himself and 5,00 € for Мария; his Share is now
    // 4,53 € (0,47 € over) and Мария's 5,09 € (0,09 € short).
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Боби', 'Мария'],
      items: [
        { name: 'Супа', unitPriceCents: 453, quantity: 1 },
        { name: 'Салата', unitPriceCents: 509, quantity: 1 },
      ],
    })
    await hostTakesUnits(bill, bill.itemIds[0], [bill.seats['Боби']])
    await hostTakesUnits(bill, bill.itemIds[1], [bill.seats['Мария']])
    await t.run(async (ctx) => {
      await ctx.db.insert('payments', {
        billId: bill.billId,
        participantId: bill.seats['Боби'],
        amountCents: 500,
        paidAt: 1,
      })
      await ctx.db.insert('payments', {
        billId: bill.billId,
        participantId: bill.seats['Мария'],
        amountCents: 500,
        paidAt: 1,
        paidByParticipantId: bill.seats['Боби'],
      })
    })
    const giveBack = (amountCents: number) =>
      bill.host.mutation(api.payments.refund, {
        billId: bill.billId,
        toParticipantId: bill.seats['Боби'],
        amountCents,
      })
    await expect(giveBack(47)).rejects.toThrow(
      PAYMENT_MESSAGES.refundAmountChanged,
    )
    expect((await giveBack(38)).amountCents).toBe(38)
    // Мария's 0,09 € came out of Боби's overpay: the bill closes.
    await bill.host.mutation(api.bills.finalize, { billId: bill.billId })
    expect(await t.run((ctx) => ctx.db.get(bill.billId))).toMatchObject({
      status: 'final',
    })
  })

  it('„Върнах ги“ gives back the whole overpay of a sender who still owes', async () => {
    // Боби sent 30 € for himself and Мария; then his Share fell to 14 € and
    // Мария's rose to 18 €. Боби gets 6 € back and Мария owes 8 €.
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Боби', 'Мария'],
      items: [
        { name: 'Пържола', unitPriceCents: 1400, quantity: 1 },
        { name: 'Десерт', unitPriceCents: 1800, quantity: 1 },
      ],
    })
    await hostTakesUnits(bill, bill.itemIds[0], [bill.seats['Боби']])
    await hostTakesUnits(bill, bill.itemIds[1], [bill.seats['Мария']])
    await t.run(async (ctx) => {
      await ctx.db.insert('payments', {
        billId: bill.billId,
        participantId: bill.seats['Боби'],
        amountCents: 2000,
        paidAt: 1,
      })
      await ctx.db.insert('payments', {
        billId: bill.billId,
        participantId: bill.seats['Мария'],
        amountCents: 1000,
        paidAt: 1,
        paidByParticipantId: bill.seats['Боби'],
      })
    })
    const giveBack = (amountCents: number) =>
      bill.host.mutation(api.payments.refund, {
        billId: bill.billId,
        toParticipantId: bill.seats['Боби'],
        amountCents,
      })
    const cash = (amountCents: number) =>
      bill.host.mutation(api.payments.add, {
        billId: bill.billId,
        participantId: bill.seats['Мария'],
        amountCents,
      })
    const close = () =>
      bill.host.mutation(api.bills.finalize, { billId: bill.billId })
    const giveBackUndo = () =>
      bill.host.mutation(api.payments.undoRefund, {
        billId: bill.billId,
        toParticipantId: bill.seats['Боби'],
      })
    // The bill's own summary (the home screen reads it) has Мария at 8 €.
    await bill.host.mutation(api.bills.update, {
      billId: bill.billId,
      restaurantName: 'Механа',
    })
    const summary = await t.run((ctx) => ctx.db.get(bill.billId))
    expect(
      summary?.listGuestBalances?.find(
        (row) => row.participantId === bill.seats['Мария'],
      )?.balanceCents,
    ).toBe(800)
    expect((await giveBack(600)).amountCents).toBe(600)
    await giveBackUndo()
    // 2 € in cash does not close the bill, and Боби's 6 € are still all his.
    await cash(200)
    await expect(close()).rejects.toThrow()
    await expect(giveBack(400)).rejects.toThrow(
      PAYMENT_MESSAGES.refundAmountChanged,
    )
    expect((await giveBack(600)).amountCents).toBe(600)
    await expect(close()).rejects.toThrow()
    await cash(600)
    await close()
  })

  it('a seat whose payment still counts cannot be removed', async () => {
    const t = setupConvex()
    const { bill } = await overpaidByTwo(t)
    await expect(
      bill.host.mutation(api.participants.remove, {
        participantId: bill.seats['Вики'],
      }),
    ).rejects.toThrow(PAYMENT_MESSAGES.seatHasPayments('Вики'))
    expect(await paymentsFor(t, bill.seats['Вики'])).toHaveLength(2)
  })

  it('„Премахни всички гости“ is refused while a guest payment counts', async () => {
    const t = setupConvex()
    const { bill } = await overpaidByTwo(t)
    await expect(
      bill.host.mutation(api.participants.removeAllGuests, {
        billId: bill.billId,
      }),
    ).rejects.toThrow(PAYMENT_MESSAGES.seatHasPayments('Ани'))
    expect(await paymentsFor(t, bill.seats['Вики'])).toHaveLength(2)
  })

  it('„Премахни всички гости“ checks every guest, not just the first, before removing any', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби'] })
    await hostTakesUnits(bill, bill.itemIds[0], [bill.seats['Ани']])
    // The money is on the second guest only.
    await t.run((ctx) =>
      ctx.db.insert('payments', {
        billId: bill.billId,
        participantId: bill.seats['Боби'],
        amountCents: 300,
        paidAt: Date.now(),
      }),
    )
    await expect(
      bill.host.mutation(api.participants.removeAllGuests, {
        billId: bill.billId,
      }),
    ).rejects.toThrow(PAYMENT_MESSAGES.seatHasPayments('Боби'))
    const left = await t.run(async (ctx) => ({
      ani: await ctx.db.get(bill.seats['Ани']),
      bobi: await ctx.db.get(bill.seats['Боби']),
      aniUnits: await ctx.db
        .query('itemAssignments')
        .withIndex('by_participantId', (q) =>
          q.eq('participantId', bill.seats['Ани']),
        )
        .collect(),
    }))
    expect(left.ani).not.toBeNull()
    expect(left.bobi).not.toBeNull()
    expect(left.aniUnits).toHaveLength(1)
    expect(await paymentsFor(t, bill.seats['Боби'])).toHaveLength(1)
  })

  it('a seat whose money paid for someone else cannot be removed', async () => {
    const t = setupConvex()
    const { bill } = await overpaidByTwo(t)
    // Ани's own 3,00 € is undone; her 2,00 € for Вики still counts.
    await bill.host.mutation(api.payments.undoLast, {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
    })
    await expect(
      bill.host.mutation(api.participants.remove, {
        participantId: bill.seats['Ани'],
      }),
    ).rejects.toThrow(PAYMENT_MESSAGES.seatPaidForOthers('Ани'))
    expect(await paymentsFor(t, bill.seats['Вики'])).toHaveLength(2)
  })

  it('once the money went back the seat can go, and others keep theirs', async () => {
    const t = setupConvex()
    const { bill } = await overpaidByTwo(t)
    await bill.host.mutation(api.payments.undoLast, {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
    })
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
  })
})
