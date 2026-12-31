import type { Browser } from '@playwright/test'
import {
  addBillItem,
  addBillParticipants,
  getJoinUrl,
  goToBillStep,
} from './helpers/bill-editor'
import { goToPayStep, joinAsGuest, takeUnit } from './helpers/guest'
import { expect, openHostContext, test } from './helpers/host-auth'
import { configureRevolut } from './helpers/payment-settings'
import { COMBINED_PAYMENT_MESSAGES } from '../shared/combined-payment-messages'
import { PAY_COPY } from '../src/lib/pay-copy'

/** A Guest on the Pay step, whose connection the test can cut. */
async function phoneAtPayStep(browser: Browser, joinUrl: string, name: string) {
  const { context, page } = await joinAsGuest(browser, joinUrl, name)
  // Both ways out: the page's socket (from the next connection on) and HTTP.
  let online = true
  const sockets: Array<() => Promise<void>> = []
  await context.routeWebSocket(/\/sync$/, (socket) => {
    if (!online) return void socket.close()
    socket.connectToServer()
    sockets.push(() => socket.close())
  })
  await context.route('**/api/mutation', (route) =>
    online ? route.continue() : route.abort(),
  )
  await page.reload()
  await takeUnit(page, 'Бира')
  await goToPayStep(page)
  return {
    context,
    page,
    cut: async () => {
      online = false
      await Promise.all(sockets.splice(0).map((close) => close()))
    },
    restore: () => {
      online = true
    },
  }
}

test('a transfer marked without a connection reaches the Host: after a reload, after the seat lapsed; one taken back never does', async ({
  browser,
}) => {
  const stamp = Date.now()
  const [reloads, lapses, takesBack] = ['Ани', 'Боби', 'Вики'].map(
    (name) => `${name} ${stamp}`,
  )

  const { context: hostContext, page: hostPage } =
    await openHostContext(browser)
  await configureRevolut(hostPage)
  await hostPage.getByRole('button', { name: 'Нова сметка' }).click()
  await addBillParticipants(hostPage, [reloads, lapses, takesBack])
  await addBillItem(hostPage, { name: 'Бира', price: '3.00', quantity: 3 })
  const joinUrl = await getJoinUrl(hostPage)
  await goToBillStep(hostPage, 4)

  const [ani, bobi, viki] = await Promise.all(
    [reloads, lapses, takesBack].map((name) =>
      phoneAtPayStep(browser, joinUrl, name),
    ),
  )
  for (const phone of [ani, bobi, viki]) {
    await phone.cut()
    await phone.page.getByRole('button', { name: 'Плати с Revolut' }).click()
    // Nobody was told, and the slip says so.
    await expect(phone.page.getByTestId('payment-undelivered')).toBeVisible({
      timeout: 15_000,
    })
  }
  await viki.page.getByRole('button', { name: PAY_COPY.cancelTransfer }).click()
  await expect(
    viki.page.getByRole('button', { name: 'Плати с Revolut' }),
  ).toBeVisible()

  // Боби's seat lapses meanwhile, as after 90 seconds in the bank app.
  const seat = await bobi.page.evaluate(
    () =>
      JSON.parse(localStorage.getItem('onova-guest-participant') ?? '{}') as {
        billId: string
        sessionToken: string
      },
  )
  await bobi.context.request.post(
    `${process.env.VITE_CONVEX_URL}/api/mutation`,
    {
      data: {
        path: 'guestSessions:release',
        format: 'json',
        args: { billId: seat.billId, sessionToken: seat.sessionToken },
      },
    },
  )

  for (const phone of [ani, bobi, viki]) phone.restore()
  // Ани's phone threw the page away behind the bank app.
  await ani.page.reload()
  await expect(
    ani.page.getByText(COMBINED_PAYMENT_MESSAGES.statusPending),
  ).toBeVisible({ timeout: 30_000 })

  // One transfer in the banner, the other behind „Още 1 чака“.
  await hostPage
    .getByRole('button', { name: /^Още 1 чака/ })
    .first()
    .click({ timeout: 30_000 })
  const waiting = hostPage.getByRole('dialog', {
    name: 'Чакат потвърждение',
  })
  for (const name of [reloads, lapses]) {
    await expect(
      waiting.getByText(new RegExp(`${name} отбеляза превод 3,00`)),
    ).toBeVisible()
  }
  await expect(
    hostPage.getByText(new RegExp(`${takesBack} отбеляза превод`)),
  ).toHaveCount(0)

  for (const { context } of [ani, bobi, viki]) await context.close()
  await hostContext.close()
})
