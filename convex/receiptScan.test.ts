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
  return await t.run((ctx) => ctx.storage.store(receiptPhoto()))
}

/** A finished scan with two read lines, as the OCR action would leave it. */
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
  await bill.host.mutation(api.receiptScan.importScannedItems, {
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

describe('receipt scans', () => {
  it('a Host cannot start unlimited scans by spreading them over new bills', async () => {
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

  it('a second tap does not start a second scan while one is running', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const { receiptId } = await addReceipt(t, bill)
    const scan = () =>
      bill.host.mutation(api.receiptScan.startScan, {
        billId: bill.billId,
        receiptId,
      })

    await scan()
    await expect(scan()).rejects.toThrow('Бележката вече се разпознава.')
  })

  describe('a read whose action died', () => {
    /** Photo 1's read started, then its action never ran (or hangs). */
    async function stuckRead() {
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
      const pastTheWindow = async () => {
        vi.advanceTimersByTime(SCAN_IN_FLIGHT_MS)
        await t.finishInProgressScheduledFunctions()
      }
      return { t, scanId, second, read, pastTheWindow }
    }

    it('fails after the window with the usual copy, and the hold lifts', async () => {
      const { t, scanId, second, read, pastTheWindow } = await stuckRead()
      await expect(read(second.receiptId)).rejects.toThrow(
        'Бележката вече се разпознава.',
      )
      await pastTheWindow()
      expect(await t.run((ctx) => ctx.db.get(scanId))).toMatchObject({
        status: 'failed',
        errorMessage: RECEIPT_IMAGE_MESSAGES.scanFailed,
      })
      await expect(read(second.receiptId)).resolves.toBeDefined()
    })

    it('leaves a read that finished in time alone', async () => {
      const { t, scanId, pastTheWindow } = await stuckRead()
      await t.run((ctx) => ctx.db.patch(scanId, { status: 'done' }))
      await pastTheWindow()
      expect(await t.run((ctx) => ctx.db.get(scanId))).toMatchObject({
        status: 'done',
      })
    })

    it('stays failed when its result lands after the window', async () => {
      const { t, scanId, pastTheWindow } = await stuckRead()
      await pastTheWindow()
      await t.mutation(internal.receiptScan.markDone, {
        scanId,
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
      expect(await t.run((ctx) => ctx.db.get(scanId))).toMatchObject({
        status: 'failed',
      })
    })
  })

  describe('a read still unfinished past the stale window', () => {
    async function slowRead() {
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

    it('still holds a read of another photo (it would end as a second check)', async () => {
      const { t, second, slow, read } = await slowRead()
      await expect(read(second.receiptId)).rejects.toThrow(
        'Бележката вече се разпознава.',
      )
      expect(await t.run((ctx) => ctx.db.get(slow))).not.toBeNull()
    })

    it('may be replaced by a read of its own photo', async () => {
      const { t, first, slow, read } = await slowRead()
      await read(first.receiptId)
      expect(await t.run((ctx) => ctx.db.get(slow))).toBeNull()
    })

    it('is failed and passed over once it is twice that old (stuck before reads timed out)', async () => {
      const { t, second, slow, read } = await slowRead()
      vi.advanceTimersByTime(SCAN_IN_FLIGHT_MS)
      await expect(read(second.receiptId)).resolves.toBeDefined()
      expect(await t.run((ctx) => ctx.db.get(slow))).toMatchObject({
        status: 'failed',
        errorMessage: RECEIPT_IMAGE_MESSAGES.scanFailed,
      })
    })
  })

  it('imports a scan once: a second tap adds nothing', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { items: [] })
    const scanId = await insertDoneScan(t, bill.billId, await storeReceipt(t))
    const importAll = () =>
      bill.host.mutation(api.receiptScan.importScannedItems, {
        scanId,
        mode: 'add',
        selectedIndexes: [0, 1],
        updateRestaurantName: false,
      })

    await importAll()
    await expect(importAll()).rejects.toThrow('Сканирането не е намерено.')

    const { items } = await bill.host.query(api.bills.get, {
      billId: bill.billId,
    })
    expect(items.map((item) => item.name)).toEqual(['Шопска', 'Бира'])
  })

  it('refuses lines past what a bill holds, but still replaces on a longer one', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { items: [] })
    const fill = (count: number) =>
      t.run(async (ctx) => {
        for (let line = 0; line < count; line++) {
          await ctx.db.insert('items', {
            billId: bill.billId,
            name: `Ред ${line}`,
            unitPriceCents: 100,
            quantity: 1,
            sortOrder: line,
          })
        }
      })
    const linesOnBill = async () =>
      (await bill.host.query(api.bills.get, { billId: bill.billId })).items
        .length
    const scanId = await insertDoneScan(t, bill.billId, await storeReceipt(t))
    const importAs = (mode: 'add' | 'replace') =>
      bill.host.mutation(api.receiptScan.importScannedItems, {
        scanId,
        mode,
        selectedIndexes: [0, 1],
        updateRestaurantName: false,
      })

    await fill(BILL_ITEMS_MAX - 1)
    await expect(importAs('add')).rejects.toThrow('Максимум 300 реда на сметка')
    expect(await linesOnBill()).toBe(BILL_ITEMS_MAX - 1)

    // A bill from before the limit: it only gets shorter.
    await fill(20)
    await importAs('replace')
    expect(await linesOnBill()).toBe(2)
  })

  it('replacing with nothing selected leaves the lines alone', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const scanId = await insertDoneScan(t, bill.billId, await storeReceipt(t))

    await expect(
      bill.host.mutation(api.receiptScan.importScannedItems, {
        scanId,
        mode: 'replace',
        selectedIndexes: [],
        updateRestaurantName: false,
      }),
    ).rejects.toThrow('Избери поне един артикул за импортиране.')

    const { items } = await bill.host.query(api.bills.get, {
      billId: bill.billId,
    })
    expect(items).toHaveLength(1)
  })
})

describe('a photo with no lines on it', () => {
  it('gives the Gemini call a time limit below the read’s window, and fails the read when it runs out', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key')
    const clock = new AbortController()
    const timeout = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(clock.signal)
    const gemini = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          )
        }),
    )
    vi.stubGlobal('fetch', gemini)
    const t = setupConvex()
    const bill = await seedBill(t)
    const { receiptId } = await addReceipt(t, bill)
    await bill.host.mutation(api.receiptScan.startScan, {
      billId: bill.billId,
      receiptId,
    })
    vi.advanceTimersByTime(0)
    await vi.waitFor(() => expect(gemini).toHaveBeenCalled())
    expect(timeout).toHaveBeenCalledWith(GEMINI_TIMEOUT_MS)
    expect(GEMINI_TIMEOUT_MS).toBeLessThan(SCAN_IN_FLIGHT_MS)
    expect(gemini.mock.calls[0][1].signal).toBe(clock.signal)

    // The time limit runs out: the usual failure, before the read's window.
    clock.abort(new DOMException('Gemini took too long', 'TimeoutError'))
    await t.finishInProgressScheduledFunctions()
    expect(
      await bill.host.query(api.receiptScan.getLatestScan, {
        billId: bill.billId,
      }),
    ).toMatchObject({
      status: 'failed',
      errorMessage: RECEIPT_IMAGE_MESSAGES.scanFailed,
    })
    timeout.mockRestore()
    vi.unstubAllGlobals()
  })

  it('fails the read instead of opening an empty review', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key')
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
    const t = setupConvex()
    const bill = await seedBill(t)
    const { receiptId } = await addReceipt(t, bill)
    await bill.host.mutation(api.receiptScan.startScan, {
      billId: bill.billId,
      receiptId,
    })
    await finishReads(t)

    expect(
      await bill.host.query(api.receiptScan.getLatestScan, {
        billId: bill.billId,
      }),
    ).toMatchObject({
      status: 'failed',
      errorMessage: RECEIPT_IMAGE_MESSAGES.noLines,
    })
    vi.unstubAllGlobals()
  })
})

