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

/**
 * The rate for a receipt's currency: the lev's fixed one, else today's from
 * the ECB. Null when there is none (a currency it does not list, no answer and
 * nothing recent kept): the Host is asked then. Never throws.
 */
export async function receiptRate(
  ctx: ActionCtx,
  currency: string,
): Promise<ReceiptRate | null> {
  const fixed = knownRate(currency, null)
  if (fixed || !currency) return fixed

  const kept = await ctx.runQuery(internal.exchangeRates.getInternal, {})
  const age = kept ? Date.now() - kept.fetchedAt : Infinity
  if (kept && age < FRESH_MS) return knownRate(currency, kept)

  const fetched = await fetchEcbRates()
  if (fetched) {
    await ctx.runMutation(internal.exchangeRates.store, fetched)
    return knownRate(currency, fetched)
  }
  return kept && age < USABLE_MS ? knownRate(currency, kept) : null
}
