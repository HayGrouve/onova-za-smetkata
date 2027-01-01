import type { Page } from '@playwright/test'
import { DELETE_MY_DATA_COPY } from '../src/lib/destructive-action-copy'
import {
  addBillItem,
  goToBillStep,
  startEmptyBill,
} from './helpers/bill-editor'
import { expect, openHostContext, test } from './helpers/host-auth'

const menuButton = (page: Page) =>
  page.getByRole('button', { name: 'Настройки', exact: true })
const newBill = (page: Page) =>
  page.getByRole('main').getByRole('button', { name: 'Снимай бележката' })

/**
 * Asks Chromium to close what is on top, as Android's Back does there: Escape
 * is its close request on a desktop, kept here from the page (and so from
 * Radix), which leaves it to the browser and our `CloseWatcher`.
 *
 * What this cannot show: that Android sends Back there, that Back with nothing
 * open leaves the page, and what an older browser or an iPhone's swipe does
 * (they leave the page, whatever is open).
 */
async function requestClose(page: Page) {
  await page.evaluate(() =>
    window.addEventListener(
      'keydown',
      (event) => event.stopImmediatePropagation(),
      { capture: true, once: true },
    ),
  )
  await page.keyboard.press('Escape')
}

async function openNewBill(page: Page) {
  await startEmptyBill(page)
  await page.locator('#restaurantName').fill('Механа')
  await page.locator('#restaurantName').blur()
  await addBillItem(page, { name: 'Бира', price: '4.00' })
}

test('a close request closes the newest layer, one at a time', async ({
  browser,
}) => {
  const { context, page } = await openHostContext(browser)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await openNewBill(page)
  const billUrl = page.url()
  const question = page.getByRole('alertdialog')

  // A question over a sheet that took the place of a menu.
  const data = page.getByRole('dialog', { name: DELETE_MY_DATA_COPY.title })
  await menuButton(page).click()
  await page.getByRole('menuitem', { name: 'Още настройки' }).click()
  await page
    .getByRole('menuitem', { name: DELETE_MY_DATA_COPY.menuLabel })
    .click()
  await data.getByRole('button', { name: DELETE_MY_DATA_COPY.button }).click()
  await expect(question).toBeVisible()
  await requestClose(page)
  await expect(question).toBeHidden()
  await expect(data).toBeVisible()
  await requestClose(page)
  await expect(data).toBeHidden()

  // A sheet that gives way to a question: one request for both.
  const sheet = page.getByTestId('item-edit-sheet')
  await page.getByRole('button', { name: 'Редактирай Бира' }).first().click()
  await sheet.getByRole('button', { name: 'Изтрий реда' }).click()
  await expect(question).toBeVisible()
  await expect(sheet).toBeHidden()
  await requestClose(page)
  await expect(question).toBeHidden()
  await expect(page).toHaveURL(billUrl)

  // Escape itself closes one layer, not one here and one in the browser.
  await menuButton(page).click()
  await page.getByRole('menuitem', { name: 'Още настройки' }).click()
  await page
    .getByRole('menuitem', { name: DELETE_MY_DATA_COPY.menuLabel })
    .click()
  await data.getByRole('button', { name: DELETE_MY_DATA_COPY.button }).click()
  // Until Radix has drawn again after the focus moved, it still sends Escape to
  // the sheet under it; no person is that quick.
  await expect(question.getByRole('button', { name: 'Отказ' })).toBeFocused()
  await page.waitForTimeout(300)
  await page.keyboard.press('Escape')
  await expect(question).toBeHidden()
  await expect(data).toBeVisible()

  // Where Back does leave the page, they do not stay open over Home.
  await data.getByRole('button', { name: DELETE_MY_DATA_COPY.button }).click()
  await expect(question).toBeVisible()
  await page.goBack()
  await expect(question).toBeHidden()
  await expect(data).toBeHidden()
  await expect(newBill(page)).toBeVisible()

  expect(errors).toEqual([])
  await context.close()
})

test('Back gets past a closed bill', async ({ browser }) => {
  const { context, page } = await openHostContext(browser)
  await openNewBill(page)
  await goToBillStep(page, 3)
  await page.getByRole('button', { name: 'Виж редовете' }).click()
  await page
    .getByRole('button', { name: /^Бира,/ })
    .first()
    .click()
  await page.getByRole('button', { name: /, бройка 1$/ }).click()
  await expect(page.getByText('твой дял 4,00 €').first()).toBeVisible()
  const { pathname } = new URL(page.url())

  // Opened straight on „На масата“, then closed from „Разплащане“.
  await page.goto('/')
  await page.goto(`${pathname}?step=3`)
  await goToBillStep(page, 4)
  await page.getByRole('button', { name: 'Приключи', exact: true }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Приключи' })
    .click()
  await page.waitForURL(/summary/)

  await page.goBack()
  await expect(page).toHaveURL(/step=4/)
  await page.goBack()
  await expect(newBill(page)).toBeVisible()
  await context.close()
})

test('Back after deleting a bill shows Home, not an error', async ({
  browser,
}) => {
  const { context, page } = await openHostContext(browser)
  await openNewBill(page)
  await goToBillStep(page, 3)
  await expect(page).toHaveURL(/step=3/)
  await menuButton(page).click()
  await page.getByRole('menuitem', { name: /^Изтрий/ }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Изтрий сметката' })
    .click()
  await expect(newBill(page)).toBeVisible()

  // The bill's first step is still behind.
  await page.goBack()
  await expect(newBill(page)).toBeVisible()
  await expect(page).toHaveURL(/\/$/)
  await context.close()
})