describe('a photo too small to read', () => {
  it('fails at once without spending an OCR call, the quota or the rate limit', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key')
    const gemini = vi.fn()
    vi.stubGlobal('fetch', gemini)
    const t = setupConvex()
    const bill = await seedBill(t)
    const storageId = await t.run((ctx) =>
      ctx.storage.store(new Blob(['tiny'], { type: 'image/png' })),
    )
    const receiptId = await bill.host.mutation(api.billReceipts.addReceipt, {
      billId: bill.billId,
      storageId,
    })

    // Far more tries than the hourly limits allow: none of them count.
    for (let i = 0; i < 25; i++) {
      await bill.host.mutation(api.receiptScan.startScan, {
        billId: bill.billId,
        receiptId,
      })
    }
    await finishReads(t)

    expect(
      await bill.host.query(api.receiptScan.getLatestScan, {
        billId: bill.billId,
      }),
    ).toMatchObject({
      receiptId,
      status: 'failed',
      errorMessage: RECEIPT_IMAGE_MESSAGES.tooSmall,
    })
    expect(gemini).not.toHaveBeenCalled()
    const buckets = await t.run((ctx) =>
      ctx.db.query('rateLimitBuckets').collect(),
    )
    expect(buckets.filter((b) => b.key.includes('ocr'))).toEqual([])
    vi.unstubAllGlobals()
  })
})

