import type { Browser } from '@playwright/test'
import {
  addBillItem,
  addBillParticipants,
  getJoinUrl,
  goToBillStep,
  startEmptyBill,
} from './helpers/bill-editor'
import {
  expectOnClaimPage,
  goToPayStep,
  joinAsGuest,
  takeUnit,
} from './helpers/guest'
import { expect, openHostContext, test } from './helpers/host-auth'
import { configureRevolut } from './helpers/payment-settings'
import { COMBINED_PAYMENT_MESSAGES } from '../shared/combined-payment-messages'
import { PAY_COPY } from '../src/lib/pay-copy'

/** A Guest on the Pay step, whose connection the test can cut. */
async function phoneAtPayStep(browser: Browser, joinUrl: string, name: string) {
  const { context, page } = await joinAsGuest(browser, joinUrl, name)
  // Both ways out: the page's socket (from the next connection on) and HTTP.
  let online = true
  /** What the phone sends arrives, but it never hears the answer. */
  let deaf = false
  /** Only the page's own socket is back; what the phone marked still waits. */
  let socketOnly = false
  const sockets: Array<() => Promise<void>> = []
  await context.routeWebSocket(/\/sync$/, (socket) => {
    if (!online && !socketOnly) return void socket.close()
    socket.connectToServer()
    sockets.push(() => socket.close())
  })
  await context.route('**/api/mutation', async (route) => {
    if (online) return await route.continue()
    if (deaf) await route.fetch()
    await route.abort()
  })
  await page.reload()
  await takeUnit(page, 'Бира')
  await goToPayStep(page)
  return {
    context,
    page,
    cut: async ({ answersOnly = false } = {}) => {
      online = false
      deaf = answersOnly
      await Promise.all(sockets.splice(0).map((close) => close()))
    },
    /** From now on nothing gets out either. */
    mute: () => {
      deaf = false
    },
    restore: () => {
      online = true
    },
    restorePage: () => {
      socketOnly = true
    },
    /** The seat lapses, as after 90 seconds in the bank app. */
    lapse: async () => {
      const seat = await page.evaluate(
        () =>
          JSON.parse(
            localStorage.getItem('onova-guest-participant') ?? '{}',
          ) as { billId: string; sessionToken: string },
      )
      await context.request.post(
        `${process.env.VITE_CONVEX_URL}/api/mutation`,
        {
          data: {
            path: 'guestSessions:release',
            format: 'json',
            args: { billId: seat.billId, sessionToken: seat.sessionToken },
          },
        },
      )
    },
  }
}

/** The Host's bill on „Плащане“, with a Бира for everyone. */
async function hostBill(browser: Browser, names: string[]) {
  const { context, page } = await openHostContext(browser)
  await configureRevolut(page)
  await startEmptyBill(page)
  await addBillParticipants(page, names)
  await addBillItem(page, {
    name: 'Бира',
    price: '3.00',
    quantity: names.length,
  })
  const joinUrl = await getJoinUrl(page)
  await goToBillStep(page, 4)
  return { hostContext: context, hostPage: page, joinUrl }
}

