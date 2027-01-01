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
import { DOUBLE_TAP_MS } from '../src/lib/double-tap'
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

/** The button on „Бележка“ takes the bill to the table with nobody named. */
async function shareFromTable(hostPage: Page) {
  await hostPage.getByRole('button', { name: 'Покажи QR кода' }).first().click()
  const joinUrl = await hostPage.getByTestId('join-url').textContent()
  expect(joinUrl).toBeTruthy()
  return joinUrl!
}

/** The QR gives way to the lines, where the Host's seats rail is. */
async function seeLines(hostPage: Page) {
  await hostPage.getByRole('button', { name: 'Виж редовете' }).click()
}

/** The Host's seats rail (the brush picker on „Маса“). */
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

  // The second phone sees Ива taken: the only name is on another phone, so
  // the field is open already, and tapping Ива says whose it is.
  const second = await openJoinPage(browser, joinUrl)
  await expect(
    second.page.getByRole('heading', { name: 'Кой си ти?' }),
  ).toBeVisible()
  await expect(
    second.page.getByRole('textbox', { name: 'Твоето име' }),
  ).toBeVisible()
  await second.page
    .getByRole('button', { name: new RegExp(`^${iva},`) })
    .click()
  await expect(second.page.getByRole('status')).toContainText(
    `Мястото на ${iva} е заето на друг телефон. Ти си?`,
  )
  await second.page.getByRole('textbox', { name: 'Твоето име' }).fill(pepi)
  await second.page.getByRole('button', { name: 'Влез' }).click()
  await expectOnClaimPage(second.page)
  await takeUnit(second.page, 'Салата')

  await goToPayStep(first.page)
  await expect(first.page.getByTestId('pay-total')).toHaveText(/4,00/)
  await initiateRevolutPayment(first.page)

  // Both seats show up live on the Host's table. Every Guest came from the
  // link, so no seat needs the link mark to tell it apart.
  await expect(hostSeat(hostPage, iva).first()).toBeVisible({
    timeout: 15_000,
  })
  await expect(hostSeat(hostPage, pepi).first()).toBeVisible()
  await expect(hostPage.getByTestId('self-added-mark')).toHaveCount(0)
  await expect(
    hostPage.getByText(new RegExp(`${iva} отбеляза превод 4,00`)).first(),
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
  // For a moment the question ignores presses that belong to „Влез“.
  await mimiPhone.page.waitForTimeout(DOUBLE_TAP_MS)
  await mimiPhone.page.getByRole('button', { name: 'Да, аз съм' }).click()
  await expectOnClaimPage(mimiPhone.page)
  await expect(mimiPhone.page.getByText(`Ти си ${mimi}`)).toBeVisible()

  // Another Мими: the seat is on another phone, so she adds a letter.
  const other = await openJoinPage(browser, joinUrl)
  await typeOwnName(other.page, mimi)
  await expect(nameHint(other.page)).toHaveText(
    `Мястото на ${mimi} е заето на друг телефон. Ти си? Върни се там или помоли домакина. Друг човек? Добави буква: „${mimi}\u00a0К.“`,
  )
  const otherField = other.page.getByRole('textbox', { name: 'Твоето име' })
  // The name stays, with room for the letter; „Влез“ waits for it.
  await expect(otherField).toHaveValue(`${mimi} `)
  await expect(other.page.getByRole('button', { name: 'Влез' })).toBeDisabled()
  await otherField.pressSequentially('К.')
  await other.page.getByRole('button', { name: 'Влез' }).click()
  await expectOnClaimPage(other.page)

  // The pre-made and the self-added seat sit side by side on the Host's table.
  await seeLines(hostPage)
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

/** The line under the join page's name field: a hint or an error. */
function nameHint(page: Page) {
  return page.locator('#add-self-message')
}

/** The Host's ⋮ toggle „Гостите могат да се добавят сами“. */
async function setGuestsMayAdd(hostPage: Page, allowed: boolean) {
  await hostPage.getByRole('button', { name: 'Настройки' }).click()
  const item = hostPage.getByRole('menuitemcheckbox', {
    name: 'Гостите могат да се добавят сами',
  })
  if ((await item.getAttribute('aria-checked')) !== String(allowed)) {
    await item.click()
  }
  await hostPage.keyboard.press('Escape')
}

test('two phones typing on an empty join page: the first seat in, or adding switched off, never wipes the other name', async ({
  browser,
}) => {
  const stamp = Date.now()
  const iva = `Ива ${stamp}`
  const pepi = `Пепи ${stamp}`

  const { context: hostContext, page: hostPage } =
    await openHostContext(browser)
  await newBillWithLines(hostPage, stamp)
  const joinUrl = await shareFromTable(hostPage)

  const slow = await openJoinPage(browser, joinUrl)
  const fast = await openJoinPage(browser, joinUrl)
  const slowField = slow.page.getByRole('textbox', { name: 'Твоето име' })
  await expect(slowField).toBeFocused()
  await slowField.pressSequentially('Пе')

  // The other phone gets in first: its seat appears as a tile on this one.
  await typeOwnName(fast.page, iva)
  await expectOnClaimPage(fast.page)
  await expect(
    slow.page.getByRole('button', { name: new RegExp(`^${iva},`) }),
  ).toBeVisible({ timeout: 15_000 })
  await expect(slowField).toHaveValue('Пе')
  await expect(slowField).toBeFocused()

  // The Host switches adding off mid-name: the name stays, the reason shows.
  await setGuestsMayAdd(hostPage, false)
  await expect(nameHint(slow.page)).toHaveText(
    'Домакинът спря добавянето. Помоли домакина да те добави.',
    { timeout: 15_000 },
  )
  await expect(slowField).toHaveValue('Пе')
  await expect(slow.page.getByRole('button', { name: 'Влез' })).toBeDisabled()

  await setGuestsMayAdd(hostPage, true)
  await expect(nameHint(slow.page)).toHaveCount(0, {
    timeout: 15_000,
  })
  await slowField.fill(pepi)
  await slow.page.getByRole('button', { name: 'Влез' }).click()
  await expectOnClaimPage(slow.page)

  await slow.context.close()
  await fast.context.close()
  await hostContext.close()
})

test('„Ти ли си…?“ turns into „добави буква“ when another phone takes that seat first', async ({
  browser,
}) => {
  const stamp = Date.now()
  const lili = `Лили ${stamp}`

  const { context: hostContext, page: hostPage } =
    await openHostContext(browser)
  await newBillWithLines(hostPage, stamp)
  await addBillParticipants(hostPage, [lili])
  const joinUrl = await shareFromTable(hostPage)

  const typing = await openJoinPage(browser, joinUrl)
  await typeOwnName(typing.page, lili)
  await expect(typing.page.getByText(`Ти ли си ${lili}?`)).toBeVisible()

  const tapping = await openJoinPage(browser, joinUrl)
  await tapping.page.getByRole('button', { name: lili, exact: true }).click()
  await expectOnClaimPage(tapping.page)

  await expect(nameHint(typing.page)).toHaveText(
    `Мястото на ${lili} току-що беше заето на друг телефон. Ти си? Върни се там или помоли домакина. Друг човек? Добави буква: „${lili}\u00a0К.“`,
    { timeout: 15_000 },
  )
  await expect(
    typing.page.getByRole('textbox', { name: 'Твоето име' }),
  ).toHaveValue(`${lili} `)

  await typing.context.close()
  await tapping.context.close()
  await hostContext.close()
})

test('a seat stuck on another phone: the Host frees it and the person takes it on a new phone', async ({
  browser,
}) => {
  const stamp = Date.now()
  const dani = `Дани ${stamp}`

  const { context: hostContext, page: hostPage } =
    await openHostContext(browser)
  await newBillWithLines(hostPage, stamp)
  await addBillParticipants(hostPage, [dani])
  const joinUrl = await shareFromTable(hostPage)

  const oldPhone = await openJoinPage(browser, joinUrl)
  await oldPhone.page.getByRole('button', { name: dani, exact: true }).click()
  await expectOnClaimPage(oldPhone.page)

  // On a new phone the name is taken; the page says who can help.
  const newPhone = await openJoinPage(browser, joinUrl)
  await newPhone.page
    .getByRole('button', { name: new RegExp(`^${dani},`) })
    .click()
  await expect(newPhone.page.getByRole('status')).toContainText(
    'Върни се там или помоли домакина.',
  )

  // The Host holds the seat and frees it.
  await seeLines(hostPage)
  const seat = hostSeat(hostPage, dani).first()
  await expect(seat).toBeVisible({ timeout: 15_000 })
  const box = await seat.boundingBox()
  await hostPage.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  await hostPage.mouse.down()
  await hostPage.waitForTimeout(900)
  await hostPage.mouse.up()
  await hostPage.getByRole('button', { name: 'Освободи мястото' }).click()
  await hostPage
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Освободи' })
    .click()
  await expect(
    hostPage.getByRole('button', { name: 'Освободи мястото' }),
  ).toBeHidden({ timeout: 15_000 })

  // The new phone takes it; the old one hears why it left, above the names,
  // until it picks a seat; not asked to pick its old seat, which is taken.
  await newPhone.page
    .getByRole('button', { name: dani, exact: true })
    .click({ timeout: 15_000 })
  await expectOnClaimPage(newPhone.page)
  const freedNote = oldPhone.page
    .getByRole('status')
    .filter({ hasText: 'Домакинът освободи мястото ти за друг телефон.' })
  await expect(freedNote).toHaveText(
    'Домакинът освободи мястото ти за друг телефон.',
    { timeout: 60_000 },
  )
  await oldPhone.page.waitForTimeout(12_000)
  await expect(freedNote).toBeVisible()

  await oldPhone.context.close()
  await newPhone.context.close()
  await hostContext.close()
})