describe('undoing an import', () => {
  /** Read a fresh receipt onto the bill and add its two lines. */
  async function importTwo(
    t: TestConvex,
    bill: Awaited<ReturnType<typeof seedBill>>,
  ) {
    const receipt = await addReceipt(t, bill)
    const scanId = await insertDoneScan(t, bill.billId, receipt.storageId, {
      receiptId: receipt.receiptId,
      receiptTotalCents: 1600,
    })
    const { lines } = await bill.host.mutation(
      api.receiptScan.importScannedItems,
      {
        scanId,
        mode: 'add',
        selectedIndexes: [0, 1],
        updateRestaurantName: false,
      },
    )
    return { receipt, lines }
  }

  async function receiptState(
    bill: Awaited<ReturnType<typeof seedBill>>,
    receiptId: Id<'billReceipts'>,
  ) {
    const receipts = await bill.host.query(api.billReceipts.listReceipts, {
      billId: bill.billId,
    })
    return receipts.find((r) => r._id === receiptId)
  }

  it('takes the added lines off and leaves the receipt unread', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const before = await linesOf(bill)
    const { receipt, lines } = await importTwo(t, bill)
    expect(lines.map((l) => l.name)).toEqual(['Шопска', 'Бира'])

    const result = await bill.host.mutation(api.receiptScan.undoImport, {
      billId: bill.billId,
      receiptId: receipt.receiptId,
      lines,
    })

    expect(result).toEqual({ removed: 2, kept: 0 })
    expect((await linesOf(bill)).map((l) => l._id)).toEqual(
      before.map((l) => l._id),
    )
    const listed = await receiptState(bill, receipt.receiptId)
    expect(listed?.importedAt).toBeUndefined()
    expect(listed?.receiptTotalCents).toBeUndefined()
  })

  it('keeps a line someone has taken, and the receipt stays read', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const { receipt, lines } = await importTwo(t, bill)
    await hostTakesUnits(bill, lines[1].itemId, [bill.seats['Ани']])

    const result = await bill.host.mutation(api.receiptScan.undoImport, {
      billId: bill.billId,
      receiptId: receipt.receiptId,
      lines,
    })

    expect(result).toEqual({ removed: 1, kept: 1 })
    const names = (await linesOf(bill)).map((l) => l.name)
    expect(names).toContain('Бира')
    expect(names).not.toContain('Шопска')
    expect(await unitMembers(t, lines[1].itemId)).not.toEqual([])
    expect(
      (await receiptState(bill, receipt.receiptId))?.importedAt,
    ).toBeDefined()
  })

  it('keeps a line the Host changed since', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const { receipt, lines } = await importTwo(t, bill)
    await bill.host.mutation(api.items.update, {
      itemId: lines[0].itemId,
      unitPriceCents: 450,
    })

    const result = await bill.host.mutation(api.receiptScan.undoImport, {
      billId: bill.billId,
      receiptId: receipt.receiptId,
      lines,
    })

    expect(result).toEqual({ removed: 1, kept: 1 })
  })

  it('keeps a line whose note the Host added since', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const { receipt, lines } = await importTwo(t, bill)
    await bill.host.mutation(api.items.update, {
      itemId: lines[0].itemId,
      note: 'без лук',
    })

    const result = await bill.host.mutation(api.receiptScan.undoImport, {
      billId: bill.billId,
      receiptId: receipt.receiptId,
      lines,
    })

    expect(result).toEqual({ removed: 1, kept: 1 })
  })

  it('never takes off a line the Host added by hand to that receipt', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const { receipt, lines } = await importTwo(t, bill)
    const handId = await bill.host.mutation(api.items.add, {
      billId: bill.billId,
      name: 'Пропуснат ред',
      unitPriceCents: 300,
      quantity: 1,
      receiptId: receipt.receiptId,
    })

    const result = await bill.host.mutation(api.receiptScan.undoImport, {
      billId: bill.billId,
      receiptId: receipt.receiptId,
      lines,
    })

    expect(result).toEqual({ removed: 2, kept: 0 })
    expect((await linesOf(bill)).map((l) => l._id)).toContain(handId)
    expect(
      (await receiptState(bill, receipt.receiptId))?.importedAt,
    ).toBeDefined()
  })

  it('leaves the receipt read when it removes nothing', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const { receipt, lines } = await importTwo(t, bill)
    for (const line of lines) {
      await bill.host.mutation(api.items.remove, { itemId: line.itemId })
    }

    const result = await bill.host.mutation(api.receiptScan.undoImport, {
      billId: bill.billId,
      receiptId: receipt.receiptId,
      lines,
    })

    expect(result).toEqual({ removed: 0, kept: 0 })
    const listed = await receiptState(bill, receipt.receiptId)
    expect(listed?.importedAt).toBeDefined()
    expect(listed?.receiptTotalCents).toBe(1600)
  })

  it('does nothing to the lines of a later read of the same receipt', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const { receipt, lines } = await importTwo(t, bill)
    const again = await insertDoneScan(t, bill.billId, receipt.storageId, {
      receiptId: receipt.receiptId,
      names: ['Таратор', 'Кебапче'],
      receiptTotalCents: 1600,
    })
    await bill.host.mutation(api.receiptScan.importScannedItems, {
      scanId: again,
      mode: 'replaceReceipt',
      selectedIndexes: [0, 1],
      updateRestaurantName: false,
    })

    const result = await bill.host.mutation(api.receiptScan.undoImport, {
      billId: bill.billId,
      receiptId: receipt.receiptId,
      lines,
    })

    expect(result).toEqual({ removed: 0, kept: 0 })
    const names = (await linesOf(bill)).map((l) => l.name)
    expect(names).toEqual(expect.arrayContaining(['Таратор', 'Кебапче']))
    expect(
      (await receiptState(bill, receipt.receiptId))?.importedAt,
    ).toBeDefined()
  })

  it('refuses once the bill is final', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const { receipt, lines } = await importTwo(t, bill)
    await setBillStatus(t, bill.billId, 'final')

    await expect(
      bill.host.mutation(api.receiptScan.undoImport, {
        billId: bill.billId,
        receiptId: receipt.receiptId,
        lines,
      }),
    ).rejects.toThrow()
    expect(await linesOf(bill)).toHaveLength(3)
  })

  it("refuses another Host's bill", async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const { receipt, lines } = await importTwo(t, bill)
    const stranger = t.withIdentity({ subject: 'user_other', name: 'Друг' })
    await stranger.mutation(api.bills.create, {})

    await expect(
      stranger.mutation(api.receiptScan.undoImport, {
        billId: bill.billId,
        receiptId: receipt.receiptId,
        lines,
      }),
    ).rejects.toThrow()
    expect(await linesOf(bill)).toHaveLength(3)
  })

  it("leaves another bill's lines alone", async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const other = await seedBill(t)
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
  })
})

