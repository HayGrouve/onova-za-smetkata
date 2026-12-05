import { COMBINED_PAYMENT_MESSAGES } from '../shared/combined-payment-messages'
import {
  addBillItem,
  addBillParticipants,
  getJoinUrl,
} from './helpers/bill-editor'
import { goToPayStep, joinAsGuest, takeUnit } from './helpers/guest'
import { expect, openHostContext, test } from './helpers/host-auth'
import { configureRevolut } from './helpers/payment-settings'

test('a pay-for-others pick is freed when that phone leaves', async ({
  browser,
}) => {
  const stamp = Date.now()
  const ani = `Ани ${stamp}`
  const bobi = `Боби ${stamp}`
  const coveredHint = COMBINED_PAYMENT_MESSAGES.coveredGuestHint

  const { context: hostContext, page: hostPage } =
    await openHostContext(browser)
  await configureRevolut(hostPage)
  await hostPage.getByRole('button', { name: 'Нова сметка' }).click()
  await addBillParticipants(hostPage, [ani, bobi])
  await addBillItem(hostPage, { name: 'Бира', price: '4.00', quantity: 2 })
  const joinUrl = await getJoinUrl(hostPage)

  const guestB = await joinAsGuest(browser, joinUrl, bobi)
  await takeUnit(guestB.page, 'Бира')

  // Ани picks Боби on the Pay step (a reservation — no transfer yet).
  const guestA = await joinAsGuest(browser, joinUrl, ani)
  await takeUnit(guestA.page, 'Бира')
  await goToPayStep(guestA.page)
  await guestA.page.getByRole('button', { name: new RegExp(bobi) }).click()

  await goToPayStep(guestB.page)
  await expect(guestB.page.getByText(coveredHint)).toBeVisible()

  // Ани closes the bill on her phone without paying.
  await guestA.page.goBack()
  // A long name: the header says „Това не съм аз“ rather than wrap.
  await guestA.page
    .getByRole('button', {
      name: new RegExp(`^(Не съм ${ani}|Това не съм аз)$`),
    })
    .click()

  // Боби can pay for himself again.
  await expect(guestB.page.getByText(coveredHint)).toBeHidden({
    timeout: 15_000,
  })
  await expect(
    guestB.page.getByRole('button', { name: 'Плати с Revolut' }),
  ).toBeEnabled()

  await guestA.context.close()
  await guestB.context.close()
  await hostContext.close()
})
