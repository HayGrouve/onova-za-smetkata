// @vitest-environment edge-runtime
import { describe, expect, it } from 'vitest'
import { api } from './_generated/api'
import {
  hostTakesUnits,
  joinAsGuest,
  seedBill,
  setBillStatus,
  setupConvex,
} from './test.setup'

const REVOLUT = 'testhost'
const IBAN = 'BG80BNBG96611020345678'
const RECIPIENT = 'Цветелина Петрова'

async function billWithPaymentDetails() {
  const t = setupConvex()
  const bill = await seedBill(t, { guests: ['Ани'] })
  await bill.host.mutation(api.paymentSettings.save, {
    revolutUsername: REVOLUT,
    iban: IBAN,
    recipientName: RECIPIENT,
  })
  await hostTakesUnits(bill, bill.itemIds[0], [
    bill.hostSeat,
    bill.seats['Ани'],
  ])
  const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
  const link = { billId: bill.billId, shareToken: bill.shareToken }
  const phone = { billId: bill.billId, sessionToken: ani.sessionToken }

  /** Everything a phone with the link can read, as one text. */
  const allAPhoneReads = async () =>
    JSON.stringify([
      await t.query(api.paymentSettings.getForGuest, link),
      await t.query(api.bills.getForGuest, { ...link, ...phone }),
      await t.query(api.guestSessions.listActiveForBill, link),
      await t.query(api.combinedPayments.getPendingForGuest, phone),
      await t.query(api.combinedPayments.getRejectedForGuest, phone),
      await t.query(api.combinedPayments.getPendingCoverForGuest, phone),
    ])

  return { t, bill, link, allAPhoneReads }
}

describe("the Host's payment details on the Pay step", () => {
  it('are there while the bill is open', async () => {
    const { t, link } = await billWithPaymentDetails()

    expect(await t.query(api.paymentSettings.getForGuest, link)).toEqual({
      revolutUsername: REVOLUT,
      iban: IBAN,
      recipientName: RECIPIENT,
    })
  })

  it('name the recipient only next to an IBAN', async () => {
    const { t, bill, link } = await billWithPaymentDetails()
    await bill.host.mutation(api.paymentSettings.save, {
      revolutUsername: REVOLUT,
    })
    const settings = await t.query(api.paymentSettings.getForGuest, link)
    expect(settings.revolutUsername).toBe(REVOLUT)
    expect(settings.recipientName).toBeUndefined()
    // Saved for when an IBAN comes back.
    expect(
      (await bill.host.query(api.paymentSettings.get, {})).recipientName,
    ).toBe(RECIPIENT)
  })

  it('are gone from everything a phone reads once the Host closes the bill', async () => {
    const { t, bill, link, allAPhoneReads } = await billWithPaymentDetails()
    expect(await allAPhoneReads()).toContain(IBAN)

    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
      amountCents: 300,
    })
    await bill.host.mutation(api.bills.finalize, { billId: bill.billId })

    // Empty, not an error: a tab that was already open must go on working.
    const settings = await t.query(api.paymentSettings.getForGuest, link)
    expect(settings.revolutUsername).toBeUndefined()
    expect(settings.iban).toBeUndefined()
    expect(settings.recipientName).toBeUndefined()
    const read = await allAPhoneReads()
    expect(read).not.toContain(REVOLUT)
    expect(read).not.toContain(IBAN)
    expect(read).not.toContain(RECIPIENT)
  })

  it('stay away from an old closed bill whose Guest still owes', async () => {
    const { t, bill, link } = await billWithPaymentDetails()
    await setBillStatus(t, bill.billId, 'final')

    const settings = await t.query(api.paymentSettings.getForGuest, link)
    expect(settings.revolutUsername).toBeUndefined()
    expect(settings.iban).toBeUndefined()
    expect(settings.recipientName).toBeUndefined()
  })

  it('stay visible to the Host after the bill is closed', async () => {
    const { t, bill } = await billWithPaymentDetails()
    await setBillStatus(t, bill.billId, 'final')

    expect(await bill.host.query(api.paymentSettings.get, {})).toEqual({
      revolutUsername: REVOLUT,
      iban: IBAN,
      recipientName: RECIPIENT,
    })
  })
})

describe('saving payment details', () => {
  it('an older page that does not know „Получател“ keeps it; empty clears it', async () => {
    const { bill } = await billWithPaymentDetails()
    const saved = () => bill.host.query(api.paymentSettings.get, {})

    await bill.host.mutation(api.paymentSettings.save, { iban: IBAN })
    expect((await saved()).recipientName).toBe(RECIPIENT)

    await bill.host.mutation(api.paymentSettings.save, {
      iban: IBAN,
      recipientName: '',
    })
    expect((await saved()).recipientName).toBeUndefined()
  })
})

describe('closing a bill', () => {
  it('is refused while a Guest still owes, so nobody is left without a way to pay', async () => {
    const { t, bill, link } = await billWithPaymentDetails()

    await expect(
      bill.host.mutation(api.bills.finalize, { billId: bill.billId }),
    ).rejects.toThrow('Маркирай всички участници като платили')
    const settings = await t.query(api.paymentSettings.getForGuest, link)
    expect(settings.iban).toBe(IBAN)
  })
})