describe('scanning one of several receipt photos', () => {
  it('reads the receipt the Host picked', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    await addReceipt(t, bill)
    const second = await addReceipt(t, bill)

    await bill.host.mutation(api.receiptScan.startScan, {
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
  })

  it("never reads another bill's receipt", async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    await addReceipt(t, bill)
    const other = await seedBill(t)
    const othersReceipt = await addReceipt(t, other)

    await expect(
      bill.host.mutation(api.receiptScan.startScan, {
        billId: bill.billId,
        receiptId: othersReceipt.receiptId,
      }),
    ).rejects.toThrow(BILL_RECEIPT_MESSAGES.notFound)
  })

  it('reading a receipt again replaces only its own scan', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const first = await addReceipt(t, bill)
    const second = await addReceipt(t, bill)
    const firstRead = await bill.host.mutation(api.receiptScan.startScan, {
      billId: bill.billId,
      receiptId: first.receiptId,
    })
    await t.run((ctx) => ctx.db.patch(firstRead, { status: 'failed' }))
    const secondRead = await bill.host.mutation(api.receiptScan.startScan, {
      billId: bill.billId,
      receiptId: second.receiptId,
    })
    await t.run((ctx) => ctx.db.patch(secondRead, { status: 'failed' }))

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
})

describe('at most one read waits for its check per bill', () => {
  it('refuses to read another photo while photo 1’s read waits, naming it', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const first = await addReceipt(t, bill)
    const second = await addReceipt(t, bill)
    const waiting = await insertDoneScan(t, bill.billId, first.storageId, {
      receiptId: first.receiptId,
    })
    await expect(
      bill.host.mutation(api.receiptScan.startScan, {
        billId: bill.billId,
        receiptId: second.receiptId,
      }),
    ).rejects.toThrow('Първо провери редовете на бележка 1.')
    // Nothing spent, nothing replaced: photo 1's read still waits.
    expect(await t.run((ctx) => ctx.db.get(waiting))).not.toBeNull()
    const scans = await t.run((ctx) => ctx.db.query('receiptScans').collect())
    expect(scans.map((scan) => scan._id)).toEqual([waiting])
  })

  it('makes two closed checks at once impossible, also for a photo read before', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const first = await addReceipt(t, bill)
    const second = await addReceipt(t, bill)
    const third = await addReceipt(t, bill)
    await importReceipt(t, bill, third, 'add', ['Шопска'])
    // Photo 1's read is not trusted; its check is closed.
    await insertDoneScan(t, bill.billId, first.storageId, {
      receiptId: first.receiptId,
    })
    for (const receipt of [second, third]) {
      await expect(
        bill.host.mutation(api.receiptScan.startScan, {
          billId: bill.billId,
          receiptId: receipt.receiptId,
        }),
      ).rejects.toThrow('Първо провери редовете на бележка 1.')
    }
  })

  it('reads the next photo once the waiting read is turned down', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const first = await addReceipt(t, bill)
    const second = await addReceipt(t, bill)
    const waiting = await insertDoneScan(t, bill.billId, first.storageId, {
      receiptId: first.receiptId,
    })
    await bill.host.mutation(api.receiptScan.dismissScan, { scanId: waiting })
    await expect(
      bill.host.mutation(api.receiptScan.startScan, {
        billId: bill.billId,
        receiptId: second.receiptId,
      }),
    ).resolves.toBeDefined()
  })

  it('reads the next photo once the waiting read’s lines go in', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const first = await addReceipt(t, bill)
    const second = await addReceipt(t, bill)
    await importReceipt(t, bill, first, 'add', ['Шопска'])
    await expect(
      bill.host.mutation(api.receiptScan.startScan, {
        billId: bill.billId,
        receiptId: second.receiptId,
      }),
    ).resolves.toBeDefined()
  })

  it('lets the waiting photo itself be read again (its read is replaced)', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const first = await addReceipt(t, bill)
    await addReceipt(t, bill)
    const waiting = await insertDoneScan(t, bill.billId, first.storageId, {
      receiptId: first.receiptId,
    })
    await bill.host.mutation(api.receiptScan.startScan, {
      billId: bill.billId,
      receiptId: first.receiptId,
    })
    expect(await t.run((ctx) => ctx.db.get(waiting))).toBeNull()
  })
})

