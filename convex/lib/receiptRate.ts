import { internal } from '../_generated/api'
import type { ActionCtx } from '../_generated/server'
import { knownRate, parseEcbRates } from '../../shared/receipt-currency'
import type { EcbRates, ReceiptRate } from '../../shared/receipt-currency'

/** The ECB's daily reference rates: open to all, no key. */
const ECB_DAILY_URL =
  'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml'
/** On top of the Gemini call, still within a read's window. */
const ECB_TIMEOUT_MS = 6_000
/** The list changes once a working day. */
const FRESH_MS = 6 * 60 * 60 * 1000
/** While the ECB does not answer, a list this old still serves (holidays). */
const USABLE_MS = 7 * 24 * 60 * 60 * 1000

async function fetchEcbRates(): Promise<EcbRates | null> {
  try {
    const response = await fetch(ECB_DAILY_URL, {
      signal: AbortSignal.timeout(ECB_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`ECB answered ${response.status}`)
    const rates = parseEcbRates(await response.text())
    if (!rates) throw new Error('ECB list not understood')
    return rates
  } catch (error) {
    console.error('Exchange rates not fetched', error)
    return null
  }
}

/** Whether a kept list may still price a receipt, a read's or one by hand. */
export function isUsableList(fetchedAt: number, now: number): boolean {
  return now - fetchedAt < USABLE_MS
}

/**
 * The ECB's list as of today: the kept one while fresh, else fetched and kept.
 * While the ECB does not answer, a recent one still serves; else null, and
 * the Host is asked for the rate. Never throws.
 */
export async function usableEcbRates(ctx: ActionCtx): Promise<EcbRates | null> {
  const kept = await ctx.runQuery(internal.exchangeRates.getInternal, {})
  const now = Date.now()
  if (kept && now - kept.fetchedAt < FRESH_MS) return listOf(kept)

  const fetched = await fetchEcbRates()
  if (fetched) {
    await ctx.runMutation(internal.exchangeRates.store, fetched)
    return fetched
  }
  return kept && isUsableList(kept.fetchedAt, now) ? listOf(kept) : null
}

function listOf({ date, rates }: EcbRates): EcbRates {
  return { date, rates }
}

/**
 * The rate for a receipt's currency: the lev's fixed one, else the ECB's.
 * Null for a currency it does not list, or with no usable list.
 */
export async function receiptRate(
  ctx: ActionCtx,
  currency: string,
): Promise<ReceiptRate | null> {
  const fixed = knownRate(currency, null)
  if (fixed || !currency) return fixed
  return knownRate(currency, await usableEcbRates(ctx))
}
