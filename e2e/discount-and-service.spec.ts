import {
  addBillItem,
  addBillParticipants,
  getJoinUrl,
  goToBillStep,
  startEmptyBill,
} from './helpers/bill-editor'
import { goToPayStep, joinAsGuest, takeUnit } from './helpers/guest'
import { expect, openHostContext, test } from './helpers/host-auth'
import { EXTRA_LABELS } from '../shared/bill-extras'

test('a discount in percent and a service charge reach the receipt, the slip and the pay step', async ({
  browser,
}) => {
  const stamp = Date.now()
  const ani = `Ани ${stamp}`

  const { context: hostContext, page: hostPage } =
    await openHostContext(browser)
  await startEmptyBill(hostPage)
  await addBillParticipants(hostPage, [ani])
  await addBillItem(hostPage, { name: 'Стек', price: '30.00' })
  await addBillItem(hostPage, { name: 'Салата', price: '10.00' })

  // 10% off the lines, then 1,80 € service: 40,00 - 4,00 + 1,80 = 37,80.
  await hostPage.getByRole('button', { name: 'Отстъпка или такса' }).click()
  await hostPage
    .getByRole('button', { name: EXTRA_LABELS.discount, exact: true })
    .click()
  await hostPage
    .getByRole('group', { name: new RegExp(EXTRA_LABELS.discount) })
    .getByRole('button', { name: 'В проценти' })
    .click()
  await hostPage
    .getByRole('textbox', { name: EXTRA_LABELS.discount, exact: true })
    .fill('10')
  await hostPage
    .getByRole('button', { name: EXTRA_LABELS.service, exact: true })
    .click()
  await hostPage
    .getByRole('textbox', { name: EXTRA_LABELS.service, exact: true })
    .fill('1,80')
  await expect(hostPage.getByText('37,80').first()).toBeVisible({
    timeout: 15_000,
  })
  const joinUrl = await getJoinUrl(hostPage)

  // Three quarters of the food: 30,00 - 3,00 + 1,35.
  const guest = await joinAsGuest(browser, joinUrl, ani)
  await takeUnit(guest.page, 'Стек')
  await expect(guest.page.getByTestId('claim-pay-bar-amount')).toHaveText(
    /28,35/,
  )
  await goToPayStep(guest.page)
  await expect(guest.page.getByTestId('pay-total')).toHaveText(/28,35/)

  // Taken off again, everything goes back to the lines.
  await goToBillStep(hostPage, 1)
  for (const label of [EXTRA_LABELS.discount, EXTRA_LABELS.service]) {
    await hostPage.getByRole('button', { name: `Махни: ${label}` }).click()
  }
  await expect(guest.page.getByTestId('pay-total')).toHaveText(/30,00/, {
    timeout: 15_000,
  })

  await guest.context.close()
  await hostContext.close()
})