describe('a read the Host turned down', () => {
  it('leaves the photo unread but no longer waiting, until it is read again', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const receipt = await addReceipt(t, bill)
    const scanId = await insertDoneScan(t, bill.billId, receipt.storageId, {
      receiptId: receipt.receiptId,
    })
    await bill.host.mutation(api.receiptScan.dismissScan, { scanId })
    const dismissed = await t.run((ctx) => ctx.db.get(receipt.receiptId))
    expect(dismissed?.dismissedAt).toBeTypeOf('number')
    expect(dismissed?.importedAt).toBeUndefined()

    await bill.host.mutation(api.receiptScan.startScan, {
      billId: bill.billId,
      receiptId: receipt.receiptId,
    })
    const again = await t.run((ctx) => ctx.db.get(receipt.receiptId))
    expect(again?.dismissedAt).toBeUndefined()
  })

  it('is no longer turned down once lines from a later read go in', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const receipt = await addReceipt(t, bill)
    const scanId = await insertDoneScan(t, bill.billId, receipt.storageId, {
      receiptId: receipt.receiptId,
    })
    await bill.host.mutation(api.receiptScan.dismissScan, { scanId })
    expect(
      (await t.run((ctx) => ctx.db.get(receipt.receiptId)))?.dismissedAt,
    ).toBeTypeOf('number')

    await importReceipt(t, bill, receipt, 'add', ['Шопска'])
    const imported = await t.run((ctx) => ctx.db.get(receipt.receiptId))
    expect(imported?.dismissedAt).toBeUndefined()
    expect(imported?.importedAt).toBeTypeOf('number')
  })
})

