import {
  addBillItem,
  addBillParticipants,
  getJoinUrl,
} from './helpers/bill-editor'
import { goToPayStep, joinAsGuest, takeUnit } from './helpers/guest'
import { expect, openHostContext, test } from './helpers/host-auth'
import { COMBINED_PAYMENT_MESSAGES } from '../shared/combined-payment-messages'
import { DEBTORS_COPY } from '../src/components/home/debtors-list'
import { PAY_COPY } from '../src/lib/pay-copy'

test('a Guest says they will pay in cash, takes it back, says it again; Home sends the Host to confirm, not to nag', async ({
  browser,
}) => {
  const stamp = Date.now()
  const ani = `Ани ${stamp}`

  const { context: hostContext, page: hostPage } =
    await openHostContext(browser)
  await hostPage.getByRole('button', { name: 'Нова сметка' }).click()
  await hostPage.waitForURL(/\/bills\//)
  const restaurant = hostPage.locator('#restaurantName')
  await restaurant.fill(`Бистро ${stamp}`)
  await restaurant.blur()
  await addBillParticipants(hostPage, [ani])
  await addBillItem(hostPage, { name: 'Супа', price: '3.00' })
  const joinUrl = await getJoinUrl(hostPage)

  const guest = await joinAsGuest(browser, joinUrl, ani)
  await takeUnit(guest.page, 'Супа')

  // Nothing promised yet: Home offers a reminder.
  const reminder = hostPage.getByRole('button', {
    name: DEBTORS_COPY.remindAria(ani),
  })
  const waiting = hostPage.getByRole('link', {
    name: DEBTORS_COPY.waitsAria(ani),
  })
  await hostPage.goto('/')
  await expect(reminder).toBeVisible({ timeout: 30_000 })

  await goToPayStep(guest.page)
  const promise = guest.page.getByRole('button', { name: PAY_COPY.cash })
  const takeBack = guest.page.getByRole('button', { name: PAY_COPY.cancelCash })
  // The slip slides in tilted. It must not widen the page: a phone then moves
  // the page back under the first tap, and the tap misses its button.
  await expect(promise).toBeVisible()
  expect(await guest.page.evaluate(() => window.innerWidth)).toBe(
    guest.page.viewportSize()?.width,
  )
  await promise.click()
  await expect(guest.page.getByText(PAY_COPY.cashLabel)).toBeVisible()
  await expect(waiting).toBeVisible({ timeout: 15_000 })
  await expect(reminder).toHaveCount(0)

  await takeBack.click()
  await expect(promise).toBeVisible({ timeout: 15_000 })
  await expect(reminder).toBeVisible({ timeout: 15_000 })

  await promise.click()
  await expect(waiting).toBeVisible({ timeout: 15_000 })
  await waiting.click()
  const banner = hostPage.getByText(new RegExp(`${ani} ще даде 3,00.*в брой`))
  await expect(banner).toBeVisible({ timeout: 15_000 })
  await hostPage
    .getByRole('button', { name: COMBINED_PAYMENT_MESSAGES.confirm })
    .first()
    .click()
  await expect(banner).toBeHidden({ timeout: 15_000 })
  await expect(guest.page.getByText('Платено').first()).toBeVisible({
    timeout: 15_000,
  })

  await guest.context.close()
  await hostContext.close()
})
