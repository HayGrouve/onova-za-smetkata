// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BILL_ITEMS_MAX } from '../shared/validation/constants'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import {
  HOST_IDENTITY,
  hostTakesUnits,
  seedBill,
  setBillStatus,
  setupConvex,
  unitMembers,
  uploadFile,
} from './test.setup'
import { BILL_RECEIPT_MESSAGES } from '../shared/bill-receipts'
import {
  RECEIPT_IMAGE_MAX_BYTES,
  RECEIPT_IMAGE_MESSAGES,
  RECEIPT_SCAN_MIN_BYTES,
} from '../shared/receipt-image'
import type { TestConvex } from './test.setup'
import { SCAN_IN_FLIGHT_MS } from './receiptScan'
import { GEMINI_TIMEOUT_MS } from './lib/geminiReceipt'

beforeEach(() => {
  // The scheduled OCR action must never reach Gemini from a test: without a
  // key it marks the scan failed straight away.
  vi.stubEnv('GEMINI_API_KEY', '')
  vi.useFakeTimers()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/**
 * The OCR actions due now run to the end, as they do in seconds for real;
 * each read's stale timeout (`SCAN_IN_FLIGHT_MS` later) stays scheduled.
 */
async function finishReads(t: TestConvex) {
  vi.advanceTimersByTime(0)
  await t.finishInProgressScheduledFunctions()
}

/** A stored photo big enough to be worth reading. */
function receiptPhoto() {
  return new Blob([new Uint8Array(RECEIPT_SCAN_MIN_BYTES)], {
    type: 'image/jpeg',
  })
}

async function storeReceipt(t: TestConvex) {
  return await uploadFile(t, receiptPhoto())
}

/** A finished scan with read lines, as the OCR action would leave it. */
async function insertDoneScan(
  t: TestConvex,
  billId: Id<'bills'>,
  storageId: Id<'_storage'>,
  options: {
    receiptId?: Id<'billReceipts'>
    names?: string[]
    receiptTotalCents?: number
  } = {},
) {
  const { receiptId, names = ['Шопска', 'Бира'], receiptTotalCents } = options
  return await t.run((ctx) =>
    ctx.db.insert('receiptScans', {
      billId,
      ...(receiptId ? { receiptId } : {}),
      storageId,
      status: 'done',
      extractedItems: names.map((name) => ({
        name,
        unitPriceCents: 400,
        quantity: 2,
        confidence: 'high' as const,
      })),
      ...(receiptTotalCents !== undefined ? { receiptTotalCents } : {}),
      itemsTotalCents: names.length * 800,
      totalsMismatch: false,
      createdAt: Date.now(),
    }),
  )
}

/** Attach a fresh photo to the bill as one more receipt. */
async function addReceipt(
  t: TestConvex,
  bill: { host: ReturnType<TestConvex['withIdentity']>; billId: Id<'bills'> },
) {
  const storageId = await storeReceipt(t)
  const receiptId = await bill.host.mutation(api.billReceipts.addReceipt, {
    billId: bill.billId,
    storageId,
  })
  return { receiptId, storageId }
}

/** Scan a receipt and import every line it read, as the review sheet does. */
async function importReceipt(
  t: TestConvex,
  bill: { host: ReturnType<TestConvex['withIdentity']>; billId: Id<'bills'> },
  receipt: { receiptId: Id<'billReceipts'>; storageId: Id<'_storage'> },
  mode: 'add' | 'replace' | 'replaceReceipt',
  names: string[],
  receiptTotalCents?: number,
) {
  const scanId = await insertDoneScan(t, bill.billId, receipt.storageId, {
    receiptId: receipt.receiptId,
    names,
    receiptTotalCents,
  })
  return await bill.host.mutation(api.receiptScan.importScannedItems, {
    scanId,
    mode,
    selectedIndexes: names.map((_, index) => index),
    updateRestaurantName: false,
  })
}

async function linesOf(bill: {
  host: ReturnType<TestConvex['withIdentity']>
  billId: Id<'bills'>
}) {
  const { items } = await bill.host.query(api.bills.get, {
    billId: bill.billId,
  })
  return [...items].sort((a, b) => a.sortOrder - b.sortOrder)
}

async function receiptState(
  bill: { host: ReturnType<TestConvex['withIdentity']>; billId: Id<'bills'> },
  receiptId: Id<'billReceipts'>,
) {
  const receipts = await bill.host.query(api.billReceipts.listReceipts, {
    billId: bill.billId,
  })
  return receipts.find((r) => r._id === receiptId)
}

async function waitingOf(bill: {
  host: ReturnType<TestConvex['withIdentity']>
  billId: Id<'bills'>
}) {
  const receipts = await bill.host.query(api.billReceipts.listReceipts, {
    billId: bill.billId,
  })
  return receipts.map((receipt) => receipt.waitingScanId ?? null)
}

describe('receipt scans', () => {
  it('enforces the hourly per-Host scan cap across bills', async () => {
    const t = setupConvex()
    const host = t.withIdentity(HOST_IDENTITY)

    let started = 0
    let refused = 0
    for (let index = 0; index < 4; index++) {
      const billId = await host.mutation(api.bills.create, {})
      const { receiptId } = await addReceipt(t, { host, billId })
      for (let scan = 0; scan < 8; scan++) {
        try {
          await host.mutation(api.receiptScan.startScan, { billId, receiptId })
          started++
          await finishReads(t)
        } catch {
          refused++
        }
      }
    }

    expect(started).toBe(20)
    expect(refused).toBe(12)
  })

  it('blocks concurrent scans, times out dead actions, leaves completed ones alone, and ignores late results', async () => {
    const setupStuck = async () => {
      const t = setupConvex()
      const bill = await seedBill(t)
      const first = await addReceipt(t, bill)
      const second = await addReceipt(t, bill)
      const scanId = await bill.host.mutation(api.receiptScan.startScan, {
        billId: bill.billId,
        receiptId: first.receiptId,
      })
      const jobs = await t.run((ctx) =>
        ctx.db.system.query('_scheduled_functions').collect(),
      )
      const runScan = jobs.find((job) => job.name.includes('runScan'))
      await t.run((ctx) => ctx.scheduler.cancel(runScan!._id))
      await t.run((ctx) => ctx.db.patch(scanId, { status: 'processing' }))
      const read = (receiptId: Id<'billReceipts'>) =>
        bill.host.mutation(api.receiptScan.startScan, {
          billId: bill.billId,
          receiptId,
        })
      const pastWindow = async () => {
        vi.advanceTimersByTime(SCAN_IN_FLIGHT_MS)
        await t.finishInProgressScheduledFunctions()
      }
      return { t, scanId, first, second, read, pastWindow }
    }

    // In-flight lock blocks same & other receipts; timeout fails dead action,
    // lifts the hold, and rejects late markDone results.
    const stuck = await setupStuck()
    await expect(stuck.read(stuck.first.receiptId)).rejects.toThrow(
      'Бележката вече се разпознава.',
    )
    await expect(stuck.read(stuck.second.receiptId)).rejects.toThrow(
      'Бележката вече се разпознава.',
    )
    await stuck.pastWindow()
    expect(await stuck.t.run((ctx) => ctx.db.get(stuck.scanId))).toMatchObject({
      status: 'failed',
      errorMessage: RECEIPT_IMAGE_MESSAGES.scanFailed,
    })
    await stuck.t.mutation(internal.receiptScan.markDone, {
      scanId: stuck.scanId,
      extractedItems: [
        {
          name: 'Шопска',
          unitPriceCents: 700,
          quantity: 1,
          confidence: 'high',
        },
      ],
      itemsTotalCents: 700,
      totalsMismatch: false,
    })
    expect(await stuck.t.run((ctx) => ctx.db.get(stuck.scanId))).toMatchObject({
      status: 'failed',
    })
    await expect(stuck.read(stuck.second.receiptId)).resolves.toBeDefined()

    // A read that finished in time is left untouched when the stale timer fires.
    const doneInTime = await setupStuck()
    await doneInTime.t.run((ctx) =>
      ctx.db.patch(doneInTime.scanId, { status: 'done' }),
    )
    await doneInTime.pastWindow()
    expect(
      await doneInTime.t.run((ctx) => ctx.db.get(doneInTime.scanId)),
    ).toMatchObject({ status: 'done' })
  })

  it('past the stale window, holds other photos, allows re-reading the same photo, and fails at 2x window', async () => {
    const setupSlow = async () => {
      const t = setupConvex()
      const bill = await seedBill(t)
      const first = await addReceipt(t, bill)
      const second = await addReceipt(t, bill)
      const slow = await t.run((ctx) =>
        ctx.db.insert('receiptScans', {
          billId: bill.billId,
          receiptId: first.receiptId,
          storageId: first.storageId,
          status: 'processing',
          createdAt: Date.now(),
        }),
      )
      vi.advanceTimersByTime(SCAN_IN_FLIGHT_MS + 60_000)
      const read = (receiptId: Id<'billReceipts'>) =>
        bill.host.mutation(api.receiptScan.startScan, {
          billId: bill.billId,
          receiptId,
        })
      return { t, first, second, slow, read }
    }

    // Still holds another photo, but may be replaced by a read of its own photo.
    const a = await setupSlow()
    await expect(a.read(a.second.receiptId)).rejects.toThrow(
      'Бележката вече се разпознава.',
    )
    expect(await a.t.run((ctx) => ctx.db.get(a.slow))).not.toBeNull()
    await a.read(a.first.receiptId)
    expect(await a.t.run((ctx) => ctx.db.get(a.slow))).toBeNull()

    // Once 2x old (e.g. stuck before timeout existed), fails and passes over.
    const b = await setupSlow()
    vi.advanceTimersByTime(SCAN_IN_FLIGHT_MS)
    await expect(b.read(b.second.receiptId)).resolves.toBeDefined()
    expect(await b.t.run((ctx) => ctx.db.get(b.slow))).toMatchObject({
      status: 'failed',
      errorMessage: RECEIPT_IMAGE_MESSAGES.scanFailed,
    })
  })

  it('times out slow Gemini calls, fails on empty OCR lines, and masks raw API errors', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key')
    vi.spyOn(console, 'error').mockImplementation(() => {})

    // 1. Timeout below SCAN_IN_FLIGHT_MS aborts and records scanFailed.
    const clock = new AbortController()
    const timeout = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(clock.signal)
    const hangingGemini = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          )
        }),
    )
    vi.stubGlobal('fetch', hangingGemini)
    const t1 = setupConvex()
    const bill1 = await seedBill(t1)
    const r1 = await addReceipt(t1, bill1)
    await bill1.host.mutation(api.receiptScan.startScan, {
      billId: bill1.billId,
      receiptId: r1.receiptId,
    })
    vi.advanceTimersByTime(0)
    await vi.waitFor(() => expect(hangingGemini).toHaveBeenCalled())
    expect(timeout).toHaveBeenCalledWith(GEMINI_TIMEOUT_MS)
    expect(GEMINI_TIMEOUT_MS).toBeLessThan(SCAN_IN_FLIGHT_MS)
    expect(hangingGemini.mock.calls[0][1].signal).toBe(clock.signal)
    clock.abort(new DOMException('Gemini took too long', 'TimeoutError'))
    await t1.finishInProgressScheduledFunctions()
    expect(
      await bill1.host.query(api.receiptScan.getLatestScan, {
        billId: bill1.billId,
      }),
    ).toMatchObject({
      status: 'failed',
      errorMessage: RECEIPT_IMAGE_MESSAGES.scanFailed,
    })
    timeout.mockRestore()

    // 2. Empty extracted items fails with noLines instead of opening empty review.
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [{ text: JSON.stringify({ items: [] }) }],
                  },
                },
              ],
            }),
            { status: 200 },
          ),
      ),
    )
    const t2 = setupConvex()
    const bill2 = await seedBill(t2)
    const r2 = await addReceipt(t2, bill2)
    await bill2.host.mutation(api.receiptScan.startScan, {
      billId: bill2.billId,
      receiptId: r2.receiptId,
    })
    await finishReads(t2)
    expect(
      await bill2.host.query(api.receiptScan.getLatestScan, {
        billId: bill2.billId,
      }),
    ).toMatchObject({
      status: 'failed',
      errorMessage: RECEIPT_IMAGE_MESSAGES.noLines,
    })

    // 3. Raw Gemini HTTP error is replaced with Bulgarian scanFailed copy.
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response('{"error":{"code":400}}', { status: 400 }),
      ),
    )
    const t3 = setupConvex()
    const bill3 = await seedBill(t3)
    const r3 = await addReceipt(t3, bill3)
    await bill3.host.mutation(api.receiptScan.startScan, {
      billId: bill3.billId,
      receiptId: r3.receiptId,
    })
    await finishReads(t3)
    expect(
      await bill3.host.query(api.receiptScan.getLatestScan, {
        billId: bill3.billId,
      }),
    ).toMatchObject({
      status: 'failed',
      errorMessage: RECEIPT_IMAGE_MESSAGES.scanFailed,
    })
  })

  it('rejects too-small, oversized, and unsupported photos without calling Gemini or spending scan limits', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key')
    const gemini = vi.fn()
    vi.stubGlobal('fetch', gemini)
    const t = setupConvex()
    const bill = await seedBill(t)

    // Too small: fails immediately even past hourly cap, spending no rate-limit bucket.
    const tinyStorage = await uploadFile(
      t,
      new Blob(['tiny'], { type: 'image/png' }),
    )
    const tinyReceipt = await bill.host.mutation(api.billReceipts.addReceipt, {
      billId: bill.billId,
      storageId: tinyStorage,
    })
    for (let i = 0; i < 25; i++) {
      await bill.host.mutation(api.receiptScan.startScan, {
        billId: bill.billId,
        receiptId: tinyReceipt,
      })
    }
    await finishReads(t)
    expect(
      await bill.host.query(api.receiptScan.getLatestScan, {
        billId: bill.billId,
      }),
    ).toMatchObject({
      receiptId: tinyReceipt,
      status: 'failed',
      errorMessage: RECEIPT_IMAGE_MESSAGES.tooSmall,
    })
    const buckets = await t.run((ctx) =>
      ctx.db.query('rateLimitBuckets').collect(),
    )
    expect(buckets.filter((b) => b.key.includes('ocr'))).toEqual([])

    // Legacy stored photos bypassing addReceipt: oversized & unsupported fail pre-Gemini.
    const scanLegacy = async (photo: Blob) => {
      const host = t.withIdentity(HOST_IDENTITY)
      const billId = await host.mutation(api.bills.create, {})
      const receiptId = await t.run(async (ctx) =>
        ctx.db.insert('billReceipts', {
          billId,
          storageId: await ctx.storage.store(photo),
          createdAt: Date.now(),
        }),
      )
      await host.mutation(api.receiptScan.startScan, { billId, receiptId })
      await finishReads(t)
      return await host.query(api.receiptScan.getLatestScan, { billId })
    }
    expect(
      await scanLegacy(
        new Blob([new Uint8Array(RECEIPT_IMAGE_MAX_BYTES + 1)], {
          type: 'image/jpeg',
        }),
      ),
    ).toMatchObject({
      status: 'failed',
      errorMessage: RECEIPT_IMAGE_MESSAGES.tooLarge,
    })
    expect(
      await scanLegacy(
        new Blob(['<svg/>'.padEnd(RECEIPT_SCAN_MIN_BYTES)], {
          type: 'image/svg+xml',
        }),
      ),
    ).toMatchObject({
      status: 'failed',
      errorMessage: RECEIPT_IMAGE_MESSAGES.unsupported,
    })
    expect(gemini).not.toHaveBeenCalled()
  })

  it('targets the chosen receipt, replaces only its own scan, and rejects another bill’s receipt', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const first = await addReceipt(t, bill)
    const second = await addReceipt(t, bill)
    const other = await seedBill(t)
    const othersReceipt = await addReceipt(t, other)

    await expect(
      bill.host.mutation(api.receiptScan.startScan, {
        billId: bill.billId,
        receiptId: othersReceipt.receiptId,
      }),
    ).rejects.toThrow(BILL_RECEIPT_MESSAGES.notFound)

    const firstRead = await bill.host.mutation(api.receiptScan.startScan, {
      billId: bill.billId,
      receiptId: first.receiptId,
    })
    await t.run((ctx) => ctx.db.patch(firstRead, { status: 'failed' }))
    const secondRead = await bill.host.mutation(api.receiptScan.startScan, {
      billId: bill.billId,
      receiptId: second.receiptId,
    })
    expect(
      await bill.host.query(api.receiptScan.getLatestScan, {
        billId: bill.billId,
      }),
    ).toMatchObject({
      receiptId: second.receiptId,
      storageId: second.storageId,
      status: 'pending',
    })
    await t.run((ctx) => ctx.db.patch(secondRead, { status: 'failed' }))

    // Re-scanning receipt 2 replaces only receipt 2's scan, leaving receipt 1's alone.
    await bill.host.mutation(api.receiptScan.startScan, {
      billId: bill.billId,
      receiptId: second.receiptId,
    })
    expect(await t.run((ctx) => ctx.db.get(secondRead))).toBeNull()
    expect(await t.run((ctx) => ctx.db.get(firstRead))).toMatchObject({
      receiptId: first.receiptId,
      status: 'failed',
    })
  })

  it('blocks scanning other receipts while one awaits check, lets itself re-scan, and unblocks on dismiss or import', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const first = await addReceipt(t, bill)
    const second = await addReceipt(t, bill)
    const third = await addReceipt(t, bill)
    await importReceipt(t, bill, third, 'add', ['Шопска'])

    const waiting = await insertDoneScan(t, bill.billId, first.storageId, {
      receiptId: first.receiptId,
    })
    // Blocks both an unread receipt and an already-imported receipt, naming receipt 1.
    for (const receipt of [second, third]) {
      await expect(
        bill.host.mutation(api.receiptScan.startScan, {
          billId: bill.billId,
          receiptId: receipt.receiptId,
        }),
      ).rejects.toThrow('Първо провери редовете на бележка 1.')
    }
    expect(
      (await t.run((ctx) => ctx.db.query('receiptScans').collect())).map(
        (s) => s._id,
      ),
    ).toEqual([waiting])

    // Re-scanning the waiting receipt itself replaces its scan.
    const retried = await bill.host.mutation(api.receiptScan.startScan, {
      billId: bill.billId,
      receiptId: first.receiptId,
    })
    expect(await t.run((ctx) => ctx.db.get(waiting))).toBeNull()
    await t.run((ctx) => ctx.db.patch(retried, { status: 'done' }))

    // Dismissing unblocks scanning the next receipt.
    await bill.host.mutation(api.receiptScan.dismissScan, { scanId: retried })
    const secondScan = await bill.host.mutation(api.receiptScan.startScan, {
      billId: bill.billId,
      receiptId: second.receiptId,
    })
    await t.run((ctx) => ctx.db.patch(secondScan, { status: 'failed' }))

    // Importing a waiting read also unblocks the next receipt.
    await importReceipt(t, bill, first, 'add', ['Шопска'])
    await expect(
      bill.host.mutation(api.receiptScan.startScan, {
        billId: bill.billId,
        receiptId: second.receiptId,
      }),
    ).resolves.toBeDefined()
  })

  it('dismissScan marks unread receipts dismissed until re-read or imported, and preserves already-imported receipts', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const receipt = await addReceipt(t, bill)

    const scan1 = await insertDoneScan(t, bill.billId, receipt.storageId, {
      receiptId: receipt.receiptId,
    })
    await bill.host.mutation(api.receiptScan.dismissScan, { scanId: scan1 })
    expect(await t.run((ctx) => ctx.db.get(receipt.receiptId))).toMatchObject({
      dismissedAt: expect.any(Number),
    })
    expect(
      (await t.run((ctx) => ctx.db.get(receipt.receiptId)))?.importedAt,
    ).toBeUndefined()

    // Re-reading clears dismissedAt.
    const scan2 = await bill.host.mutation(api.receiptScan.startScan, {
      billId: bill.billId,
      receiptId: receipt.receiptId,
    })
    expect(
      (await t.run((ctx) => ctx.db.get(receipt.receiptId)))?.dismissedAt,
    ).toBeUndefined()
    await t.run((ctx) => ctx.db.patch(scan2, { status: 'done' }))
    await bill.host.mutation(api.receiptScan.dismissScan, { scanId: scan2 })

    // Importing clears dismissedAt and sets importedAt.
    await importReceipt(t, bill, receipt, 'add', ['Шопска'])
    const imported = await t.run((ctx) => ctx.db.get(receipt.receiptId))
    expect(imported?.dismissedAt).toBeUndefined()
    expect(imported?.importedAt).toBeTypeOf('number')

    // Dismissing a re-read of an already-imported receipt leaves it imported, not dismissed.
    vi.advanceTimersByTime(1000)
    const reRead = await insertDoneScan(t, bill.billId, receipt.storageId, {
      receiptId: receipt.receiptId,
    })
    await bill.host.mutation(api.receiptScan.dismissScan, { scanId: reRead })
    const after = await t.run((ctx) => ctx.db.get(receipt.receiptId))
    expect(await t.run((ctx) => ctx.db.get(reRead))).toBeNull()
    expect(after?.dismissedAt).toBeUndefined()
    expect(after?.importedAt).toBe(imported?.importedAt)
  })

  it('reports waitingScanId across failed reads, imports, pre-import scans, and re-reads', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const first = await addReceipt(t, bill)
    const second = await addReceipt(t, bill)

    // Waiting scan on receipt 1 stays reported even after a later failed scan on receipt 2.
    const waiting = await insertDoneScan(t, bill.billId, first.storageId, {
      receiptId: first.receiptId,
    })
    const failed = await t.run((ctx) =>
      ctx.db.insert('receiptScans', {
        billId: bill.billId,
        receiptId: second.receiptId,
        storageId: second.storageId,
        status: 'failed',
        createdAt: Date.now(),
      }),
    )
    expect(
      await bill.host.query(api.receiptScan.getLatestScan, {
        billId: bill.billId,
      }),
    ).toMatchObject({ _id: failed })
    expect(await waitingOf(bill)).toEqual([waiting, null])

    // Once imported, waitingScanId clears.
    await bill.host.mutation(api.receiptScan.importScannedItems, {
      scanId: waiting,
      mode: 'add',
      selectedIndexes: [0],
      updateRestaurantName: false,
    })
    expect(await waitingOf(bill)).toEqual([null, null])

    // A stale done scan created before the photo's last import is never reported as waiting.
    const preImport = await insertDoneScan(t, bill.billId, second.storageId, {
      receiptId: second.receiptId,
    })
    vi.advanceTimersByTime(1000)
    await t.run((ctx) =>
      ctx.db.patch(second.receiptId, { importedAt: Date.now() }),
    )
    expect(await t.run((ctx) => ctx.db.get(preImport))).not.toBeNull()
    expect(await waitingOf(bill)).toEqual([null, null])

    // A re-read created after importedAt IS reported as waiting.
    vi.advanceTimersByTime(1000)
    const again = await insertDoneScan(t, bill.billId, first.storageId, {
      receiptId: first.receiptId,
    })
    expect(await waitingOf(bill)).toEqual([again, null])
  })

  it('imports with add (recording attribution & total) and replaceReceipt (swapping only that receipt’s lines and claims)', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const shopA = await addReceipt(t, bill)
    const shopB = await addReceipt(t, bill)

    await importReceipt(t, bill, shopA, 'add', ['Хляб', 'Мляко'], 1600)
    expect((await linesOf(bill)).map((l) => [l.name, l.receiptId])).toEqual([
      ['Бира', undefined],
      ['Хляб', shopA.receiptId],
      ['Мляко', shopA.receiptId],
    ])
    expect(await t.run((ctx) => ctx.db.get(shopA.receiptId))).toMatchObject({
      importedAt: Date.now(),
      receiptTotalCents: 1600,
    })

    await importReceipt(t, bill, shopB, 'add', ['Вино'], 800)
    const before = await linesOf(bill)
    const fromA = before.find((line) => line.name === 'Хляб')!
    const fromB = before.find((line) => line.name === 'Вино')!
    await hostTakesUnits(bill, fromA._id, [bill.seats['Ани']])
    await hostTakesUnits(bill, fromB._id, [bill.seats['Ани']])

    await importReceipt(t, bill, shopA, 'replaceReceipt', ['Сирене'], 800)

    const after = await linesOf(bill)
    expect(after.map((line) => [line.name, line.receiptId])).toEqual([
      ['Бира', undefined],
      ['Вино', shopB.receiptId],
      ['Сирене', shopA.receiptId],
    ])
    expect(after.at(-1)!.sortOrder).toBeGreaterThan(fromB.sortOrder)
    expect((await unitMembers(t, fromB._id)).get(0)).toEqual([
      bill.seats['Ани'],
    ])
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('itemAssignments')
          .withIndex('by_itemId', (q) => q.eq('itemId', fromA._id))
          .collect(),
      ),
    ).toEqual([])
    expect(await t.run((ctx) => ctx.db.get(shopA.receiptId))).toMatchObject({
      receiptTotalCents: 800,
    })
  })

  it('replace clears other receipts’ import state, and replaceReceipt rejects scans without a receiptId', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const shopA = await addReceipt(t, bill)
    const shopB = await addReceipt(t, bill)
    await importReceipt(t, bill, shopA, 'add', ['Хляб'], 800)
    await importReceipt(t, bill, shopB, 'add', ['Вино'], 800)

    await importReceipt(t, bill, shopA, 'replace', ['Сирене'], 800)

    expect((await linesOf(bill)).map((line) => line.name)).toEqual(['Сирене'])
    const receiptB = await t.run((ctx) => ctx.db.get(shopB.receiptId))
    expect(receiptB).not.toHaveProperty('importedAt')
    expect(receiptB).not.toHaveProperty('receiptTotalCents')
    expect(
      (await t.run((ctx) => ctx.db.get(shopA.receiptId)))?.importedAt,
    ).toBeDefined()

    // Legacy scan with no receiptId cannot use replaceReceipt.
    const orphanScan = await insertDoneScan(
      t,
      bill.billId,
      await storeReceipt(t),
    )
    await expect(
      bill.host.mutation(api.receiptScan.importScannedItems, {
        scanId: orphanScan,
        mode: 'replaceReceipt',
        selectedIndexes: [0],
        updateRestaurantName: false,
      }),
    ).rejects.toThrow(BILL_RECEIPT_MESSAGES.noReceiptToReplace)
    expect(await linesOf(bill)).toHaveLength(1)
  })

  it('enforces single-use import, non-empty selection on replace, and BILL_ITEMS_MAX (allowing replace to shrink)', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { items: [] })
    const scanId = await insertDoneScan(t, bill.billId, await storeReceipt(t))
    const importScan = (
      id: Id<'receiptScans'>,
      mode: 'add' | 'replace',
      selectedIndexes = [0, 1],
    ) =>
      bill.host.mutation(api.receiptScan.importScannedItems, {
        scanId: id,
        mode,
        selectedIndexes,
        updateRestaurantName: false,
      })

    // Empty replace refuses and leaves lines untouched.
    await expect(importScan(scanId, 'replace', [])).rejects.toThrow(
      'Избери поне един ред.',
    )

    // Importing consumes the scan; a second tap adds nothing.
    await importScan(scanId, 'add')
    await expect(importScan(scanId, 'add')).rejects.toThrow(
      'Сканирането не е намерено.',
    )
    expect((await linesOf(bill)).map((i) => i.name)).toEqual(['Шопска', 'Бира'])

    // Adding past BILL_ITEMS_MAX is rejected, but replacing shrinks an oversized bill.
    const fill = (count: number) =>
      t.run(async (ctx) => {
        for (let line = 0; line < count; line++) {
          await ctx.db.insert('items', {
            billId: bill.billId,
            name: `Ред ${line}`,
            unitPriceCents: 100,
            quantity: 1,
            sortOrder: line + 10,
          })
        }
      })
    await fill(BILL_ITEMS_MAX - 3)
    const scan2 = await insertDoneScan(t, bill.billId, await storeReceipt(t))
    await expect(importScan(scan2, 'add')).rejects.toThrow(
      'Максимум 300 реда на сметка',
    )
    expect(await linesOf(bill)).toHaveLength(BILL_ITEMS_MAX - 1)

    await fill(20)
    await importScan(scan2, 'replace')
    expect(await linesOf(bill)).toHaveLength(2)
  })

  it('undoImport removes untouched lines and resets receipt state, but leaves receipt read if already removed or replaced', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const before = await linesOf(bill)

    // 1. Clean undo removes lines and clears importedAt/receiptTotalCents.
    const r1 = await addReceipt(t, bill)
    const { lines: lines1 } = await importReceipt(
      t,
      bill,
      r1,
      'add',
      ['Шопска', 'Бира'],
      1600,
    )
    expect(
      await bill.host.mutation(api.receiptScan.undoImport, {
        billId: bill.billId,
        receiptId: r1.receiptId,
        lines: lines1,
      }),
    ).toEqual({ removed: 2, kept: 0 })
    expect((await linesOf(bill)).map((l) => l._id)).toEqual(
      before.map((l) => l._id),
    )
    const r1State = await receiptState(bill, r1.receiptId)
    expect(r1State?.importedAt).toBeUndefined()
    expect(r1State?.receiptTotalCents).toBeUndefined()

    // 2. When lines were already removed manually, undo removes nothing and leaves receipt read.
    const r2 = await addReceipt(t, bill)
    const { lines: lines2 } = await importReceipt(
      t,
      bill,
      r2,
      'add',
      ['Шопска', 'Бира'],
      1600,
    )
    for (const line of lines2) {
      await bill.host.mutation(api.items.remove, { itemId: line.itemId })
    }
    expect(
      await bill.host.mutation(api.receiptScan.undoImport, {
        billId: bill.billId,
        receiptId: r2.receiptId,
        lines: lines2,
      }),
    ).toEqual({ removed: 0, kept: 0 })
    const r2State = await receiptState(bill, r2.receiptId)
    expect(r2State?.importedAt).toBeDefined()
    expect(r2State?.receiptTotalCents).toBe(1600)

    // 3. Undoing an older import does nothing to lines from a later replaceReceipt.
    const r3 = await addReceipt(t, bill)
    const { lines: oldLines } = await importReceipt(
      t,
      bill,
      r3,
      'add',
      ['Шопска', 'Бира'],
      1600,
    )
    await importReceipt(
      t,
      bill,
      r3,
      'replaceReceipt',
      ['Таратор', 'Кебапче'],
      1600,
    )
    expect(
      await bill.host.mutation(api.receiptScan.undoImport, {
        billId: bill.billId,
        receiptId: r3.receiptId,
        lines: oldLines,
      }),
    ).toEqual({ removed: 0, kept: 0 })
    expect((await linesOf(bill)).map((l) => l.name)).toEqual(
      expect.arrayContaining(['Таратор', 'Кебапче']),
    )
    expect((await receiptState(bill, r3.receiptId))?.importedAt).toBeDefined()
  })

  it('undoImport skips claimed, price-edited, note-edited, and hand-added lines while keeping the receipt read', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)

    // 1. Claimed line is kept with its claim; untouched sibling is removed.
    const r1 = await addReceipt(t, bill)
    const { lines: l1 } = await importReceipt(
      t,
      bill,
      r1,
      'add',
      ['Шопска', 'Бира'],
      1600,
    )
    await hostTakesUnits(bill, l1[1].itemId, [bill.seats['Ани']])
    expect(
      await bill.host.mutation(api.receiptScan.undoImport, {
        billId: bill.billId,
        receiptId: r1.receiptId,
        lines: l1,
      }),
    ).toEqual({ removed: 1, kept: 1 })
    expect((await linesOf(bill)).map((l) => l._id)).toContain(l1[1].itemId)
    expect((await linesOf(bill)).map((l) => l._id)).not.toContain(l1[0].itemId)
    expect(await unitMembers(t, l1[1].itemId)).not.toEqual([])
    expect((await receiptState(bill, r1.receiptId))?.importedAt).toBeDefined()

    // 2. Price-edited and note-edited lines are kept; untouched line is removed.
    const r2 = await addReceipt(t, bill)
    const { lines: l2 } = await importReceipt(
      t,
      bill,
      r2,
      'add',
      ['Салата', 'Супа', 'Вода'],
      2400,
    )
    await bill.host.mutation(api.items.update, {
      itemId: l2[0].itemId,
      unitPriceCents: 450,
    })
    await bill.host.mutation(api.items.update, {
      itemId: l2[1].itemId,
      note: 'без лук',
    })
    expect(
      await bill.host.mutation(api.receiptScan.undoImport, {
        billId: bill.billId,
        receiptId: r2.receiptId,
        lines: l2,
      }),
    ).toEqual({ removed: 1, kept: 2 })

    // 3. A line added by hand to that receipt stays and keeps the receipt marked imported.
    const r3 = await addReceipt(t, bill)
    const { lines: l3 } = await importReceipt(
      t,
      bill,
      r3,
      'add',
      ['Шопска', 'Бира'],
      1600,
    )
    const handId = await bill.host.mutation(api.items.add, {
      billId: bill.billId,
      name: 'Пропуснат ред',
      unitPriceCents: 300,
      quantity: 1,
      receiptId: r3.receiptId,
    })
    expect(
      await bill.host.mutation(api.receiptScan.undoImport, {
        billId: bill.billId,
        receiptId: r3.receiptId,
        lines: l3,
      }),
    ).toEqual({ removed: 2, kept: 0 })
    expect((await linesOf(bill)).map((l) => l._id)).toContain(handId)
    expect((await receiptState(bill, r3.receiptId))?.importedAt).toBeDefined()
  })

  it('undoImport rejects strangers and final bills, and never touches another bill’s lines', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const other = await seedBill(t)
    const r = await addReceipt(t, bill)
    const { lines } = await importReceipt(
      t,
      bill,
      r,
      'add',
      ['Шопска', 'Бира'],
      1600,
    )

    // Stranger Host cannot undo.
    const stranger = t.withIdentity({ subject: 'user_other', name: 'Друг' })
    await stranger.mutation(api.bills.create, {})
    await expect(
      stranger.mutation(api.receiptScan.undoImport, {
        billId: bill.billId,
        receiptId: r.receiptId,
        lines,
      }),
    ).rejects.toThrow()

    // Passing another bill's itemId leaves that bill untouched.
    const [othersLine] = await linesOf(other)
    await bill.host.mutation(api.receiptScan.undoImport, {
      billId: bill.billId,
      lines: [
        {
          itemId: othersLine._id,
          name: othersLine.name,
          unitPriceCents: othersLine.unitPriceCents,
          quantity: othersLine.quantity,
        },
      ],
    })
    expect(await linesOf(other)).toHaveLength(1)

    // Final bill cannot undo.
    await setBillStatus(t, bill.billId, 'final')
    await expect(
      bill.host.mutation(api.receiptScan.undoImport, {
        billId: bill.billId,
        receiptId: r.receiptId,
        lines,
      }),
    ).rejects.toThrow()
    expect(await linesOf(bill)).toHaveLength(3)
  })
})