describe('„Не добавяй“ on a read again of a photo already read', () => {
  it('drops the read and leaves the photo read, not dropped', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const receipt = await addReceipt(t, bill)
    await importReceipt(t, bill, receipt, 'add', ['Шопска'])
    const before = await t.run((ctx) => ctx.db.get(receipt.receiptId))
    vi.advanceTimersByTime(1000)
    const again = await insertDoneScan(t, bill.billId, receipt.storageId, {
      receiptId: receipt.receiptId,
    })
    await bill.host.mutation(api.receiptScan.dismissScan, { scanId: again })
    const after = await t.run((ctx) => ctx.db.get(receipt.receiptId))
    expect(await t.run((ctx) => ctx.db.get(again))).toBeNull()
    expect(after?.dismissedAt).toBeUndefined()
    expect(after?.importedAt).toBe(before?.importedAt)
  })
})

describe('a read waiting for its check', () => {
  async function waitingOf(bill: {
    host: ReturnType<TestConvex['withIdentity']>
    billId: Id<'bills'>
  }) {
    const receipts = await bill.host.query(api.billReceipts.listReceipts, {
      billId: bill.billId,
    })
    return receipts.map((receipt) => receipt.waitingScanId ?? null)
  }

  it('stays named on its photo after a later read of another one fails', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const first = await addReceipt(t, bill)
    const second = await addReceipt(t, bill)
    const waiting = await insertDoneScan(t, bill.billId, first.storageId, {
      receiptId: first.receiptId,
    })
    // A later failed read of photo 2 (from before startScan held it).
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
  })

  it('is named on a photo already read when it was read again since', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const receipt = await addReceipt(t, bill)
    await importReceipt(t, bill, receipt, 'add', ['Шопска'])
    vi.advanceTimersByTime(1000)
    const again = await insertDoneScan(t, bill.billId, receipt.storageId, {
      receiptId: receipt.receiptId,
    })
    expect(await waitingOf(bill)).toEqual([again])
  })

  it('never names an old read, from before the photo’s last import', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const receipt = await addReceipt(t, bill)
    const old = await insertDoneScan(t, bill.billId, receipt.storageId, {
      receiptId: receipt.receiptId,
    })
    vi.advanceTimersByTime(1000)
    await t.run((ctx) =>
      ctx.db.patch(receipt.receiptId, { importedAt: Date.now() }),
    )
    expect(await t.run((ctx) => ctx.db.get(old))).not.toBeNull()
    expect(await waitingOf(bill)).toEqual([null])
  })

  it('is gone once its lines are added', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const receipt = await addReceipt(t, bill)
    await importReceipt(t, bill, receipt, 'add', ['Шопска'])
    expect(await waitingOf(bill)).toEqual([null])
  })
})

