import type { Page } from '@playwright/test'
import { DELETE_MY_DATA_COPY } from '../src/lib/destructive-action-copy'
import { addBillItem } from './helpers/bill-editor'
import { expect, openHostContext, test } from './helpers/host-auth'

/** What the phone's Back (or Forward) does, past the app's own `history`. */
async function press(page: Page, button: 'back' | 'forward') {
  await page.evaluate(
    (name) => History.prototype[name].call(window.history),
    button,
  )
}

test('Back closes what is open, newest first, and only then leaves the bill', async ({
  browser,
}) => {
  const { context, page } = await openHostContext(browser)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))

  await page.getByRole('button', { name: 'Нова сметка' }).click()
  await page.waitForURL(/\/bills\//)
  await addBillItem(page, { name: 'Бира', price: '4.00' })
  const billUrl = page.url()
  const menuButton = page.getByRole('button', {
    name: 'Настройки',
    exact: true,
  })
  const question = page.getByRole('alertdialog')

  // A question over a sheet, opened from the menu: one Back each.
  const data = page.getByRole('dialog', { name: DELETE_MY_DATA_COPY.title })
  await menuButton.click()
  await page.getByRole('menuitem', { name: 'Още настройки' }).click()
  await page
    .getByRole('menuitem', { name: DELETE_MY_DATA_COPY.menuLabel })
    .click()
  await data.getByRole('button', { name: DELETE_MY_DATA_COPY.button }).click()
  await expect(question).toBeVisible()
  await press(page, 'back')
  await expect(question).toBeHidden()
  await expect(data).toBeVisible()
  await press(page, 'back')
  await expect(data).toBeHidden()
  await expect(page).toHaveURL(billUrl)

  // A sheet that gives way to a question: one Back for both, same scroll.
  const line = page.getByRole('button', { name: 'Редактирай Бира' }).first()
  const sheet = page.getByTestId('item-edit-sheet')
  await line.click()
  const scrolledTo = await page.evaluate(() => window.scrollY)
  await sheet.getByRole('button', { name: 'Изтрий реда' }).click()
  await expect(question).toBeVisible()
  await expect(sheet).toBeHidden()
  await press(page, 'back')
  await expect(question).toBeHidden()
  await expect(page).toHaveURL(billUrl)
  await expect(line).toBeVisible()
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolledTo)

  // Forward opens nothing.
  await press(page, 'forward')
  await expect(page).toHaveURL(billUrl)
  await expect(sheet).toBeHidden()

  // Closed by its X, the sheet leaves nothing behind: Back leaves the bill.
  await line.click()
  await sheet.getByRole('button', { name: 'Затвори' }).click()
  await expect(sheet).toBeHidden()
  await press(page, 'back')
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('button', { name: 'Нова сметка' })).toBeVisible()

  // An action in a question that goes elsewhere gets there, and stays there.
  await press(page, 'forward')
  await expect(page).toHaveURL(billUrl)
  await menuButton.click()
  await page.getByRole('menuitem', { name: /^Изтрий/ }).click()
  await question.getByRole('button', { name: 'Изтрий сметката' }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('button', { name: 'Нова сметка' })).toBeVisible()
  await expect(question).toBeHidden()
  await expect(page).toHaveURL(/\/$/)

  expect(errors).toEqual([])
  await context.close()
})
