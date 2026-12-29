// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from './_generated/api'
import { HOST_IDENTITY, setupConvex, uploadFile } from './test.setup'
import type { TestConvex } from './test.setup'
import { RECEIPT_SCAN_MIN_BYTES } from '../shared/receipt-image'
import type { RawReceipt } from '../shared/receipt-read'
import {
  scanLinesTotalCents,
  scanTotalsGapCents,
} from '../shared/receipt-scan-trust'

beforeEach(() => {
  vi.stubEnv('GEMINI_API_KEY', 'test-key')
  vi.useFakeTimers()
  vi.setSystemTime(Date.UTC(2026, 11, 28, 18))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const DAY_MS = 24 * 60 * 60 * 1000

/** What Gemini and the ECB answer; `null` is an ECB that does not. */
const world: { receipt: RawReceipt; gbp: number | null; ecbCalls: number } = {
  receipt: { items: [] },
  gbp: 0.8,
  ecbCalls: 0,
}

beforeEach(() => {
  world.gbp = 0.8
  world.ecbCalls = 0
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (!url.startsWith('https://www.ecb.europa.eu/')) {
        const text = JSON.stringify(world.receipt)
        return Promise.resolve(
          Response.json({ candidates: [{ content: { parts: [{ text }] } }] }),
        )
      }
      world.ecbCalls += 1
      return world.gbp === null
        ? Promise.reject(new Error('timeout'))
        : Promise.resolve(
            new Response(
              `<Cube time='2026-12-28'><Cube currency='GBP' rate='${world.gbp}'/></Cube>`,
            ),
          )
    }),
  )
})

const line = (name: string, unitPrice: number, quantity = 1) => ({
  name,
  quantity,
  unitPrice,
  lineTotal: unitPrice * quantity,
  confidence: 'high' as const,
})

async function photo(t: TestConvex) {
  return await uploadFile(
    t,
    new Blob([new Uint8Array(RECEIPT_SCAN_MIN_BYTES)], { type: 'image/jpeg' }),
  )
}

async function finishReads(t: TestConvex) {
  vi.advanceTimersByTime(0)
  await t.finishInProgressScheduledFunctions()
}

async function newBill(t: TestConvex) {
  const host = t.withIdentity(HOST_IDENTITY)
  const billId = await host.mutation(api.bills.create, {})
  const read = async (receipt: RawReceipt) => {
    world.receipt = receipt
    const receiptId = await host.mutation(api.billReceipts.addReceipt, {
      billId,
      storageId: await photo(t),
    })
    await host.mutation(api.receiptScan.startScan, { billId, receiptId })
    await finishReads(t)
    const scan = await host.query(api.receiptScan.getLatestScan, { billId })
    if (scan?.status !== 'done') throw new Error(scan?.errorMessage)
    return scan
  }
  const importAll = (
    scan: Awaited<ReturnType<typeof read>>,
    extra: {
      rate?: { currency: string; perEur: number }
      items?: { name: string; unitPriceCents: number; quantity: number }[]
    } = {},
  ) =>
    host.mutation(api.receiptScan.importScannedItems, {
      scanId: scan._id,
      mode: 'add',
      selectedIndexes: (scan.extractedItems ?? []).map((_, index) => index),
      updateRestaurantName: false,
      discountCents: scan.discountCents ?? 0,
      serviceCents: scan.serviceCents ?? 0,
      ...extra,
    })
  const receipts = () => host.query(api.billReceipts.listReceipts, { billId })
  return { host, billId, read, importAll, receipts }
}

const POUNDS: RawReceipt = {
  currency: 'GBP',
  receiptTotal: 43.6,
  service: 4,
  items: [line('Fish and chips', 13.2, 3)],
}

