// @vitest-environment edge-runtime
import { describe, expect, it, vi } from 'vitest'
import { movedContentKey } from '../shared/quick-bill-from-bill'
import { api } from './_generated/api'
import { hostCounterKey } from './lib/hostCounters'
import {
  HOST_IDENTITY,
  joinAsGuest,
  seedBill,
  setBillStatus,
  setupConvex,
  uploadFile,
} from './test.setup'
import type { SeededBill, TestConvex } from './test.setup'

async function contentOf(bill: SeededBill) {
  const { billId, host } = bill
  return movedContentKey({
    ...(await host.query(api.bills.get, { billId })),
    receipts: await host.query(api.billReceipts.listReceipts, { billId }),
  })
}

async function addPhoto(t: TestConvex, bill: SeededBill) {
  const storageId = await uploadFile(
    t,
    new Blob([new Uint8Array(4096)], { type: 'image/jpeg' }),
  )
  await bill.host.mutation(api.billReceipts.addReceipt, {
    billId: bill.billId,
    storageId,
  })
  return storageId
}

/** Refused, for that reason, and the draft is still there. */
async function expectStays(
  t: TestConvex,
  bill: SeededBill,
  reason: 'joined' | 'changed',
  content?: string,
) {
  expect(
    await bill.host.mutation(api.moveToPhone.finish, {
      billId: bill.billId,
      content: content ?? (await contentOf(bill)),
    }),
  ).toEqual({ ok: false, reason })
  expect(await stillThere(t, bill)).toBe(true)
}

const mayMove = (bill: SeededBill) =>
  bill.host.query(api.moveToPhone.possible, { billId: bill.billId })

async function billsThisMonth(t: TestConvex) {
  const rows = await t.run((ctx) => ctx.db.query('rateLimitBuckets').collect())
  const prefix = hostCounterKey.usage(
    { clerkSubject: HOST_IDENTITY.subject },
    'bills',
    '',
  )
  return rows
    .filter((row) => row.key.startsWith(prefix))
    .map((row) => row.count)
}

const stillThere = (t: TestConvex, bill: SeededBill) =>
  t.run(async (ctx) => (await ctx.db.get(bill.billId)) !== null)

