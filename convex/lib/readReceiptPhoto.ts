import type { Id } from '../_generated/dataModel'
import type { ActionCtx } from '../_generated/server'
import { scanReceiptImage } from './geminiReceipt'
import {
  RECEIPT_IMAGE_MESSAGES,
  receiptImageProblem,
} from '../../shared/receipt-image'
import { receiptRate } from './receiptRate'
import {
  convertForeignRead,
  currencyFromScan,
} from '../../shared/receipt-currency'
import type { ForeignRead, ReceiptRate } from '../../shared/receipt-currency'
import { receiptFromRead } from '../../shared/receipt-read'
import type { RawReceipt, ReceiptRead } from '../../shared/receipt-read'
import {
  scanLinesTotalCents,
  scanTotalsGapCents,
} from '../../shared/receipt-scan-trust'

/** The amounts in euro, and beside them what a foreign receipt says. */
type EurRead = ReceiptRead & { foreign?: ForeignRead }

export type ReceiptReading =
  | (EurRead & {
      ok: true
      itemsTotalCents: number
      totalsMismatch: boolean
    })
  | { ok: false; errorMessage: string }

/**
 * A receipt in another currency, in euro at `rate`. With no rate its lines
 * have no price and it has no total: a number in another currency must never
 * pass for euro, on a phone with an older version of the app either.
 */
export function foreignRead(
  raw: RawReceipt,
  currency: string,
  rate: ReceiptRate | null,
): EurRead {
  const {
    restaurantName,
    receiptTotalCents,
    discountCents,
    serviceCents,
    items,
  } = receiptFromRead(raw, {
    perEur: rate?.perEur,
    maxCents: Number.MAX_SAFE_INTEGER,
  })
  const foreign: ForeignRead = {
    currency,
    ...(rate
      ? {
          perEur: rate.perEur,
          rateSource: rate.source,
          ...(rate.date !== undefined ? { rateDate: rate.date } : {}),
        }
      : {}),
    items,
    ...(receiptTotalCents !== undefined
      ? { receiptTotal: receiptTotalCents }
      : {}),
    discount: discountCents,
    service: serviceCents,
  }
  const name = restaurantName !== undefined ? { restaurantName } : {}
  if (!rate) {
    return {
      ...name,
      foreign,
      items: items.map((item) => ({ ...item, unitPriceCents: 0 })),
      discountCents: 0,
      serviceCents: 0,
    }
  }
  const converted = convertForeignRead(foreign, rate.perEur)
  return {
    ...name,
    foreign,
    items: converted.items.map(({ from: _from, ...item }) => item),
    ...(converted.receiptTotalCents !== undefined
      ? { receiptTotalCents: converted.receiptTotalCents }
      : {}),
    discountCents: converted.discountCents,
    serviceCents: converted.serviceCents,
  }
}

/**
 * Read a stored receipt photo with Gemini. Never throws: a failure comes back
 * as the message the Host sees. `onProcessing` runs once the photo passed the
 * checks that need no download, right before the call that costs money.
 */
export async function readReceiptPhoto(
  ctx: ActionCtx,
  {
    storageId,
    photo,
    onProcessing,
  }: {
    storageId: Id<'_storage'>
    photo: { size: number; contentType?: string } | null
    onProcessing: () => Promise<unknown>
  },
): Promise<ReceiptReading> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    return { ok: false, errorMessage: 'AI не е конфигуриран (GEMINI_API_KEY)' }
  }

  // Gemini would refuse these anyway: say why instead of spending a call.
  // The stored size is known before downloading; the type may only be
  // known from the download itself, so the check repeats below.
  const storedProblem = photo
    ? receiptImageProblem({
        size: photo.size,
        type: photo.contentType ?? 'image/jpeg',
      })
    : null
  if (storedProblem) return { ok: false, errorMessage: storedProblem }

  try {
    await onProcessing()
    const blob = await ctx.storage.get(storageId)
    if (!blob) throw new Error('Receipt image not found')
    const mimeType = blob.type || 'image/jpeg'
    const problem = receiptImageProblem({ size: blob.size, type: mimeType })
    if (problem) return { ok: false, errorMessage: problem }
    const buffer = Buffer.from(await blob.arrayBuffer())
    const base64 = buffer.toString('base64')

    const raw = await scanReceiptImage(apiKey, base64, mimeType)
    const currency = currencyFromScan(raw.currency)
    const result =
      currency === 'EUR'
        ? receiptFromRead(raw)
        : foreignRead(raw, currency, await receiptRate(ctx, currency))
    const itemsTotalCents = scanLinesTotalCents(result.items)
    return {
      ok: true,
      ...result,
      itemsTotalCents,
      totalsMismatch:
        scanTotalsGapCents(
          itemsTotalCents,
          result.receiptTotalCents,
          result,
        ) !== 0,
    }
  } catch (e) {
    // The Host sees this message; the API's own error is for the logs.
    console.error('Receipt scan failed', e)
    return { ok: false, errorMessage: RECEIPT_IMAGE_MESSAGES.scanFailed }
  }
}