describe('a receipt in another currency', () => {
  it('is read in euro, its own amounts and the rate beside them', async () => {
    const bill = await newBill(setupConvex())
    const scan = await bill.read(POUNDS)
    expect(scan).toMatchObject({
      extractedItems: [{ unitPriceCents: 1650, quantity: 3 }],
      receiptTotalCents: 5450,
      serviceCents: 500,
      totalsMismatch: false,
      foreign: {
        currency: 'GBP',
        perEur: 0.8,
        rateSource: 'ecb',
        rateDate: '2026-12-28',
        items: [{ unitPriceCents: 1320, quantity: 3 }],
        receiptTotal: 4360,
        service: 400,
      },
    })
  })

  it('in leva uses the fixed rate, asks nobody and adds up to the cent', async () => {
    const bill = await newBill(setupConvex())
    const scan = await bill.read({
      currency: 'BGN',
      receiptTotal: 42,
      items: [line('Кола', 3.5, 12)],
    })
    expect(world.ecbCalls).toBe(0)
    expect(scan.foreign).toMatchObject({ perEur: 1.95583, rateSource: 'fixed' })
    expect(scan.receiptTotalCents).toBe(2147)
    expect(
      scanTotalsGapCents(
        scanLinesTotalCents(scan.extractedItems ?? []),
        scan.receiptTotalCents,
      ),
    ).toBe(0)
  })

  it('with no rate never passes a number for euro', async () => {
    world.gbp = null
    const bill = await newBill(setupConvex())
    const scan = await bill.read(POUNDS)
    expect(scan.extractedItems).toMatchObject([
      { name: 'Fish and chips', unitPriceCents: 0, quantity: 3 },
    ])
    expect(scan.receiptTotalCents).toBeUndefined()
    expect(scan.serviceCents).toBe(0)
    expect(scan.foreign).toMatchObject({ currency: 'GBP', receiptTotal: 4360 })
    expect(scan.foreign?.perEur).toBeUndefined()
    await expect(bill.importAll(scan)).rejects.toThrow('не е в евро')
  })

  it('in euro stays as it was', async () => {
    const bill = await newBill(setupConvex())
    const scan = await bill.read({ ...POUNDS, currency: 'EUR' })
    expect(scan.receiptTotalCents).toBe(4360)
    expect(scan.foreign).toBeUndefined()
    expect(world.ecbCalls).toBe(0)
  })

  it('is read for a quick bill the same way', async () => {
    const t = setupConvex()
    const host = t.withIdentity(HOST_IDENTITY)
    world.receipt = POUNDS
    const started = await host.mutation(api.quickScan.start, {
      storageId: await photo(t),
    })
    if (!started.ok) throw new Error(started.message)
    await finishReads(t)
    expect(
      await host.query(api.quickScan.get, { scanId: started.scanId }),
    ).toMatchObject({
      status: 'done',
      items: [{ unitPriceCents: 1650 }],
      receiptTotalCents: 5450,
      foreign: { currency: 'GBP', perEur: 0.8, receiptTotal: 4360 },
    })
  })
})

describe('the ECB rates kept on the server', () => {
  it('are fetched once for receipts read within hours', async () => {
    const t = setupConvex()
    const first = await (await newBill(t)).read(POUNDS)
    world.gbp = 0.9
    const second = await (await newBill(t)).read(POUNDS)
    expect(world.ecbCalls).toBe(1)
    expect(second.foreign?.perEur).toBe(first.foreign?.perEur)

    vi.advanceTimersByTime(DAY_MS)
    const nextDay = await (await newBill(t)).read(POUNDS)
    expect(nextDay.foreign?.perEur).toBe(0.9)
    expect(
      await t.run((ctx) => ctx.db.query('exchangeRates').collect()),
    ).toHaveLength(1)
  })

  it('serve for some days while the ECB does not answer, then no more', async () => {
    const t = setupConvex()
    await (await newBill(t)).read(POUNDS)
    world.gbp = null
    vi.advanceTimersByTime(3 * DAY_MS)
    const holiday = await (await newBill(t)).read(POUNDS)
    expect(holiday.foreign).toMatchObject({
      perEur: 0.8,
      rateDate: '2026-12-28',
    })
    vi.advanceTimersByTime(5 * DAY_MS)
    const later = await (await newBill(t)).read(POUNDS)
    expect(later.foreign?.perEur).toBeUndefined()
  })

  it('are fetched when the Host picks a currency by hand, before any read', async () => {
    const t = setupConvex()
    const host = t.withIdentity(HOST_IDENTITY)
    await host.mutation(api.bills.create, {})
    const list = { date: '2026-12-28', rates: { GBP: 0.8 } }
    expect(await host.action(api.exchangeRates.forHost, {})).toEqual(list)
    expect(await host.action(api.exchangeRates.forHost, {})).toEqual(list)
    expect(world.ecbCalls).toBe(1)
  })

  it('are as old for a currency picked by hand as for a read, never older', async () => {
    const t = setupConvex()
    const host = t.withIdentity(HOST_IDENTITY)
    await (await newBill(t)).read(POUNDS)
    world.gbp = null
    vi.advanceTimersByTime(6 * DAY_MS)
    expect(await host.action(api.exchangeRates.forHost, {})).toMatchObject({
      date: '2026-12-28',
    })
    vi.advanceTimersByTime(2 * DAY_MS)
    expect(await host.action(api.exchangeRates.forHost, {})).toBeNull()
  })

  it('are for a signed-in Host only', async () => {
    const t = setupConvex()
    await expect(t.action(api.exchangeRates.forHost, {})).rejects.toThrow()
    expect(world.ecbCalls).toBe(0)
  })
})

