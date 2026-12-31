// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { GUEST_FLOW_MESSAGES } from '../shared/guest-flow-messages'
import {
  RECEIPT_IMAGE_MAX_BYTES,
  RECEIPT_IMAGE_MESSAGES,
  RECEIPT_SCAN_MIN_BYTES,
} from '../shared/receipt-image'
import {
  BILL_RECEIPT_MESSAGES,
  MAX_RECEIPTS_PER_BILL,
} from '../shared/bill-receipts'
import { seedBill, setBillStatus, setupConvex, uploadFile } from './test.setup'
import type { TestConvex } from './test.setup'

const STRANGER = { subject: 'user_stranger' }
const MINUTE_MS = 60 * 1000

beforeEach(() => {
  // A scheduled OCR action must never reach Gemini from a test.
  vi.stubEnv('GEMINI_API_KEY', '')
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

async function receiptRows(t: TestConvex, billId: Id<'bills'>) {
  return await t.run((ctx) =>
    ctx.db
      .query('billReceipts')
      .withIndex('by_billId', (q) => q.eq('billId', billId))
      .collect(),
  )
}

describe('bill receipt photos', () => {
  it(`attaches photos oldest-first with URLs up to ${MAX_RECEIPTS_PER_BILL} and rejects extras`, async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const first = await storePhoto(t)
    const second = await storePhoto(t)

    const firstId = await bill.host.mutation(api.billReceipts.addReceipt, {
      billId: bill.billId,
      storageId: first,
    })
    const secondId = await bill.host.mutation(api.billReceipts.addReceipt, {
      billId: bill.billId,
      storageId: second,
    })

    const listed = await bill.host.query(api.billReceipts.listReceipts, {
      billId: bill.billId,
    })
    expect(listed.map((receipt) => receipt._id)).toEqual([firstId, secondId])
    expect(listed.map((receipt) => receipt.url)).toEqual([
      await t.run((ctx) => ctx.storage.getUrl(first)),
      await t.run((ctx) => ctx.storage.getUrl(second)),
    ])
    expect(listed[0]).not.toHaveProperty('importedAt')

    for (let index = 2; index < MAX_RECEIPTS_PER_BILL; index++) {
      await bill.host.mutation(api.billReceipts.addReceipt, {
        billId: bill.billId,
        storageId: await storePhoto(t),
      })
    }
    await expect(
      bill.host.mutation(api.billReceipts.addReceipt, {
        billId: bill.billId,
        storageId: await storePhoto(t),
      }),
    ).rejects.toThrow(BILL_RECEIPT_MESSAGES.tooMany)
    expect(await receiptRows(t, bill.billId)).toHaveLength(
      MAX_RECEIPTS_PER_BILL,
    )
  })

  it('restricts add, list, and remove to the Host of a draft bill', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const stranger = t.withIdentity(STRANGER)
    const receiptId = await bill.host.mutation(api.billReceipts.addReceipt, {
      billId: bill.billId,
      storageId: await storePhoto(t),
    })

    await expect(
      stranger.mutation(api.billReceipts.addReceipt, {
        billId: bill.billId,
        storageId: await storePhoto(t),
      }),
    ).rejects.toThrow()
    await expect(
      stranger.query(api.billReceipts.listReceipts, { billId: bill.billId }),
    ).rejects.toThrow()
    await expect(
      stranger.mutation(api.billReceipts.removeReceipt, { receiptId }),
    ).rejects.toThrow()

    await setBillStatus(t, bill.billId, 'final')
    await expect(
      bill.host.mutation(api.billReceipts.addReceipt, {
        billId: bill.billId,
        storageId: await storePhoto(t),
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.billFinalNoEdit)
    await expect(
      bill.host.mutation(api.billReceipts.removeReceipt, { receiptId }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.billFinalNoEdit)

    expect(await receiptRows(t, bill.billId)).toHaveLength(1)
  })

  it('rejects oversized, unsupported, stale, deleted, or already-claimed uploads', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const bill = await seedBill(t)

    // Oversized file and non-image MIME types.
    const huge = await uploadFile(
      t,
      new Blob([new Uint8Array(RECEIPT_IMAGE_MAX_BYTES + 1)], {
        type: 'image/jpeg',
      }),
    )
    await expect(
      bill.host.mutation(api.billReceipts.addReceipt, {
        billId: bill.billId,
        storageId: huge,
      }),
    ).rejects.toThrow(RECEIPT_IMAGE_MESSAGES.tooLarge)

    for (const type of ['application/pdf', '']) {
      const bad = await uploadFile(
        t,
        new Blob([new Uint8Array(RECEIPT_SCAN_MIN_BYTES)], { type }),
      )
      await expect(
        bill.host.mutation(api.billReceipts.addReceipt, {
          billId: bill.billId,
          storageId: bad,
        }),
      ).rejects.toThrow(RECEIPT_IMAGE_MESSAGES.unsupported)
    }

    // Active quickScan photo or deleted storage object.
    const reading = await storePhoto(t)
    expect(
      (await bill.host.mutation(api.quickScan.start, { storageId: reading }))
        .ok,
    ).toBe(true)
    await expect(
      bill.host.mutation(api.billReceipts.addReceipt, {
        billId: bill.billId,
        storageId: reading,
      }),
    ).rejects.toThrow()

    const gone = await storePhoto(t)
    await t.run((ctx) => ctx.storage.delete(gone))
    await expect(
      bill.host.mutation(api.billReceipts.addReceipt, {
        billId: bill.billId,
        storageId: gone,
      }),
    ).rejects.toThrow()
    expect(await receiptRows(t, bill.billId)).toEqual([])

    // Photo already owned by another bill, and an upload older than the freshness window.
    const owned = await storePhoto(t)
    await bill.host.mutation(api.billReceipts.addReceipt, {
      billId: bill.billId,
      storageId: owned,
    })
    const strangersBill = await seedBill(t, { hostIdentity: STRANGER })
    await expect(
      strangersBill.host.mutation(api.billReceipts.addReceipt, {
        billId: strangersBill.billId,
        storageId: owned,
      }),
    ).rejects.toThrow()

    const old = await storePhoto(t)
    vi.setSystemTime(Date.now() + 11 * MINUTE_MS)
    await expect(
      bill.host.mutation(api.billReceipts.addReceipt, {
        billId: bill.billId,
        storageId: old,
      }),
    ).rejects.toThrow()

    expect(await receiptRows(t, strangersBill.billId)).toEqual([])
    expect(
      (await receiptRows(t, bill.billId)).map((row) => row.storageId),
    ).toEqual([owned])
  })

  it('removes the photo and its scans (including in-flight), detaches imported lines, and is idempotent', async () => {
    vi.useFakeTimers()
    const t = setupConvex()
    const bill = await seedBill(t, { items: [] })
    const photo = await storePhoto(t)
    const receiptId = await bill.host.mutation(api.billReceipts.addReceipt, {
      billId: bill.billId,
      storageId: photo,
    })
    const scanId = await t.run((ctx) =>
      ctx.db.insert('receiptScans', {
        billId: bill.billId,
        receiptId,
        storageId: photo,
        status: 'done',
        extractedItems: [
          {
            name: 'Хляб',
            unitPriceCents: 200,
            quantity: 1,
            confidence: 'high',
          },
        ],
        createdAt: Date.now(),
      }),
    )
    await bill.host.mutation(api.receiptScan.importScannedItems, {
      scanId,
      mode: 'add',
      selectedIndexes: [0],
      updateRestaurantName: false,
    })
    // A second unimported scan on the same receipt.
    await t.run((ctx) =>
      ctx.db.insert('receiptScans', {
        billId: bill.billId,
        receiptId,
        storageId: photo,
        status: 'done',
        createdAt: Date.now(),
      }),
    )

    await bill.host.mutation(api.billReceipts.removeReceipt, { receiptId })
    expect(await receiptRows(t, bill.billId)).toEqual([])
    expect(await photoExists(t, photo)).toBe(false)
    expect(
      await bill.host.query(api.receiptScan.getLatestScan, {
        billId: bill.billId,
      }),
    ).toBeNull()
    const { items } = await bill.host.query(api.bills.get, {
      billId: bill.billId,
    })
    expect(items.map((item) => item.name)).toEqual(['Хляб'])
    expect(items[0]).not.toHaveProperty('receiptId')
    await expect(
      bill.host.mutation(api.billReceipts.removeReceipt, { receiptId }),
    ).resolves.toBeNull()

    // Removing a receipt while a scan is in flight leaves nothing for the action to write to.
    const inflightReceipt = await bill.host.mutation(
      api.billReceipts.addReceipt,
      { billId: bill.billId, storageId: await storePhoto(t) },
    )
    await bill.host.mutation(api.receiptScan.startScan, {
      billId: bill.billId,
      receiptId: inflightReceipt,
    })
    await bill.host.mutation(api.billReceipts.removeReceipt, {
      receiptId: inflightReceipt,
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(
      await t.run((ctx) => ctx.db.query('receiptScans').collect()),
    ).toEqual([])
  })

  it('deleting a bill removes all its receipt photos and never touches another bill’s photos', async () => {
    const t = setupConvex()
    const owner = await seedBill(t)
    const photos = [await storePhoto(t), await storePhoto(t)]
    for (const storageId of photos) {
      await owner.host.mutation(api.billReceipts.addReceipt, {
        billId: owner.billId,
        storageId,
      })
    }

    const stranger = await seedBill(t, { hostIdentity: STRANGER })
    await expect(
      stranger.host.mutation(api.billReceipts.addReceipt, {
        billId: stranger.billId,
        storageId: photos[0],
      }),
    ).rejects.toThrow()
    await stranger.host.mutation(api.bills.remove, { billId: stranger.billId })
    expect(
      (await receiptRows(t, owner.billId)).map((row) => row.storageId),
    ).toEqual(photos)
    expect(await photoExists(t, photos[0])).toBe(true)

    await owner.host.mutation(api.bills.remove, { billId: owner.billId })
    expect(await receiptRows(t, owner.billId)).toEqual([])
    for (const storageId of photos) {
      expect(await photoExists(t, storageId)).toBe(false)
    }
  })
})
