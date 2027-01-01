import type { Page } from '@playwright/test'
import {
  HOST_ONBOARDING_HINTS,
  HOST_ONBOARDING_WELCOME,
} from '../shared/host-onboarding-messages'
import { expect, openHostContext, test } from './helpers/host-auth'
import { startEmptyBill } from './helpers/bill-editor'

async function openHostMenu(page: Page) {
  await page.getByRole('button', { name: 'Настройки', exact: true }).click()
}

test('replay shows one line on a new bill, and the menu stops it', async ({
  browser,
}) => {
  const { context, page } = await openHostContext(browser)

  await openHostMenu(page)
  await page.getByRole('menuitem', { name: 'Помощ и напътствия' }).click()
  await startEmptyBill(page)

  const hint = page.getByText(HOST_ONBOARDING_HINTS.content)
  await expect(hint).toBeVisible({ timeout: 30_000 })

  await openHostMenu(page)
  await page.getByRole('menuitem', { name: 'Още настройки' }).click()
  await page.getByRole('menuitem', { name: 'Спри напътствията' }).click()
  await expect(hint).toHaveCount(0)

  await context.close()
})

test('dev reset welcome sheet can be dismissed', async ({ browser }) => {
  const { context, page } = await openHostContext(browser)

  await page.evaluate(async () => {
    const reset = (
      window as Window & { __e2eResetHostOnboarding?: () => Promise<void> }
    ).__e2eResetHostOnboarding
    if (!reset) {
      throw new Error(
        '__e2eResetHostOnboarding missing — E2E must run via Vite dev (pnpm run dev / test:e2e webServer)',
      )
    }
    await reset()
  })

  await expect(
    page.getByRole('heading', {
      name: HOST_ONBOARDING_WELCOME.existingBillsTitle,
    }),
  ).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('textbox')).toHaveCount(0)

  // The sheet also has an icon-only „Затвори“ in its corner.
  await page.getByRole('button', { name: 'Затвори' }).first().click()

  await expect(
    page.getByRole('heading', {
      name: HOST_ONBOARDING_WELCOME.existingBillsTitle,
    }),
  ).not.toBeVisible()

  await context.close()
})