describe('what stays with the bill', () => {
  it('is the rate and its date, whatever the rate does later', async () => {
    const t = setupConvex()
    const bill = await newBill(t)
    await bill.importAll(await bill.read(POUNDS))
    await t.mutation(internal.exchangeRates.store, {
      date: '2026-12-29',
      rates: { GBP: 0.5 },
    })
    expect(await bill.receipts()).toMatchObject([
      {
        receiptTotalCents: 5450,
        foreign: {
          currency: 'GBP',
          perEur: 0.8,
          rateSource: 'ecb',
          rateDate: '2026-12-28',
          receiptTotal: 4360,
        },
      },
    ])
    const { items } = await bill.host.query(api.bills.get, {
      billId: bill.billId,
    })
    expect(items).toMatchObject([{ unitPriceCents: 1650, quantity: 3 }])
  })

  it('is the Host’s own rate when they corrected it', async () => {
    const bill = await newBill(setupConvex())
    const scan = await bill.read(POUNDS)
    await bill.importAll(scan, {
      rate: { currency: 'GBP', perEur: 1 },
      items: [{ name: 'Fish and chips', unitPriceCents: 1320, quantity: 3 }],
    })
    const [receipt] = await bill.receipts()
    expect(receipt).toMatchObject({
      receiptTotalCents: 4360,
      foreign: { perEur: 1, rateSource: 'host' },
    })
    expect(receipt.foreign?.rateDate).toBeUndefined()
  })

  it('names the law or the ECB when the Host only corrects the currency', async () => {
    const bill = await newBill(setupConvex())
    const scan = await bill.read(POUNDS)
    await bill.importAll(scan, { rate: { currency: 'BGN', perEur: 1.95583 } })
    expect((await bill.receipts())[0].foreign).toMatchObject({
      currency: 'BGN',
      rateSource: 'fixed',
    })
  })

  it('is not called the ECB’s once the kept list is too old', async () => {
    const t = setupConvex()
    const bill = await newBill(t)
    const scan = await bill.read({ ...POUNDS, currency: 'RSD' })
    vi.advanceTimersByTime(8 * DAY_MS)
    await bill.importAll(scan, { rate: { currency: 'GBP', perEur: 0.8 } })
    const [receipt] = await bill.receipts()
    expect(receipt.foreign).toMatchObject({ perEur: 0.8, rateSource: 'host' })
    expect(receipt.foreign?.rateDate).toBeUndefined()
  })

  it('is the currency the Host names for a receipt that names none', async () => {
    const bill = await newBill(setupConvex())
    const scan = await bill.read({ ...POUNDS, currency: undefined })
    expect(scan.foreign).toBeUndefined()
    await bill.importAll(scan, {
      rate: { currency: 'BGN', perEur: 1.95583 },
      items: [{ name: 'Fish and chips', unitPriceCents: 675, quantity: 3 }],
    })
    expect(await bill.receipts()).toMatchObject([
      {
        receiptTotalCents: 2229,
        foreign: {
          currency: 'BGN',
          perEur: 1.95583,
          rateSource: 'fixed',
          receiptTotal: 4360,
        },
      },
    ])
  })

  it('is no currency at all once the Host says it was in euro', async () => {
    const bill = await newBill(setupConvex())
    const scan = await bill.read(POUNDS)
    await bill.importAll(scan, { rate: { currency: 'EUR', perEur: 1 } })
    const [receipt] = await bill.receipts()
    expect(receipt.receiptTotalCents).toBe(4360)
    expect(receipt.foreign).toBeUndefined()
  })

  it('has no euro total when the Host typed the prices themselves', async () => {
    world.gbp = null
    const bill = await newBill(setupConvex())
    const scan = await bill.read(POUNDS)
    await bill.importAll(scan, {
      items: [{ name: 'Fish and chips', unitPriceCents: 1700, quantity: 3 }],
    })
    const [receipt] = await bill.receipts()
    expect(receipt.receiptTotalCents).toBeUndefined()
    expect(receipt.foreign).toEqual({ currency: 'GBP', receiptTotal: 4360 })
  })

  it.each([0, -1, Number.NaN, 1e12])(
    'is never a rate of %s',
    async (perEur) => {
      const bill = await newBill(setupConvex())
      const scan = await bill.read(POUNDS)
      await expect(
        bill.importAll(scan, { rate: { currency: 'GBP', perEur } }),
      ).rejects.toThrow('Невалиден курс.')
    },
  )

  it('goes when the lines are taken off again', async () => {
    const bill = await newBill(setupConvex())
    const { lines } = await bill.importAll(await bill.read(POUNDS))
    const [{ _id: receiptId }] = await bill.receipts()
    await bill.host.mutation(api.receiptScan.undoImport, {
      billId: bill.billId,
      receiptId,
      lines,
    })
    expect((await bill.receipts())[0].foreign).toBeUndefined()
  })
})