describe("importing one receipt's lines", () => {
  it('adds the lines after the others and remembers the receipt and its total', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    const receipt = await addReceipt(t, bill)

    await importReceipt(t, bill, receipt, 'add', ['Хляб', 'Мляко'], 1600)

    const lines = await linesOf(bill)
    expect(lines.map((line) => [line.name, line.receiptId])).toEqual([
      ['Бира', undefined],
      ['Хляб', receipt.receiptId],
      ['Мляко', receipt.receiptId],
    ])
    expect(await t.run((ctx) => ctx.db.get(receipt.receiptId))).toMatchObject({
      importedAt: Date.now(),
      receiptTotalCents: 1600,
    })
  })

  it("scanning a receipt again swaps only that receipt's lines and their Units", async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const shopA = await addReceipt(t, bill)
    const shopB = await addReceipt(t, bill)
    await importReceipt(t, bill, shopA, 'add', ['Хляб', 'Мляко'], 1600)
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

  it('replacing every line forgets that the other receipts were imported', async () => {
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
  })

  it("cannot swap a receipt's lines from a scan that names no receipt", async () => {
    // Scans from before several receipts per bill, until the cleanup drops them.
    const t = setupConvex()
    const bill = await seedBill(t)
    const scanId = await insertDoneScan(t, bill.billId, await storeReceipt(t))

    await expect(
      bill.host.mutation(api.receiptScan.importScannedItems, {
        scanId,
        mode: 'replaceReceipt',
        selectedIndexes: [0],
        updateRestaurantName: false,
      }),
    ).rejects.toThrow(BILL_RECEIPT_MESSAGES.noReceiptToReplace)
    expect(await linesOf(bill)).toHaveLength(1)
  })
})

describe('reading a receipt photo', () => {
  async function scanStoredPhoto(t: TestConvex, photo: Blob) {
    const host = t.withIdentity(HOST_IDENTITY)
    const billId = await host.mutation(api.bills.create, {})
    // Not through `addReceipt`: a receipt from before it checked the file.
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

  it('turns down a photo Gemini cannot take without calling it', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key')
    const gemini = vi.fn()
    vi.stubGlobal('fetch', gemini)
    const t = setupConvex()

    const huge = await scanStoredPhoto(
      t,
      new Blob([new Uint8Array(RECEIPT_IMAGE_MAX_BYTES + 1)], {
        type: 'image/jpeg',
      }),
    )
    const drawing = await scanStoredPhoto(
      t,
      new Blob(['<svg/>'.padEnd(RECEIPT_SCAN_MIN_BYTES)], {
        type: 'image/svg+xml',
      }),
    )

    expect(huge).toMatchObject({
      status: 'failed',
      errorMessage: RECEIPT_IMAGE_MESSAGES.tooLarge,
    })
    expect(drawing).toMatchObject({
      status: 'failed',
      errorMessage: RECEIPT_IMAGE_MESSAGES.unsupported,
    })
    expect(gemini).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('tells the Host in Bulgarian when Gemini fails, not the raw API error', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key')
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response('{"error":{"code":400}}', { status: 400 }),
      ),
    )
    const t = setupConvex()

    const scan = await scanStoredPhoto(t, receiptPhoto())

    expect(scan).toMatchObject({
      status: 'failed',
      errorMessage: RECEIPT_IMAGE_MESSAGES.scanFailed,
    })
    vi.unstubAllGlobals()
  })
})
