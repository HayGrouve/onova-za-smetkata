import { addBillItem, addBillParticipants } from './helpers/bill-editor'
import {
  expectOnClaimPage,
  goToPayStep,
  initiateRevolutPayment,
  openJoinPage,
  takeUnit,
  typeOwnName,
} from './helpers/guest'
import { expect, openHostContext, test } from './helpers/host-auth'
import { configureRevolut } from './helpers/payment-settings'
import type { Page } from '@playwright/test'

/** A new bill with a restaurant and lines; no names typed. */
async function newBillWithLines(hostPage: Page, stamp: number) {
  await hostPage.getByRole('button', { name: 'Нова сметка' }).click()
  await hostPage.waitForURL(/\/bills\//)
  const restaurant = hostPage.locator('#restaurantName')
  await restaurant.fill(`Механа ${stamp}`)
  await restaurant.blur()
  await addBillItem(hostPage, { name: 'Бира', price: '4.00', quantity: 2 })
  await addBillItem(hostPage, { name: 'Салата', price: '6.00' })
}

/** Сглобяване's button takes the bill to the table with nobody named. */
async function shareFromTable(hostPage: Page) {
  await hostPage
    .getByRole('button', { name: 'Сложи я на масата' })
    .first()
    .click()
  const joinUrl = await hostPage.getByTestId('join-url').textContent()
  expect(joinUrl).toBeTruthy()
  return joinUrl!
}

/** The Host's seats rail (the brush picker on На масата). */
function hostSeat(hostPage: Page, name: string) {
  return hostPage
    .getByRole('group', { name: 'Избери човек' })
    .first()
    .getByRole('button', { name: new RegExp(`Избери ${name}`) })
}

test('guests add themselves to a bill with no names, claim and pay; the Host sees them', async ({
  browser,
}) => {
  const stamp = Date.now()
  const iva = `Ива ${stamp}`
  const pepi = `Пепи ${stamp}`

  const { context: hostContext, page: hostPage } =
    await openHostContext(browser)
  await configureRevolut(hostPage)
  await newBillWithLines(hostPage, stamp)
  const joinUrl = await shareFromTable(hostPage)

  // Nobody is named yet: the join page asks for the name straight away.
  const first = await openJoinPage(browser, joinUrl)
  await expect(
    first.page.getByRole('heading', { name: 'Как се казваш?' }),
  ).toBeVisible()
  await typeOwnName(first.page, iva)
  await expectOnClaimPage(first.page)
  await takeUnit(first.page, 'Бира')

  // The second phone sees Ива taken and adds itself through „Няма ме“.
  const second = await openJoinPage(browser, joinUrl)
  await expect(
    second.page.getByRole('heading', { name: 'Кой си ти?' }),
  ).toBeVisible()
  await expect(
    second.page.getByRole('button', { name: new RegExp(`^${iva},`) }),
  ).toBeDisabled()
  await typeOwnName(second.page, pepi)
  await expectOnClaimPage(second.page)
  await takeUnit(second.page, 'Салата')

  await goToPayStep(first.page)
  await expect(first.page.getByTestId('pay-total')).toHaveText(/4,00/)
  await initiateRevolutPayment(first.page)

  // Both seats show up live on the Host's table, marked as self-added.
  await expect(hostSeat(hostPage, iva).first()).toBeVisible({
    timeout: 15_000,
  })
  await expect(hostSeat(hostPage, pepi).first()).toBeVisible()
  await expect(
    hostSeat(hostPage, iva).first().getByTestId('self-added-mark'),
  ).toBeVisible()
  await expect(
    hostPage.getByText(new RegExp(`${iva} плати 4,00`)).first(),
  ).toBeVisible({ timeout: 15_000 })

  await first.context.close()
  await second.context.close()
  await hostContext.close()
})

test('a name already at the table: „Ти ли си…?“ for a free seat, a letter for a taken one; mixed with a pre-made name', async ({
  browser,
}) => {
  const stamp = Date.now()
  const mimi = `Мими ${stamp}`

  const { context: hostContext, page: hostPage } =
    await openHostContext(browser)
  await newBillWithLines(hostPage, stamp)
  await addBillParticipants(hostPage, [mimi])
  const joinUrl = await shareFromTable(hostPage)

  // Мими types her own name instead of tapping it: offer her seat.
  const mimiPhone = await openJoinPage(browser, joinUrl)
  await typeOwnName(mimiPhone.page, mimi.toLowerCase())
  await expect(mimiPhone.page.getByText(`Ти ли си ${mimi}?`)).toBeVisible()
  await mimiPhone.page.getByRole('button', { name: 'Да, аз съм' }).click()
  await expectOnClaimPage(mimiPhone.page)
  await expect(mimiPhone.page.getByText(`Ти си ${mimi}.`)).toBeVisible()

  // Another Мими: the seat is taken, so she adds a letter.
  const other = await openJoinPage(browser, joinUrl)
  await typeOwnName(other.page, mimi)
  await expect(other.page.getByRole('alert')).toContainText('Добави буква')
  await other.page
    .getByRole('textbox', { name: 'Твоето име' })
    .fill(`${mimi} К.`)
  await other.page.getByRole('button', { name: 'Влез' }).click()
  await expectOnClaimPage(other.page)

  // The pre-made and the self-added seat sit side by side on the Host's table.
  await expect(hostSeat(hostPage, `${mimi} К.`).first()).toBeVisible({
    timeout: 15_000,
  })
  await expect(
    hostSeat(hostPage, `${mimi} К.`).first().getByTestId('self-added-mark'),
  ).toBeVisible()
  await expect(
    hostPage
      .getByRole('group', { name: 'Избери човек' })
      .first()
      .getByRole('button', { name: new RegExp(`^Избери ${mimi}\\. `) })
      .getByTestId('self-added-mark'),
  ).toHaveCount(0)

  await mimiPhone.context.close()
  await other.context.close()
  await hostContext.close()
})