describe('a read the phone asked to go in by itself', () => {
  /** What a clean read of a 12,00 € receipt lands with. */
  const CLEAN = {
    extractedRestaurantName: 'Механа Чучура',
    extractedItems: [
      {
        name: 'Шопска',
        unitPriceCents: 500,
        quantity: 1,
        confidence: 'high' as const,
      },
      {
        name: 'Бира',
        unitPriceCents: 300,
        quantity: 2,
        confidence: 'high' as const,
      },
      {
        name: 'Вода',
        unitPriceCents: 200,
        quantity: 1,
        confidence: 'high' as const,
      },
    ],
    receiptTotalCents: 1200,
    discountCents: 100,
    itemsTotalCents: 1300,
    totalsMismatch: false,
  }

  async function startRead(
    t: TestConvex,
    bill: Awaited<ReturnType<typeof seedBill>>,
    {
      byItself = true,
      besideLines,
    }: { byItself?: boolean; besideLines?: Id<'items'>[] } = {},
  ) {
    const receipt = await addReceipt(t, bill)
    const scanId = await bill.host.mutation(api.receiptScan.startScan, {
      billId: bill.billId,
      receiptId: receipt.receiptId,
      byItself,
      besideLines,
    })
    return { ...receipt, scanId: scanId }
  }

  const land = (
    t: TestConvex,
    scanId: Id<'receiptScans'>,
    read: Partial<typeof CLEAN> = {},
  ) => t.mutation(internal.receiptScan.markDone, { scanId, ...CLEAN, ...read })

  it('puts a clean read on the bill exactly once with no phone there, with its name, total and discount', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { restaurantName: '', items: [] })
    const { receiptId, scanId } = await startRead(t, bill)

    await land(t, scanId)
    // The read landing twice, and a phone that still has the old scan.
    await land(t, scanId)
    await expect(
      bill.host.mutation(api.receiptScan.importScannedItems, {
        scanId,
        mode: 'add',
        selectedIndexes: [0, 1, 2],
        updateRestaurantName: false,
      }),
    ).rejects.toThrow()

    const lines = await linesOf(bill)
    expect(lines.map((line) => [line.name, line.quantity])).toEqual([
      ['Шопска', 1],
      ['Бира', 2],
      ['Вода', 1],
    ])
    expect(lines.every((line) => line.receiptId === receiptId)).toBe(true)
    expect(await receiptState(bill, receiptId)).toMatchObject({
      importedAt: expect.any(Number),
      receiptTotalCents: 1200,
      discountCents: 100,
    })
    expect(
      (await bill.host.query(api.bills.get, { billId: bill.billId })).bill,
    ).toMatchObject({ restaurantName: 'Механа Чучура', discountCents: 100 })
    expect(
      await bill.host.query(api.receiptScan.getLatestScan, {
        billId: bill.billId,
      }),
    ).toBeNull()

    // A phone that was away takes them off again, the discount with them.
    const linesByItself =
      (await receiptState(bill, receiptId))?.linesByItself ?? []
    expect(linesByItself.map((line) => line.name)).toEqual([
      'Шопска',
      'Бира',
      'Вода',
    ])
    await bill.host.mutation(api.receiptScan.undoImport, {
      billId: bill.billId,
      receiptId,
      lines: linesByItself,
    })
    const undone = await bill.host.query(api.bills.get, { billId: bill.billId })
    expect(undone.items).toEqual([])
    expect(undone.bill.discountCents ?? 0).toBe(0)
    expect(await receiptState(bill, receiptId)).not.toHaveProperty(
      'linesByItself',
    )
  })

  it('offers „Махни редовете“ no more once it kept a taken line', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { items: [] })
    const { receiptId, scanId } = await startRead(t, bill)
    await land(t, scanId)
    const wentIn = (await receiptState(bill, receiptId))?.linesByItself ?? []
    expect(wentIn).toHaveLength(3)
    await hostTakesUnits(bill, wentIn[1].itemId, [bill.seats['Ани']])
    expect(
      await bill.host.mutation(api.receiptScan.undoImport, {
        billId: bill.billId,
        receiptId,
        lines: wentIn,
      }),
    ).toEqual({ removed: 2, kept: 1 })
    const after = await receiptState(bill, receiptId)
    expect(after).not.toHaveProperty('linesByItself')
    expect(after?.importedAt).toBeDefined()
  })

  it('keeps the name the Host typed', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { restaurantName: 'При Ани', items: [] })
    const { scanId } = await startRead(t, bill)
    await land(t, scanId)
    const { bill: after } = await bill.host.query(api.bills.get, {
      billId: bill.billId,
    })
    expect(after.restaurantName).toBe('При Ани')
  })

  it('leaves the read for the Host’s check when it is unclear, not asked for, or the bill changed meanwhile', async () => {
    const t = setupConvex()
    const cases: Array<{
      byItself?: boolean
      read?: Partial<typeof CLEAN>
      meanwhile?: (
        bill: Awaited<ReturnType<typeof seedBill>>,
      ) => Promise<unknown>
    }> = [
      { byItself: false },
      { read: { receiptTotalCents: 1500 } },
      {
        read: {
          extractedItems: CLEAN.extractedItems.map((item) => ({
            ...item,
            confidence: 'low' as never,
          })),
        },
      },
      {
        meanwhile: (bill) =>
          bill.host.mutation(api.items.add, {
            billId: bill.billId,
            name: 'Ракия',
            unitPriceCents: 400,
            quantity: 1,
          }),
      },
      {
        meanwhile: (bill) =>
          bill.host.mutation(api.items.update, {
            itemId: bill.itemIds[0],
            unitPriceCents: 350,
          }),
      },
      {
        meanwhile: (bill) =>
          bill.host.mutation(api.bills.update, {
            billId: bill.billId,
            discountCents: 50,
          }),
      },
      {
        // Somebody paid: what they owe may move, and the Host is asked first.
        meanwhile: async (bill) => {
          await hostTakesUnits(bill, bill.itemIds[0], [bill.seats['Ани']])
          await bill.host.mutation(api.payments.add, {
            billId: bill.billId,
            participantId: bill.seats['Ани'],
            amountCents: 100,
          })
        },
      },
    ]
    for (const { byItself, read, meanwhile } of cases) {
      const bill = await seedBill(t)
      // „Добави“ was chosen for the typed line: only the change holds it.
      const { receiptId, scanId } = await startRead(t, bill, {
        byItself,
        besideLines: bill.itemIds,
      })
      await meanwhile?.(bill)
      const before = await linesOf(bill)
      await land(t, scanId, read)
      expect(await linesOf(bill)).toEqual(before)
      expect(await receiptState(bill, receiptId)).toMatchObject({
        waitingScanId: scanId,
      })
      await bill.host.mutation(api.receiptScan.dismissScan, { scanId })
    }
  })

  it('goes in beside typed lines only when the Host chose „Добави“ for them, and beside other receipts’ lines always', async () => {
    const t = setupConvex()
    const typed = {
      name: 'Ракия',
      unitPriceCents: 400,
      quantity: 1,
    }
    const typeLine = (bill: Awaited<ReturnType<typeof seedBill>>) =>
      bill.host.mutation(api.items.add, { billId: bill.billId, ...typed })
    const other = {
      extractedItems: [{ ...CLEAN.extractedItems[0], name: 'Сок' }],
      receiptTotalCents: 500,
      discountCents: 0,
      itemsTotalCents: 500,
    }

    // Typed before the read was asked for, whatever the phone thought.
    const bill = await seedBill(t, { items: [] })
    await typeLine(bill)
    const held = await startRead(t, bill)
    await land(t, held.scanId)
    expect(await linesOf(bill)).toHaveLength(1)
    expect(await receiptState(bill, held.receiptId)).toMatchObject({
      waitingScanId: held.scanId,
    })
    await bill.host.mutation(api.receiptScan.dismissScan, {
      scanId: held.scanId,
    })

    // Chosen for that line: this read goes in, and so does the next one.
    const chosen = (await linesOf(bill)).map((line) => line._id)
    const first = await startRead(t, bill, { besideLines: chosen })
    await land(t, first.scanId)
    expect(await linesOf(bill)).toHaveLength(4)
    const second = await startRead(t, bill, { besideLines: chosen })
    await land(t, second.scanId, other)
    expect(await linesOf(bill)).toHaveLength(5)

    // A line typed since the choice is not one the Host chose about.
    await typeLine(bill)
    const third = await startRead(t, bill, { besideLines: chosen })
    await land(t, third.scanId, {
      ...other,
      receiptTotalCents: 900,
      extractedItems: [{ ...other.extractedItems[0], unitPriceCents: 900 }],
      itemsTotalCents: 900,
    })
    expect(await linesOf(bill)).toHaveLength(6)
    expect(await receiptState(bill, third.receiptId)).toMatchObject({
      waitingScanId: third.scanId,
    })

    // Only lines other receipts put in: nothing to ask.
    const several = await seedBill(t, { items: [] })
    await land(t, (await startRead(t, several)).scanId)
    await land(t, (await startRead(t, several)).scanId, other)
    expect(await linesOf(several)).toHaveLength(4)

    // Their photo removed while the next one is read: nobody can tell now.
    const removed = await seedBill(t, { items: [] })
    const gone = await startRead(t, removed)
    await land(t, gone.scanId)
    const next = await startRead(t, removed)
    await removed.host.mutation(api.billReceipts.removeReceipt, {
      receiptId: gone.receiptId,
    })
    await land(t, next.scanId, other)
    expect(await linesOf(removed)).toHaveLength(3)
  })

  it('asks before a receipt already on the bill goes in again, and leaves a closed bill alone', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { items: [] })
    const first = await startRead(t, bill)
    await land(t, first.scanId)
    const again = await startRead(t, bill)
    await land(t, again.scanId)
    expect(await linesOf(bill)).toHaveLength(3)
    expect(await receiptState(bill, again.receiptId)).toMatchObject({
      waitingScanId: again.scanId,
    })

    const closed = await seedBill(t)
    const read = await startRead(t, closed, { besideLines: closed.itemIds })
    await setBillStatus(t, closed.billId, 'final')
    await land(t, read.scanId)
    expect(await linesOf(closed)).toHaveLength(1)
  })
})
