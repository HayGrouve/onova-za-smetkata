import {
  addBillItem,
  billIdFromUrl,
  startEmptyBill,
} from './helpers/bill-editor'
import { expect, openHostContext, test } from './helpers/host-auth'

test('„Без линк“: the draft goes on as a Бърза сметка on the phone, and is gone', async ({
  browser,
}) => {
  const name = `Тераса ${Date.now()}`
  const { context, page } = await openHostContext(browser)
  await startEmptyBill(page)
  await page.locator('#restaurantName').fill(name)
  await addBillItem(page, { name: 'Бира', price: '4.00', quantity: 5 })
  await page.getByRole('button', { name: /^10%/ }).click()
  await expect(page.getByTestId('bill-total')).toHaveText(/22,00/)
  const billId = billIdFromUrl(page.url())

  const noLink = page.getByRole('button', {
    name: 'Без линк, подаваме си телефона',
  })
  await noLink.click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('Няма линк и QR код')
  await confirm.getByRole('button', { name: 'Отказ' }).click()
  await expect(page).toHaveURL(/\/bills\//)

  await noLink.click()
  await confirm.getByRole('button', { name: 'Продължи без линк' }).click()
  await expect(page).toHaveURL(/\/quick-bill/)
  await expect(page.getByText('Бира').first()).toBeVisible()

  // Home: one tap back into it, and no bill left behind.
  await page.goto('/')
  const resume = page.getByRole('link', { name: /Бърза сметка/ })
  await expect(resume).toContainText(name)
  await expect(resume).toContainText('22,00')
  await expect(
    page.locator(`a[href*="/bills/${billId}"]`),
    'the draft is deleted',
  ).toHaveCount(0)

  await context.close()
})

test('a closed camera leaves no bill, and one tap asks for the camera', async ({
  browser,
}) => {
  const { context, page } = await openHostContext(browser)
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Снимай бележката' }).click(),
  ])
  expect(chooser.isMultiple()).toBe(false)
  await expect(page.getByTestId('photo-camera')).toHaveAttribute(
    'capture',
    'environment',
  )
  await chooser.setFiles([])
  await expect(page).toHaveURL(/\/$/)
  await expect(
    page.getByRole('button', { name: 'Снимай бележката' }),
  ).toBeEnabled()
  await context.close()
})