test('a transfer marked without a connection reaches the Host: after a reload, after the seat lapsed; one taken back never does', async ({
  browser,
}) => {
  const stamp = Date.now()
  const [reloads, lapses, takesBack] = ['Ани', 'Боби', 'Вики'].map(
    (name) => `${name} ${stamp}`,
  )

  const { hostContext, hostPage, joinUrl } = await hostBill(browser, [
    reloads,
    lapses,
    takesBack,
  ])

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

  await bobi.lapse()

  for (const phone of [ani, bobi, viki]) phone.restore()
  // Ани's phone threw the page away behind the bank app.
  await ani.page.reload()
  await expect(
    ani.page.getByText(COMBINED_PAYMENT_MESSAGES.statusPending),
  ).toBeVisible({ timeout: 30_000 })

  // One transfer in the banner, the other behind „Още 1 чака“. By keyboard:
  // the devtools badge of the dev server stands in that corner.
  await hostPage
    .getByRole('button', { name: /^Още 1 чака/ })
    .first()
    .press('Enter', { timeout: 30_000 })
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

test('a transfer that arrived unheard, taken back and marked again as cash, waits for the Host as cash', async ({
  browser,
}) => {
  const name = `Ани ${Date.now()}`
  const { hostContext, hostPage, joinUrl } = await hostBill(browser, [name])
  const phone = await phoneAtPayStep(browser, joinUrl, name)
  const { page } = phone

  await phone.cut({ answersOnly: true })
  await page.getByRole('button', { name: 'Плати с Revolut' }).click()
  await expect(
    hostPage.getByText(new RegExp(`${name} отбеляза превод 3,00`)).first(),
  ).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('payment-undelivered')).toBeVisible({
    timeout: 15_000,
  })
  phone.mute()
  await page.getByRole('button', { name: PAY_COPY.cancelTransfer }).click()
  await page.getByRole('button', { name: PAY_COPY.cash }).click()
  await expect(page.getByTestId('payment-undelivered')).toBeVisible({
    timeout: 15_000,
  })

  phone.restore()
  await expect(
    page.getByRole('button', { name: PAY_COPY.cancelCash }),
  ).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('pay-stamp')).toBeVisible({ timeout: 30_000 })
  await expect(
    hostPage.getByText(new RegExp(`${name} .*в брой`)).first(),
  ).toBeVisible({ timeout: 30_000 })
  await expect(
    hostPage.getByText(new RegExp(`${name} отбеляза превод`)),
  ).toHaveCount(0)

  await phone.context.close()
  await hostContext.close()
})

test('a transfer for a seat another phone has taken: the Guest reads on every page that the Host does not know', async ({
  browser,
}) => {
  const stamp = Date.now()
  const [mine, other] = [`Боби ${stamp}`, `Дани ${stamp}`]
  const { hostContext, hostPage, joinUrl } = await hostBill(browser, [
    mine,
    other,
  ])
  const phone = await phoneAtPayStep(browser, joinUrl, mine)
  const { page } = phone
  await phone.cut()
  await page.getByRole('button', { name: 'Плати с Revolut' }).click()
  await expect(page.getByTestId('payment-undelivered')).toBeVisible({
    timeout: 15_000,
  })
  await phone.lapse()
  const taker = await joinAsGuest(browser, joinUrl, mine)

  phone.restore()
  await page.goto(joinUrl)
  const notice = page.getByTestId('lost-payment')
  await expect(notice).toContainText('Отбеляза превод 3,00')
  await page.getByRole('button', { name: new RegExp(`^${other}`) }).click()
  await expectOnClaimPage(page)
  await expect(notice).toBeVisible()
  await takeUnit(page, 'Бира')
  await goToPayStep(page)
  await expect(notice).toBeVisible()
  // Never sent for the seat this phone holds now.
  await expect(
    hostPage.getByText(new RegExp(`${other} отбеляза превод`)),
  ).toHaveCount(0)

  await notice.getByRole('button', { name: 'Разбрах, скрий' }).click()
  await expect(notice).toHaveCount(0)
  await page.reload()
  await expect(
    page.getByRole('button', { name: 'Плати с Revolut' }),
  ).toBeVisible()
  await expect(notice).toHaveCount(0)

  await taker.context.close()
  await phone.context.close()
  await hostContext.close()
})