describe('moveToPhone', () => {
  it('deletes the draft with its photo and gives the month’s bill back, once', async () => {
    const t = setupConvex()
    const other = await seedBill(t)
    const bill = await seedBill(t, { tipCents: 100 })
    const storageId = await addPhoto(t, bill)
    expect(await billsThisMonth(t)).toEqual([2])
    const args = { billId: bill.billId, content: await contentOf(bill) }

    expect(await bill.host.mutation(api.moveToPhone.finish, args)).toEqual({
      ok: true,
    })
    // The phone never heard the answer and asks again.
    expect(await bill.host.mutation(api.moveToPhone.finish, args)).toEqual({
      ok: true,
    })
    expect(await stillThere(t, bill)).toBe(false)
    expect(await stillThere(t, other)).toBe(true)
    expect(await billsThisMonth(t)).toEqual([1])
    expect(
      await t.run((ctx) => ctx.db.system.get('_storage', storageId)),
    ).toBeNull()
  })

  it('keeps a draft a phone joined, however it did, once that phone is long gone', async () => {
    const t = setupConvex()
    const newcomer = (bill: SeededBill, sessionToken: string) =>
      t.mutation(api.guestSessions.joinAsNew, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        name: 'Гост',
        sessionToken,
      })
    const joins: Array<(bill: SeededBill) => Promise<unknown>> = [
      (bill) => joinAsGuest(t, bill, bill.seats['Ани']),
      (bill) => newcomer(bill, `session-${crypto.randomUUID()}`),
      // Back on the seat it made, on a bill joined before the mark existed.
      async (bill) => {
        const token = `session-${crypto.randomUUID()}`
        await newcomer(bill, token)
        await t.run((ctx) =>
          ctx.db.patch(bill.billId, { joinedFromLink: undefined }),
        )
        await newcomer(bill, token)
      },
    ]
    for (const join of joins) {
      const bill = await seedBill(t)
      expect(await mayMove(bill)).toBe(true)
      await join(bill)
      // As after the sweep, and with no trace on the seats themselves.
      await t.run(async (ctx) => {
        for (const session of await ctx.db.query('guestSessions').collect()) {
          await ctx.db.delete(session._id)
        }
        for (const seat of await ctx.db.query('participants').collect()) {
          await ctx.db.patch(seat._id, { addedByGuest: undefined })
        }
      })
      expect(await mayMove(bill)).toBe(false)
      await expectStays(t, bill, 'joined')
    }
  })

  it('keeps a draft where somebody but the Host holds a Unit or money is written down', async () => {
    const t = setupConvex()
    const held = await seedBill(t)
    await held.host.mutation(api.assignments.takeUnit, {
      itemIds: [held.itemIds[0]],
      participantId: held.hostSeat,
    })
    expect(await mayMove(held)).toBe(true)
    await held.host.mutation(api.assignments.takeUnit, {
      itemIds: [held.itemIds[0]],
      participantId: held.seats['Ани'],
    })

    const paid = await seedBill(t)
    await t.run((ctx) =>
      ctx.db.insert('payments', {
        billId: paid.billId,
        participantId: paid.seats['Ани'],
        amountCents: 300,
        paidAt: Date.now(),
      }),
    )
    for (const bill of [held, paid]) {
      expect(await mayMove(bill)).toBe(false)
      await expectStays(t, bill, 'joined')
    }
  })

  it('keeps a draft closed or changed meanwhile, a photo added included, and another Host’s', async () => {
    const t = setupConvex()
    const closed = await seedBill(t)
    await setBillStatus(t, closed.billId, 'final')
    expect(await mayMove(closed)).toBe(false)
    await expectStays(t, closed, 'changed')

    const photographed = await seedBill(t)
    const before = await contentOf(photographed)
    await addPhoto(t, photographed)
    await expectStays(t, photographed, 'changed', before)

    const changed = await seedBill(t)
    const content = await contentOf(changed)
    await changed.host.mutation(api.items.add, {
      billId: changed.billId,
      name: 'Вода',
      unitPriceCents: 150,
      quantity: 1,
    })
    expect(await mayMove(changed)).toBe(true)
    await expectStays(t, changed, 'changed', content)
    await expect(
      t
        .withIdentity({ subject: 'user_stranger' })
        .mutation(api.moveToPhone.finish, { billId: changed.billId, content }),
    ).rejects.toThrow()
    expect(await stillThere(t, changed)).toBe(true)
  })
})

describe('startLimits', () => {
  it('names the used-up monthly quota and hourly windows a start would be refused at', async () => {
    vi.stubEnv('BILLING_ENABLED', 'true')
    vi.stubEnv('DEV_MODE', '')
    try {
      const t = setupConvex()
      const host = t.withIdentity(HOST_IDENTITY)
      const limits = () => host.query(api.startLimits.get, {})
      expect(await t.query(api.startLimits.get, {})).toEqual({
        bill: [],
        scan: [],
      })
      for (let i = 0; i < 4; i++) await seedBill(t)
      const fifth = await host.mutation(api.bills.create, {})
      // Five used, but the last one is still empty: it is opened again.
      expect(await limits()).toEqual({ bill: [], scan: [] })
      await host.mutation(api.bills.update, {
        billId: fifth,
        restaurantName: 'Пета',
      })
      expect((await limits()).bill).toMatchObject([{ quota: 'QUOTA_BILLS' }])
      await expect(host.mutation(api.bills.create, {})).rejects.toMatchObject({
        data: { code: 'QUOTA_BILLS' },
      })

      const windowStart = Date.now()
      await t.run((ctx) =>
        ctx.db.insert('rateLimitBuckets', {
          key: hostCounterKey.ocr({ clerkSubject: HOST_IDENTITY.subject }),
          windowStart,
          count: 20,
        }),
      )
      expect((await limits()).scan).toMatchObject([
        { quota: null, until: windowStart + 3_600_000 },
      ])
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
