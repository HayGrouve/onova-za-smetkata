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
  const data = await bill.host.query(api.bills.get, { billId: bill.billId })
  return movedContentKey(data)
}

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
    const storageId = await uploadFile(
      t,
      new Blob([new Uint8Array(4096)], { type: 'image/jpeg' }),
    )
    await bill.host.mutation(api.billReceipts.addReceipt, {
      billId: bill.billId,
      storageId,
    })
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

  it('keeps a draft someone joined, with money on it, closed or changed meanwhile, and another Host’s', async () => {
    const t = setupConvex()

    const joined = await seedBill(t)
    await joinAsGuest(t, joined, joined.seats['Ани'])

    const paid = await seedBill(t)
    await paid.host.mutation(api.assignments.takeUnit, {
      itemIds: [paid.itemIds[0]],
      participantId: paid.seats['Ани'],
    })
    await t.run((ctx) =>
      ctx.db.insert('payments', {
        billId: paid.billId,
        participantId: paid.seats['Ани'],
        amountCents: 300,
        paidAt: Date.now(),
      }),
    )
    const closed = await seedBill(t)
    await setBillStatus(t, closed.billId, 'final')

    for (const bill of [joined, paid, closed]) {
      expect(
        await bill.host.query(api.moveToPhone.possible, {
          billId: bill.billId,
        }),
      ).toBe(false)
      expect(
        await bill.host.mutation(api.moveToPhone.finish, {
          billId: bill.billId,
          content: await contentOf(bill),
        }),
      ).toEqual({ ok: false, reason: 'joined' })
      expect(await stillThere(t, bill)).toBe(true)
    }

    const changed = await seedBill(t)
    const content = await contentOf(changed)
    await changed.host.mutation(api.items.add, {
      billId: changed.billId,
      name: 'Вода',
      unitPriceCents: 150,
      quantity: 1,
    })
    const args = { billId: changed.billId, content }
    expect(
      await changed.host.query(api.moveToPhone.possible, {
        billId: changed.billId,
      }),
    ).toBe(true)
    expect(await changed.host.mutation(api.moveToPhone.finish, args)).toEqual({
      ok: false,
      reason: 'changed',
    })
    await expect(
      t
        .withIdentity({ subject: 'user_stranger' })
        .mutation(api.moveToPhone.finish, args),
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
