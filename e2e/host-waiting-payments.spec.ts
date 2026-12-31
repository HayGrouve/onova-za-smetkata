import type { Page } from '@playwright/test'
import {
  addBillItem,
  addBillParticipants,
  billIdFromUrl,
  getJoinUrl,
  goToBillStep,
} from './helpers/bill-editor'
import { goToPayStep, joinAsGuest, takeUnit } from './helpers/guest'
import { expect, openHostContext, test } from './helpers/host-auth'
import { COMBINED_PAYMENT_MESSAGES } from '../shared/combined-payment-messages'
import { PAY_COPY } from '../src/lib/pay-copy'

/** What a phone that folded the dock in an older version still remembers. */
const rememberFoldedDock = (page: Page) =>
  page.evaluate(() => localStorage.setItem('onova-dock-collapsed', '1'))

async function promiseCash(page: Page) {
  await goToPayStep(page)
  await page.getByRole('button', { name: PAY_COPY.cash }).click()
  await expect(page.getByText(PAY_COPY.cashLabel)).toBeVisible()
}

test('a payment that lands while the Host is elsewhere is seen at once and answered in one tap', async ({
  browser,
}) => {
  const stamp = Date.now()
  const ani = `Ани ${stamp}`
  const bobi = `Боби ${stamp}`
  const bistro = `Бистро ${stamp}`

  const { context: hostContext, page: hostPage } =
    await openHostContext(browser)
  await rememberFoldedDock(hostPage)

  // Another bill of the Host's, to be on when a payment lands.
  await hostPage.getByRole('button', { name: 'Нова сметка' }).click()
  await hostPage.waitForURL(/\/bills\//)
  const restaurant = hostPage.locator('#restaurantName')
  await restaurant.fill(`Друга ${stamp}`)
  await restaurant.blur()
  await addBillItem(hostPage, { name: 'Кафе', price: '2.00' })
  const otherBill = billIdFromUrl(hostPage.url())!

  await hostPage.goto('/')
  await hostPage.getByRole('button', { name: 'Нова сметка' }).click()
  await hostPage.waitForURL((url) => {
    const id = billIdFromUrl(url.href)
    return id !== undefined && id !== otherBill
  })
  await restaurant.fill(bistro)
  await restaurant.blur()
  await addBillParticipants(hostPage, [ani, bobi])
  await addBillItem(hostPage, { name: 'Супа', price: '3.00', quantity: 2 })
  const joinUrl = await getJoinUrl(hostPage)

  const phones = [
    await joinAsGuest(browser, joinUrl, ani),
    await joinAsGuest(browser, joinUrl, bobi),
  ]
  const pay = phones[0].page.getByRole('button', { name: 'Откъсни и плати' })
  for (const { page } of phones) await takeUnit(page, 'Супа')
  await rememberFoldedDock(phones[0].page)
  await phones[0].page.reload()
  await expect(phones[0].page.getByTestId('claim-pay-bar-amount')).toBeVisible({
    timeout: 30_000,
  })
  await expect(pay).toBeInViewport({ ratio: 1 })

  const confirm = hostPage.getByRole('button', {
    name: COMBINED_PAYMENT_MESSAGES.confirm,
  })
  const promised = (name: string) =>
    hostPage.getByText(new RegExp(`${name} ще даде 3,00.*в брой`))
  const notice = hostPage.getByRole('link', {
    name: new RegExp(`чака.*${bistro}`),
  })

  // Back in Сглобяване: the payment comes to the dock there too.
  await goToBillStep(hostPage, 1)
  await promiseCash(phones[0].page)
  await expect(promised(ani)).toBeInViewport({ timeout: 15_000 })
  await expect(confirm).toHaveCount(1)
  await expect(notice).toHaveCount(0)
  await confirm.click()
  await expect(promised(ani)).toBeHidden({ timeout: 15_000 })

  // On Home: the notice comes without a reload, one tap from „Потвърди“.
  await hostPage.goto('/')
  await expect(
    hostPage.getByRole('button', { name: 'Нова сметка' }),
  ).toBeVisible({ timeout: 30_000 })
  await expect(notice).toHaveCount(0)
  await promiseCash(phones[1].page)
  await expect(notice).toBeInViewport({ ratio: 1, timeout: 15_000 })
  // It takes no tap meant for the page below it.
  const strip = (await notice.boundingBox())!
  const page = (await hostPage.getByRole('main').boundingBox())!
  expect(strip.y + strip.height).toBeLessThanOrEqual(page.y)

  // On another bill as well.
  await hostPage.goto(`/bills/${otherBill}?step=3`)
  await expect(notice).toBeInViewport({ ratio: 1, timeout: 30_000 })
  await notice.click()
  await expect(promised(bobi)).toBeInViewport({ timeout: 15_000 })
  await expect(confirm).toHaveCount(1)
  await expect(notice).toHaveCount(0)

  // Rejected from the same place; the Guest is told.
  await hostPage.getByRole('button', { name: 'Парите не са при мен' }).click()
  await hostPage
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Отхвърли плащането' })
    .click()
  await expect(promised(bobi)).toBeHidden({ timeout: 15_000 })

  for (const { context } of phones) await context.close()
  await hostContext.close()
})
