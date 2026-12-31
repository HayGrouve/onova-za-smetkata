// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from './_generated/api'
import { HOST_IDENTITY, setupConvex, uploadFile } from './test.setup'
import type { TestConvex } from './test.setup'
import { RECEIPT_SCAN_MIN_BYTES } from '../shared/receipt-image'
import type { RawReceipt } from '../shared/receipt-read'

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

describe('receipt currency on the server', () => {
  it('converts foreign receipts via ECB or fixed BGN rate, leaves EUR untouched, and works for quickScan', async () => {
    const t = setupConvex()

    // BGN uses fixed rate without calling ECB.
    const bgn = await (
      await newBill(t)
    ).read({
      currency: 'BGN',
      receiptTotal: 42,
      items: [line('Кола', 3.5, 12)],
    })
    expect(world.ecbCalls).toBe(0)
    expect(bgn.receiptTotalCents).toBe(2147)
    expect(bgn.foreign).toMatchObject({ perEur: 1.95583, rateSource: 'fixed' })

    // EUR stays untouched without calling ECB.
    const eur = await (await newBill(t)).read({ ...POUNDS, currency: 'EUR' })
    expect(eur.receiptTotalCents).toBe(4360)
    expect(eur.foreign).toBeUndefined()
    expect(world.ecbCalls).toBe(0)

    // GBP fetches ECB rate and converts lines, service, and total.
    const gbpBill = await newBill(t)
    const gbp = await gbpBill.read(POUNDS)
    expect(gbp).toMatchObject({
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

    // quickScan converts foreign receipts the same way.
    world.receipt = POUNDS
    const started = await gbpBill.host.mutation(api.quickScan.start, {
      storageId: await photo(t),
    })
    if (!started.ok) throw new Error(started.message)
    await finishReads(t)
    expect(
      await gbpBill.host.query(api.quickScan.get, { scanId: started.scanId }),
    ).toMatchObject({
      status: 'done',
      items: [{ unitPriceCents: 1650 }],
      receiptTotalCents: 5450,
      foreign: { currency: 'GBP', perEur: 0.8, receiptTotal: 4360 },
    })
  })

  it('leaves euro amounts unset when no rate is available, blocking raw import unless Host supplies EUR prices', async () => {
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

    // Host typing EUR item prices succeeds without inventing a euro receipt total.
    await bill.importAll(scan, {
      items: [{ name: 'Fish and chips', unitPriceCents: 1700, quantity: 3 }],
    })
    const [receipt] = await bill.receipts()
    expect(receipt.receiptTotalCents).toBeUndefined()
    expect(receipt.foreign).toEqual({ currency: 'GBP', receiptTotal: 4360 })
  })

  it('caches ECB rates within hours, refreshes next day in one row, and falls back while fresh before expiring', async () => {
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

    // When ECB is unreachable, cached rates still serve for a few days, then expire.
    world.gbp = null
    vi.advanceTimersByTime(3 * DAY_MS)
    const holiday = await (await newBill(t)).read(POUNDS)
    expect(holiday.foreign).toMatchObject({
      perEur: 0.9,
      rateDate: '2026-12-28',
    })
    vi.advanceTimersByTime(5 * DAY_MS)
    const expired = await (await newBill(t)).read(POUNDS)
    expect(expired.foreign?.perEur).toBeUndefined()
  })

  it('forHost requires a signed-in Host, caches ECB rates, and expires stale rates', async () => {
    const t = setupConvex()
    await expect(t.action(api.exchangeRates.forHost, {})).rejects.toThrow()
    expect(world.ecbCalls).toBe(0)

    const host = t.withIdentity(HOST_IDENTITY)
    await host.mutation(api.bills.create, {})
    const expected = { date: '2026-12-28', rates: { GBP: 0.8 } }
    expect(await host.action(api.exchangeRates.forHost, {})).toEqual(expected)
    expect(await host.action(api.exchangeRates.forHost, {})).toEqual(expected)
    expect(world.ecbCalls).toBe(1)

    world.gbp = null
    vi.advanceTimersByTime(6 * DAY_MS)
    expect(await host.action(api.exchangeRates.forHost, {})).toMatchObject({
      date: '2026-12-28',
    })
    vi.advanceTimersByTime(2 * DAY_MS)
    expect(await host.action(api.exchangeRates.forHost, {})).toBeNull()
  })

  it('freezes the imported rate snapshot regardless of future ECB updates and clears it on undoImport', async () => {
    const t = setupConvex()
    const bill = await newBill(t)
    const { lines } = await bill.importAll(await bill.read(POUNDS))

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

    const [{ _id: receiptId }] = await bill.receipts()
    await bill.host.mutation(api.receiptScan.undoImport, {
      billId: bill.billId,
      receiptId,
      lines,
    })
    expect((await bill.receipts())[0].foreign).toBeUndefined()
  })

  it('records Host rate/currency overrides (manual rate, fixed currency, stale ECB, unnamed currency, and EUR override)', async () => {
    // 1. Host enters custom rate -> rateSource: 'host', no rateDate.
    const b1 = await newBill(setupConvex())
    await b1.importAll(await b1.read(POUNDS), {
      rate: { currency: 'GBP', perEur: 1 },
      items: [{ name: 'Fish and chips', unitPriceCents: 1320, quantity: 3 }],
    })
    const [r1] = await b1.receipts()
    expect(r1).toMatchObject({
      receiptTotalCents: 4360,
      foreign: { perEur: 1, rateSource: 'host' },
    })
    expect(r1.foreign?.rateDate).toBeUndefined()

    // 2. Host changes currency to BGN -> attributed to fixed law rate.
    const b2 = await newBill(setupConvex())
    await b2.importAll(await b2.read(POUNDS), {
      rate: { currency: 'BGN', perEur: 1.95583 },
    })
    expect((await b2.receipts())[0].foreign).toMatchObject({
      currency: 'BGN',
      rateSource: 'fixed',
    })

    // 3. Stale cached ECB table (>7d) is not attributed to ECB.
    const t3 = setupConvex()
    const b3 = await newBill(t3)
    const rsdScan = await b3.read({ ...POUNDS, currency: 'RSD' })
    vi.advanceTimersByTime(8 * DAY_MS)
    await b3.importAll(rsdScan, { rate: { currency: 'GBP', perEur: 0.8 } })
    const [r3] = await b3.receipts()
    expect(r3.foreign).toMatchObject({ perEur: 0.8, rateSource: 'host' })
    expect(r3.foreign?.rateDate).toBeUndefined()

    // 4. Receipt with no currency -> Host names BGN -> converts and records foreign.
    const b4 = await newBill(setupConvex())
    const unnamed = await b4.read({ ...POUNDS, currency: undefined })
    expect(unnamed.foreign).toBeUndefined()
    await b4.importAll(unnamed, {
      rate: { currency: 'BGN', perEur: 1.95583 },
      items: [{ name: 'Fish and chips', unitPriceCents: 675, quantity: 3 }],
    })
    expect(await b4.receipts()).toMatchObject([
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

    // 5. Host says a foreign receipt was actually EUR -> clears foreign metadata.
    const b5 = await newBill(setupConvex())
    await b5.importAll(await b5.read(POUNDS), {
      rate: { currency: 'EUR', perEur: 1 },
    })
    const [r5] = await b5.receipts()
    expect(r5.receiptTotalCents).toBe(4360)
    expect(r5.foreign).toBeUndefined()
  })

  it('rejects non-positive, NaN, and out-of-range exchange rates on import', async () => {
    const bill = await newBill(setupConvex())
    const scan = await bill.read(POUNDS)
    for (const perEur of [0, -1, Number.NaN, 1e12]) {
      await expect(
        bill.importAll(scan, { rate: { currency: 'GBP', perEur } }),
      ).rejects.toThrow('Невалиден курс.')
    }
  })
})
