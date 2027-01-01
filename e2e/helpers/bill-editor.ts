import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'

/** Bill id from the current URL (ignores ?search and #hash). */
export function billIdFromUrl(url: string): string | undefined {
  return url.match(/\/bills\/([^/?]+)/)?.[1]
}

/**
 * The receipt's phase timeline: steps 1 and 2 are both „Бележка“ (the
 * people are folded lower on the same paper), 3 is „Маса“, 4 „Плащане“.
 */
export async function goToBillStep(hostPage: Page, step: 1 | 2 | 3 | 4) {
  const phase = step === 4 ? 'Плащане' : step === 3 ? 'Маса' : 'Бележка'
  await hostPage
    .getByRole('list', { name: 'Етап на сметката' })
    .getByRole('button', { name: phase })
    .click()
}

/**
 * A new bill from Home with nothing on it: „Въведи на ръка“ opens its first
 * line, closed here.
 */
export async function startEmptyBill(page: Page) {
  await page.getByRole('button', { name: 'Въведи на ръка' }).click()
  const sheet = page.getByTestId('item-edit-sheet')
  await expect(sheet).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
}

/** Item rows open the edit sheet; their accessible name is „Редактирай …“. */
export async function expectBillItemVisible(page: Page, itemName: string) {
  await expect(
    page.getByRole('button', { name: `Редактирай ${itemName}` }).first(),
  ).toBeVisible()
}

/** The name shows up among the people at the table (rail and slips repeat it). */
export async function expectParticipantAdded(page: Page, name: string) {
  await expect(
    page.getByLabel('Участници на сметката').getByText(name),
  ).toBeVisible()
}

/** The people are folded at the foot of „Бележка“. */
export async function unfoldPeople(page: Page) {
  await goToBillStep(page, 2)
  const people = page.getByRole('button', { name: /^Кой беше на масата/ })
  await expect(people).toBeVisible({ timeout: 30_000 })
  if ((await people.getAttribute('aria-expanded')) !== 'true') {
    await people.click()
  }
  const input = page.getByPlaceholder('Име на участник')
  await expect(input).toBeVisible()
  return input
}

export async function addBillParticipants(page: Page, names: string[]) {
  const input = await unfoldPeople(page)
  for (const name of names) {
    await input.fill(name)
    await page.getByRole('button', { name: 'Добави', exact: true }).click()
    await expectParticipantAdded(page, name)
  }
}

export async function addBillItem(
  page: Page,
  item: { name: string; price: string; quantity?: number },
) {
  await goToBillStep(page, 1)
  await page
    .getByRole('button', { name: /^(Добави ред|Добави ред на ръка)$/ })
    .click()
  const sheet = page.getByTestId('item-edit-sheet')
  await sheet.locator('#item-name').fill(item.name)
  await sheet.locator('#item-price').fill(item.price)
  await sheet.locator('#item-quantity').fill(String(item.quantity ?? 1))
  await sheet.getByRole('button', { name: 'Добави', exact: true }).click()
  await expect(sheet).toBeHidden()
  await expectBillItemVisible(page, item.name)
}

export async function getJoinUrl(page: Page) {
  await goToBillStep(page, 3)
  const joinUrl = await page.getByTestId('join-url').textContent()
  expect(joinUrl).toBeTruthy()
  return joinUrl!
}