test('someone else pays for a Guest whose own transfer is stuck on the phone: the Guest is told to talk to the Host', async ({
  browser,
}) => {
  const stamp = Date.now()
  const [stuck, pays] = [`Ани ${stamp}`, `Боби ${stamp}`]
  const { hostContext, hostPage, joinUrl } = await hostBill(browser, [
    stuck,
    pays,
  ])
  const phone = await phoneAtPayStep(browser, joinUrl, stuck)
  const { page } = phone
  await phone.cut()
  await page.getByRole('button', { name: 'Плати с Revolut' }).click()
  await expect(page.getByTestId('payment-undelivered')).toBeVisible({
    timeout: 15_000,
  })

  const other = await joinAsGuest(browser, joinUrl, pays)
  await takeUnit(other.page, 'Бира')
  await goToPayStep(other.page)
  const extra = other.page.getByRole('button', { name: new RegExp(stuck) })
  await extra.click()
  await expect(extra).toHaveAttribute('aria-pressed', 'true')
  await expect(other.page.getByTestId('pay-total')).toHaveText(/6,00/)
  await other.page.getByRole('button', { name: 'Плати с Revolut' }).click()
  await expect(other.page.getByTestId('pay-stamp')).toBeVisible()

  // Refused while that one waits.
  phone.restore()
  const refusal = page.getByTestId('payment-undelivered')
  await expect(refusal).toContainText(
    COMBINED_PAYMENT_MESSAGES.payerCoveredByOther,
    { timeout: 30_000 },
  )
  await expect(refusal).toContainText('Ако вече прати парите, кажи на')

  await hostPage
    .getByRole('button', { name: 'Потвърди', exact: true })
    .first()
    .click()
  const notice = page.getByTestId('lost-payment')
  await expect(notice).toContainText(
    `${pays} вече плати вместо теб. Ако и ти прати 3,00`,
    { timeout: 30_000 },
  )
  await expect(refusal).toHaveCount(0)
  await expect(page.getByTestId('pay-stamp')).toHaveText('Платено')

  await page.reload()
  await expect(notice).toBeVisible()
  await page
    .getByRole('button', { name: 'Обратно към бележката' })
    .first()
    .click()
  await expectOnClaimPage(page)
  await expect(notice).toBeVisible()
  await expect(page.getByTestId('undelivered-notice')).toHaveCount(0)
  await notice.getByRole('button', { name: 'Разбрах, скрий' }).click()
  await expect(notice).toHaveCount(0)

  await other.context.close()
  await phone.context.close()
  await hostContext.close()
})

test('a line taken before the marked transfer arrives: the Host sees the sum that was sent, and the rest stays to pay', async ({
  browser,
}) => {
  const name = `Ани ${Date.now()}`
  const { hostContext, hostPage, joinUrl } = await hostBill(browser, [name])
  await addBillItem(hostPage, { name: 'Салата', price: '6.90' })
  await goToBillStep(hostPage, 4)
  const phone = await phoneAtPayStep(browser, joinUrl, name)
  const { page } = phone

  await phone.cut()
  await page.getByRole('button', { name: 'Плати с Revolut' }).click()
  await expect(page.getByTestId('payment-undelivered')).toBeVisible({
    timeout: 15_000,
  })
  phone.restorePage()
  await page
    .getByRole('button', { name: 'Обратно към бележката' })
    .first()
    .click()
  await expectOnClaimPage(page)
  await takeUnit(page, 'Салата')
  // The bill has the Салата before it hears of the transfer.
  await expect(
    hostPage.getByText(/9,90/).filter({ visible: true }).first(),
  ).toBeVisible({ timeout: 30_000 })

  phone.restore()
  const waiting = hostPage.getByText(new RegExp(`${name} отбеляза превод`))
  await expect(waiting.first()).toContainText('3,00', { timeout: 30_000 })
  await goToPayStep(page)
  await expect(page.getByTestId('pay-stamp')).toHaveText('Чака')
  await expect(page.getByTestId('pay-total')).toHaveText(/^3,00/)
  // All that was marked arrived, so there is nothing to sort out.
  await expect(page.getByTestId('lost-payment')).toHaveCount(0)

  await hostPage
    .getByRole('button', { name: 'Потвърди', exact: true })
    .first()
    .click()
  await expect(page.getByTestId('pay-total')).toHaveText(/^6,90/, {
    timeout: 30_000,
  })
  await expect(
    page.getByRole('button', { name: 'Плати с Revolut' }),
  ).toBeVisible()

  await phone.context.close()
  await hostContext.close()
})
