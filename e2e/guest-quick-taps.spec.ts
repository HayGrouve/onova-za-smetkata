import {
  addBillItem,
  addBillParticipants,
  getJoinUrl,
} from './helpers/bill-editor'
import { claimGroup, expectOnClaimPage } from './helpers/guest'
import { expect, openHostContext, test } from './helpers/host-auth'

test('nothing moves under a tapping finger: each tap lands on what the Guest saw', async ({
  browser,
}) => {
  const ani = `Ани ${Date.now()}`
  const { context: hostContext, page: hostPage } =
    await openHostContext(browser)
  await hostPage.getByRole('button', { name: 'Нова сметка' }).click()
  await addBillParticipants(hostPage, [ani])
  for (const [name, quantity] of [
    ['Супа', 1],
    ['Бира', 6],
    ['Салата', 1],
    ['Торта', 1],
  ] as const) {
    await addBillItem(hostPage, { name, price: '2.00', quantity })
  }
  const joinUrl = await getJoinUrl(hostPage)

  // The smallest phone, and real touches at places, not at elements.
  const context = await browser.newContext({
    viewport: { width: 360, height: 640 },
    hasTouch: true,
    isMobile: true,
  })
  const page = await context.newPage()
  await page.goto(joinUrl)
  await page.getByRole('button', { name: ani, exact: true }).click()
  await expectOnClaimPage(page)

  const line = (name: string) =>
    claimGroup(page, name).getByRole('button', { name: /^Мое: / })
  const button = (name: string) => page.getByRole('button', { name })
  const placeOf = async (target: ReturnType<typeof line>) => {
    const box = (await target.boundingBox())!
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  const tap = async ({ x, y }: { x: number; y: number }) => {
    await page.touchscreen.tap(x, y)
    await page.waitForTimeout(150)
  }
  const mine = (name: string, count: number) =>
    expect(line(name)).toHaveAccessibleName(
      count > 0 ? new RegExp(`твои ${count}$`) : /свободни (\d+) от \1$/,
    )

  const places = [
    await placeOf(line('Бира')),
    await placeOf(line('Салата')),
    await placeOf(line('Торта')),
  ]
  for (const place of places) await tap(place)
  for (const name of ['Бира', 'Салата', 'Торта']) await mine(name, 1)
  await mine('Супа', 0)

  // Six in all on the same spot: every Unit, no more and no less.
  for (let more = 0; more < 5; more += 1) await tap(places[0])
  await mine('Бира', 6)

  // „Махни“ twice: the second finds nothing to give back.
  const giveBack = await placeOf(button('Махни: Бира'))
  await tap(giveBack)
  await tap(giveBack)
  await mine('Бира', 5)

  await tap(await placeOf(line('Супа')))
  await tap(await placeOf(button('Махни: Супа')))
  await mine('Супа', 0)

  await tap(await placeOf(line('Супа')))
  await tap(await placeOf(button('Бройки на Супа')))
  await expect(page.getByRole('region', { name: 'Супа' })).toBeVisible()
  await mine('Супа', 1)

  await context.close()
  await hostContext.close()
})
