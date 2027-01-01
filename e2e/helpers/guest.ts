import { expect } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'

/** A Guest phone. Revolut opens as an empty page, never the real one. */
async function newGuestContext(browser: Browser) {
  const context = await browser.newContext()
  await context.route('https://revolut.me/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: 'Revolut' }),
  )
  return context
}

/** Open the join link in a fresh guest browser, pick a name, then add any Covered seats from the claim page. */
export async function joinAsGuest(
  browser: Browser,
  joinUrl: string,
  name: string,
  coveredNames: string[] = [],
) {
  const context = await newGuestContext(browser)
  const page = await context.newPage()
  await page.goto(joinUrl)
  await expect(page.getByRole('heading', { name: 'Кой си ти?' })).toBeVisible({
    timeout: 30_000,
  })
  await page.getByRole('button', { name, exact: true }).click()

  await expectOnClaimPage(page)

  if (coveredNames.length > 0) {
    await page.getByRole('button', { name: 'Плащам и за още някого' }).click()
    const sheet = page.getByRole('dialog', { name: 'За кого още отбелязваш?' })
    for (const covered of coveredNames) {
      await sheet.getByRole('button', { name: covered, exact: true }).click()
    }
    await sheet.getByRole('button', { name: 'Запази' }).click()
    await expect(sheet).toBeHidden()
  }

  return { context, page }
}

/** A receipt line (Claim group) on the guest's receipt. */
export function claimGroup(page: Page, itemName: string) {
  return page.locator('li[data-line]').filter({ hasText: itemName })
}

/** Tap the line: take one Unit for this phone's Guest, or for `forName`. */
export async function takeUnit(page: Page, itemName: string, forName?: string) {
  const whose = forName ? `За ${forName}` : 'Мое'
  await claimGroup(page, itemName)
    .getByRole('button', { name: new RegExp(`^${whose}: ${itemName},`) })
    .click()
}

/** On to the Pay step: the amount first. */
export async function goToPayStep(page: Page) {
  await page
    .getByRole('button', { name: /^Към плащане|^Виж плащането$/ })
    .click()
  await expect(page.getByTestId('pay-total')).toBeVisible()
}

/** „Плати 3,50 € в Revolut“: the red button, with the sum in it. */
export function payRevolutButton(page: Page) {
  return page.getByRole('button', { name: /^Плати .+ в Revolut$/ })
}

/** Open „Плати и за още хора“ and tap one of them. */
export async function payAlsoFor(page: Page, name: string) {
  await page.getByRole('button', { name: /^Плати и за още хора/ }).click()
  const other = page.getByRole('button', { name: new RegExp(`^${name}`) })
  await other.click()
  await expect(other).toHaveAttribute('aria-pressed', 'true')
}

/** Open Revolut and wait until the pending-transfer state is shown. */
export async function initiateRevolutPayment(page: Page) {
  await payRevolutButton(page).click()
  await expect(page.getByTestId('pay-stamp')).toHaveText('Чака', {
    timeout: 20_000,
  })
}

/** Open the join link in a fresh guest browser, before picking or typing a name. */
export async function openJoinPage(browser: Browser, joinUrl: string) {
  const context = await newGuestContext(browser)
  const page = await context.newPage()
  await page.goto(joinUrl)
  await expect(
    page.getByRole('heading', { name: /^(Кой си ти\?|Как се казваш\?)$/ }),
  ).toBeVisible({ timeout: 30_000 })
  return { context, page }
}

/**
 * Add yourself by name: the field shows at once on a bill with no names, else
 * behind „Няма ме“. Types the name and presses „Влез“.
 */
export async function typeOwnName(page: Page, name: string) {
  const field = page.getByRole('textbox', { name: 'Твоето име' })
  if (!(await field.isVisible())) {
    await page.getByRole('button', { name: 'Няма ме' }).click()
  }
  await expect(field).toBeFocused()
  await field.fill(name)
  await page.getByRole('button', { name: 'Влез' }).click()
}

export async function expectOnClaimPage(page: Page) {
  await expect(page.getByTestId('claim-dock')).toBeVisible({ timeout: 30_000 })
}
