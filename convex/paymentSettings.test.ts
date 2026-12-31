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

describe('Host payment settings and Guest visibility', () => {
  it('shows details while the bill is open, exposing recipientName to Guests only alongside an IBAN', async () => {
    const { t, bill, link } = await billWithPaymentDetails()

    expect(await t.query(api.paymentSettings.getForGuest, link)).toEqual({
      revolutUsername: REVOLUT,
      iban: IBAN,
      recipientName: RECIPIENT,
    })

    // Removing IBAN hides recipientName from Guests while keeping it stored for the Host.
    await bill.host.mutation(api.paymentSettings.save, {
      revolutUsername: REVOLUT,
    })
    const settings = await t.query(api.paymentSettings.getForGuest, link)
    expect(settings.revolutUsername).toBe(REVOLUT)
    expect(settings.recipientName).toBeUndefined()
    expect(
      (await bill.host.query(api.paymentSettings.get, {})).recipientName,
    ).toBe(RECIPIENT)
  })

  it('preserves recipientName when omitted by an older client and clears it on empty string', async () => {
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

  it('refuses closing while unpaid, and hides payment details from all Guest endpoints once closed while Host keeps them', async () => {
    const { t, bill, link, allAPhoneReads } = await billWithPaymentDetails()
    expect(await allAPhoneReads()).toContain(IBAN)

    // Unpaid Guest blocks finalize so details stay available.
    await expect(
      bill.host.mutation(api.bills.finalize, { billId: bill.billId }),
    ).rejects.toThrow('Маркирай всички участници като платили')
    expect((await t.query(api.paymentSettings.getForGuest, link)).iban).toBe(
      IBAN,
    )

    // Once paid and finalized, no Guest query returns Revolut, IBAN, or recipientName.
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
      amountCents: 300,
    })
    await bill.host.mutation(api.bills.finalize, { billId: bill.billId })

    const settings = await t.query(api.paymentSettings.getForGuest, link)
    expect(settings.revolutUsername).toBeUndefined()
    expect(settings.iban).toBeUndefined()
    expect(settings.recipientName).toBeUndefined()
    const read = await allAPhoneReads()
    expect(read).not.toContain(REVOLUT)
    expect(read).not.toContain(IBAN)
    expect(read).not.toContain(RECIPIENT)

    // Host still reads their own payment settings after closing.
    expect(await bill.host.query(api.paymentSettings.get, {})).toEqual({
      revolutUsername: REVOLUT,
      iban: IBAN,
      recipientName: RECIPIENT,
    })

    // A legacy closed bill whose Guest still owes also withholds payment details from Guests.
    const legacy = await billWithPaymentDetails()
    await setBillStatus(legacy.t, legacy.bill.billId, 'final')
    const legacySettings = await legacy.t.query(
      api.paymentSettings.getForGuest,
      legacy.link,
    )
    expect(legacySettings.revolutUsername).toBeUndefined()
    expect(legacySettings.iban).toBeUndefined()
    expect(legacySettings.recipientName).toBeUndefined()
  })
})
