// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { HOST_IDENTITY, setupConvex, startBill, uploadFile } from './test.setup'
import type { TestConvex } from './test.setup'
import {
  HOST_OCR_DAY_LIMIT_MESSAGE,
  OCR_DAY_LIMIT_MESSAGE,
  OCR_SCANS_PER_DAY,
  OCR_SCANS_PER_HOST_PER_DAY,
} from './lib/ocrStart'
import {
  RECEIPT_IMAGE_MAX_BYTES,
  RECEIPT_IMAGE_MESSAGES,
  RECEIPT_SCAN_MIN_BYTES,
} from '../shared/receipt-image'

const OTHER_HOST = { subject: 'user_other', name: 'Друг' }
const OCR_DAY_KEY = 'usage:all-hosts:ocr:2026-12-15'
const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS

type Host = ReturnType<TestConvex['withIdentity']>

beforeEach(() => {
  // The scheduled read must never reach Gemini from a test: without a key it
  // marks the scan failed straight away.
  vi.stubEnv('GEMINI_API_KEY', '')
  vi.useFakeTimers()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function storePhoto(t: TestConvex) {
  return await uploadFile(
    t,
    new Blob([new Uint8Array(RECEIPT_SCAN_MIN_BYTES)], {
      type: 'image/jpeg',
    }),
  )
}

async function photoExists(t: TestConvex, storageId: Id<'_storage'>) {
  return await t.run(
    async (ctx) => (await ctx.db.system.get('_storage', storageId)) !== null,
  )
}

/** Start a scan that must be accepted. */
async function startScan(host: Host, storageId: Id<'_storage'>) {
  const started = await host.mutation(api.quickScan.start, { storageId })
  if (!started.ok) throw new Error(started.message)
  return started.scanId
}

describe('quick bill scans', () => {
  it('requires a signed-in Host, isolates scans per Host, deletes photos on done/fail, and discards cleanly', async () => {
    const t = setupConvex()
    const host = t.withIdentity(HOST_IDENTITY)
    const other = t.withIdentity(OTHER_HOST)

    // Unauthenticated callers cannot start.
    await expect(
      t.mutation(api.quickScan.start, { storageId: await storePhoto(t) }),
    ).rejects.toThrow()

    // Privacy & done/discard flow.
    const storageId = await storePhoto(t)
    const scanId = await startScan(host, storageId)
    expect(await other.query(api.quickScan.get, { scanId })).toBeNull()
    expect(await t.query(api.quickScan.get, { scanId })).toBeNull()
    await other.mutation(api.quickScan.discard, { scanId })
    expect(await host.query(api.quickScan.get, { scanId })).not.toBeNull()
    expect(await photoExists(t, storageId)).toBe(true)

    await t.mutation(internal.quickScan.markDone, {
      scanId,
      extractedRestaurantName: 'Механа',
      extractedItems: [
        { name: 'Бира', unitPriceCents: 300, quantity: 2, confidence: 'high' },
      ],
      receiptTotalCents: 600,
    })
    expect(await host.query(api.quickScan.get, { scanId })).toMatchObject({
      status: 'done',
      restaurantName: 'Механа',
      items: [{ name: 'Бира', unitPriceCents: 300, quantity: 2 }],
      receiptTotalCents: 600,
    })
    expect(await photoExists(t, storageId)).toBe(false)

    await host.mutation(api.quickScan.discard, { scanId })
    expect(await host.query(api.quickScan.get, { scanId })).toBeNull()

    // Failed scheduled read deletes photo and surfaces errorMessage.
    const failPhoto = await storePhoto(t)
    const failScanId = await startScan(host, failPhoto)
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(
      await host.query(api.quickScan.get, { scanId: failScanId }),
    ).toMatchObject({
      status: 'failed',
      errorMessage: expect.any(String),
    })
    expect(await photoExists(t, failPhoto)).toBe(false)
  })

  it('rejects oversized/unsupported files (deleting them) and refuses reused, bill-owned, or stale uploads', async () => {
    const t = setupConvex()
    const host = t.withIdentity(HOST_IDENTITY)

    const huge = await uploadFile(
      t,
      new Blob([new Uint8Array(RECEIPT_IMAGE_MAX_BYTES + 1)], {
        type: 'image/jpeg',
      }),
    )
    expect(
      await host.mutation(api.quickScan.start, { storageId: huge }),
    ).toEqual({
      ok: false,
      message: RECEIPT_IMAGE_MESSAGES.tooLarge,
      quota: false,
    })
    expect(await photoExists(t, huge)).toBe(false)

    const noType = await uploadFile(
      t,
      new Blob([new Uint8Array(RECEIPT_SCAN_MIN_BYTES)]),
    )
    expect(
      await host.mutation(api.quickScan.start, { storageId: noType }),
    ).toEqual({
      ok: false,
      message: RECEIPT_IMAGE_MESSAGES.unsupported,
      quota: false,
    })
    expect(await photoExists(t, noType)).toBe(false)

    // Reusing an upload already claimed by quickScan rejects.
    const once = await storePhoto(t)
    await startScan(host, once)
    await expect(
      host.mutation(api.quickScan.start, { storageId: once }),
    ).rejects.toThrow()

    // A bill's receipt photo is refused without deleting it.
    const billId = await host.mutation(api.bills.create, {})
    const billReceipt = await storePhoto(t)
    await host.mutation(api.billReceipts.addReceipt, {
      billId,
      storageId: billReceipt,
    })
    await expect(
      host.mutation(api.quickScan.start, { storageId: billReceipt }),
    ).rejects.toThrow()
    expect(await photoExists(t, billReceipt)).toBe(true)

    // An upload older than the freshness window is refused without deleting it.
    const old = await storePhoto(t)
    vi.setSystemTime(Date.now() + 11 * MINUTE_MS)
    await expect(
      host.mutation(api.quickScan.start, { storageId: old }),
    ).rejects.toThrow()
    expect(await photoExists(t, old)).toBe(true)
  })

  it('counts against monthly OCR quota without consuming bill quota, and shares the hourly cap with bill scans', async () => {
    // 1. Free monthly OCR quota (5 scans) does not consume Free bills (5 bills).
    vi.stubEnv('BILLING_ENABLED', 'true')
    const tQuota = setupConvex()
    const quotaHost = tQuota.withIdentity(HOST_IDENTITY)
    for (let index = 0; index < 5; index++) {
      await startScan(quotaHost, await storePhoto(tQuota))
      await tQuota.finishAllScheduledFunctions(vi.runAllTimers)
    }
    await expect(
      quotaHost.mutation(api.quickScan.generateUploadUrl, {}),
    ).rejects.toMatchObject({ data: { code: 'QUOTA_OCR' } })
    const refusedQuotaPhoto = await storePhoto(tQuota)
    expect(
      await quotaHost.mutation(api.quickScan.start, {
        storageId: refusedQuotaPhoto,
      }),
    ).toMatchObject({ ok: false, quota: true })
    expect(await photoExists(tQuota, refusedQuotaPhoto)).toBe(false)
    for (let index = 0; index < 5; index++) {
      await startBill(quotaHost)
    }

    // 2. Hourly cap (20) is shared with bill receipt scans and deletes refused uploads.
    vi.stubEnv('BILLING_ENABLED', '')
    const tHour = setupConvex()
    const hourHost = tHour.withIdentity(HOST_IDENTITY)
    let started = 0
    let refused: Id<'_storage'> | null = null
    for (let index = 0; index < 25 && !refused; index++) {
      const storageId = await storePhoto(tHour)
      const result = await hourHost.mutation(api.quickScan.start, { storageId })
      if (result.ok) started++
      else refused = storageId
    }
    expect(started).toBe(20)
    expect(refused && (await photoExists(tHour, refused))).toBe(false)

    const billId = await hourHost.mutation(api.bills.create, {})
    const receiptId = await hourHost.mutation(api.billReceipts.addReceipt, {
      billId,
      storageId: await storePhoto(tHour),
    })
    await expect(
      hourHost.mutation(api.receiptScan.startScan, { billId, receiptId }),
    ).rejects.toThrow()
  })

  it('enforces per-Host daily limit across account deletion and global daily cap across all Hosts until next day', async () => {
    // 1. Per-Host daily cap persists after Изтрий данните, isolates other Hosts, resets next day.
    vi.setSystemTime(Date.UTC(2026, 11, 15, 1))
    const t1 = setupConvex()
    const host1 = t1.withIdentity(HOST_IDENTITY)
    for (let index = 0; index < OCR_SCANS_PER_HOST_PER_DAY; index++) {
      if (index % 20 === 0) vi.setSystemTime(Date.now() + 61 * MINUTE_MS)
      await startScan(host1, await storePhoto(t1))
    }
    vi.setSystemTime(Date.now() + 61 * MINUTE_MS)
    const hostRefusal = {
      ok: false,
      message: HOST_OCR_DAY_LIMIT_MESSAGE,
      quota: false,
    }
    const tryScan1 = async (who: Host) =>
      await who.mutation(api.quickScan.start, {
        storageId: await storePhoto(t1),
      })
    expect(await tryScan1(host1)).toEqual(hostRefusal)
    await host1.mutation(api.accountDeletion.deleteMyData, {})
    await host1.mutation(api.users.ensureCurrent, {})
    expect(await tryScan1(host1)).toEqual(hostRefusal)
    expect(await tryScan1(t1.withIdentity(OTHER_HOST))).toMatchObject({
      ok: true,
    })
    vi.setSystemTime(Date.UTC(2026, 11, 16, 1))
    expect(await tryScan1(host1)).toMatchObject({ ok: true })

    // 2. Global daily cap blocks quickScan and bill scans, survives same-day cleanup, resets next day.
    vi.setSystemTime(Date.UTC(2026, 11, 15, 12))
    const t2 = setupConvex()
    const host2 = t2.withIdentity(HOST_IDENTITY)
    const other2 = t2.withIdentity(OTHER_HOST)
    await startScan(host2, await storePhoto(t2))
    const dayCounter = await t2.run((ctx) =>
      ctx.db
        .query('rateLimitBuckets')
        .withIndex('by_key', (q) => q.eq('key', OCR_DAY_KEY))
        .unique(),
    )
    expect(dayCounter?.count).toBe(1)
    await t2.run((ctx) =>
      ctx.db.patch(dayCounter!._id, { count: OCR_SCANS_PER_DAY - 1 }),
    )
    await startScan(other2, await storePhoto(t2))

    const refused = await storePhoto(t2)
    expect(
      await host2.mutation(api.quickScan.start, { storageId: refused }),
    ).toEqual({ ok: false, message: OCR_DAY_LIMIT_MESSAGE, quota: false })
    expect(await photoExists(t2, refused)).toBe(false)

    const billId = await other2.mutation(api.bills.create, {})
    const receiptId = await other2.mutation(api.billReceipts.addReceipt, {
      billId,
      storageId: await storePhoto(t2),
    })
    await expect(
      other2.mutation(api.receiptScan.startScan, { billId, receiptId }),
    ).rejects.toThrow(OCR_DAY_LIMIT_MESSAGE)

    vi.setSystemTime(Date.UTC(2026, 11, 15, 23, 30))
    await t2.mutation(internal.cleanup.run, {})
    expect(
      await host2.mutation(api.quickScan.start, {
        storageId: await storePhoto(t2),
      }),
    ).toMatchObject({ ok: false })

    vi.setSystemTime(Date.UTC(2026, 11, 16, 0, 1))
    await startScan(host2, await storePhoto(t2))
  })

  it('sweeps abandoned quick scans and their photos after a day, even if a photo is already missing', async () => {
    const t = setupConvex()
    const host = t.withIdentity(HOST_IDENTITY)
    const storageId = await storePhoto(t)
    const scanId = await startScan(host, storageId)
    const gone = await storePhoto(t)
    await startScan(host, gone)
    await t.run((ctx) => ctx.storage.delete(gone))

    vi.setSystemTime(Date.now() + DAY_MS + 1)
    const result = await t.mutation(internal.cleanup.run, {})

    expect(result.purgedQuickScans).toBe(2)
    expect(await host.query(api.quickScan.get, { scanId })).toBeNull()
    expect(await photoExists(t, storageId)).toBe(false)
  })
})
