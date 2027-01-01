import {
  addBillItem,
  addBillParticipants,
  getJoinUrl,
  goToBillStep,
  startEmptyBill,
} from './helpers/bill-editor'
import {
  initiateRevolutPayment,
  goToPayStep,
  joinAsGuest,
  takeUnit,
} from './helpers/guest'
import { expect, openHostContext, test } from './helpers/host-auth'
import { cutName } from '../src/lib/table-dock-copy'
import { configureRevolut } from './helpers/payment-settings'

test('after everybody paid the Host takes the leftovers and closes without leaving „Маса“', async ({
  browser,
}) => {
  const stamp = Date.now()
  const ani = `Ани ${stamp}`
  const { context: hostContext, page: host } = await openHostContext(browser)
  await configureRevolut(host)
  await startEmptyBill(host)
  await addBillParticipants(host, [ani])
  await addBillItem(host, { name: 'Бира', price: '4.00', quantity: 3 })
  const joinUrl = await getJoinUrl(host)

  const guest = await joinAsGuest(browser, joinUrl, ani)
  await takeUnit(guest.page, 'Бира')
  await goToPayStep(guest.page)
  await initiateRevolutPayment(guest.page)

  // Ани's money is on its way: a tip now would be a debt she does not expect.
  await goToBillStep(host, 1)
  await expect(
    host.getByText(new RegExp(`${ani} отбеляза превод 4,00`)),
  ).toBeVisible({ timeout: 15_000 })
  await host.getByRole('button', { name: 'Друг', exact: true }).click()
  // „5“, a pause, „5a“, out of the field: 5,00 € is not meant any more.
  await host.locator('#tip').fill('5')
  await host.waitForTimeout(800)
  await host.locator('#tip').fill('5a')
  await host.locator('#tip').blur()
  await expect(host.locator('#tip-error')).toBeVisible()
  await host.waitForTimeout(1000)
  await expect(host.getByRole('alertdialog')).toBeHidden()
  await host.locator('#tip').fill('3,00')
  // Still in the field: asked after some quiet seconds, so it is never lost.
  const question = host.getByRole('alertdialog')
  await expect(question).toContainText(
    new RegExp(`${ani} вече отбеляза плащане. Ще дължи още 1,00`),
  )
  await question.getByRole('button', { name: 'Назад' }).click()
  await expect(host.getByRole('button', { name: /^0%/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  await goToBillStep(host, 3)
  await host.getByRole('button', { name: 'Потвърди' }).click()
  const dock = host.getByTestId('dock-text')
  await expect(dock).toHaveText(
    new RegExp(`^${cutName(ani)} плати. Остават 2 бройки за 8,00.+2 × Бира`),
    { timeout: 15_000 },
  )
  await host.getByRole('button', { name: 'Те са мои' }).click()
  const close = host.getByRole('button', { name: 'Приключи', exact: true })
  await expect(close).toBeVisible()

  // „Отмени“ gives back exactly those two.
  await host.getByRole('button', { name: /^Отмени: 2 бройки/ }).click()
  await expect(dock).toContainText('Остават 2 бройки')
  await host.getByRole('button', { name: 'Те са мои' }).click()

  await close.click()
  await expect(question).toContainText(/платени 4,00/)
  await expect(question).toContainText(/Ти.*8,00/)
  await question.getByRole('button', { name: 'Приключи' }).click()
  await host.waitForURL(/summary/, { timeout: 20_000 })

  await guest.context.close()
  await hostContext.close()
})
