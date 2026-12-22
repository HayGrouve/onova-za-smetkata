import { reconcileReceiptExtras } from './receipt-extras'
import { scanLinesTotalCents } from './receipt-scan-trust'
import type { ScannedLine } from './receipt-scan-trust'
import {
  EUR_CENTS_MAX,
  ITEM_NAME_MAX,
  QUANTITY_MAX,
} from './validation/constants'

/** A line as the model copies it off the paper, numbers in euro. */
export interface RawReceiptLine {
  name: string
  /** The number in front of the price: portions, or a weight (0,420). */
  quantity: number
  /** The unit printed after it, for what is sold by weight. */
  quantityUnit?: string
  unitPriceEur: number
  /** What the receipt charges for the line. */
  lineTotalEur?: number
  confidence: 'high' | 'low'
}

export interface RawReceipt {
  restaurantName?: string
  receiptTotalEur?: number
  discountEur?: number
  serviceEur?: number
  items: RawReceiptLine[]
}

export interface ReceiptRead {
  restaurantName?: string
  receiptTotalCents?: number
  discountCents: number
  serviceCents: number
  items: ScannedLine[]
}

function toCents(eur: number | undefined): number {
  const cents = Math.round((eur ?? 0) * 100)
  return Number.isFinite(cents) ? cents : 0
}

function isWholeCount(quantity: number): boolean {
  return (
    quantity >= 1 &&
    quantity <= QUANTITY_MAX &&
    Math.abs(quantity - Math.round(quantity)) < 0.0005
  )
}

/** „0,420 кг“, for a line sold by weight; empty when no unit is printed. */
function printedWeight(quantity: number, unit: string | undefined): string {
  const printedUnit = unit?.trim().replace(/\.$/, '') ?? ''
  if (!/^(кг|kg|гр?|gr?|л|l|мл|ml)$/i.test(printedUnit)) return ''
  const decimals = Number.isInteger(quantity) ? 0 : 3
  return `${quantity.toFixed(decimals).replace('.', ',')} ${printedUnit.toLowerCase()}`
}

function withSuffix(name: string, suffix: string): string {
  if (!suffix || name.includes(suffix)) return name
  const full = `${name} ${suffix}`
  return full.length <= ITEM_NAME_MAX ? full : name
}

/**
 * One line of the bill from one line of the paper. The line's printed total
 * is what was charged, so quantity × price must give it to the cent. A bill
 * counts whole Units: a weight becomes 1 × its line total, with the weight
 * kept in the name. Whole portions whose price does not add up take their
 * price from the line total; when that does not divide into whole cents, the
 * line is one Unit too. The last two are for the Host to check.
 */
function lineFromRead(raw: RawReceiptLine): ScannedLine {
  const name = raw.name.trim()
  const unitPriceCents = toCents(raw.unitPriceEur)
  const quantity = raw.quantity > 0 ? raw.quantity : 1
  const lineTotalCents =
    raw.lineTotalEur === undefined ? 0 : toCents(raw.lineTotalEur)
  const confidence = raw.confidence === 'low' ? 'low' : 'high'
  const product = Math.round(unitPriceCents * quantity)

  if (!isWholeCount(quantity)) {
    const total = lineTotalCents > 0 ? lineTotalCents : product
    // A weight is rounded on the paper, so a cent either way is no mistake.
    const adds = Math.abs(product - total) <= 1
    return {
      name: withSuffix(name, printedWeight(quantity, raw.quantityUnit)),
      unitPriceCents: total,
      quantity: 1,
      confidence: adds ? confidence : 'low',
    }
  }

  const count = Math.round(quantity)
  if (lineTotalCents <= 0 || lineTotalCents === unitPriceCents * count) {
    return { name, unitPriceCents, quantity: count, confidence }
  }
  if (lineTotalCents % count === 0) {
    return {
      name,
      unitPriceCents: lineTotalCents / count,
      quantity: count,
      confidence: 'low',
    }
  }
  return {
    name: withSuffix(name, `(${count} бр.)`),
    unitPriceCents: lineTotalCents,
    quantity: 1,
    confidence: 'low',
  }
}

/**
 * The bill's lines, discount and service charge out of what the model read.
 * A line below zero is a discount, whatever the model called it; lines with
 * no name or no price are dropped.
 */
export function receiptFromRead(raw: RawReceipt): ReceiptRead {
  const items: ScannedLine[] = []
  let belowZeroCents = 0
  for (const rawLine of raw.items) {
    const chargedCents = toCents(rawLine.lineTotalEur ?? rawLine.unitPriceEur)
    if (chargedCents < 0 || rawLine.unitPriceEur < 0) {
      belowZeroCents += Math.abs(chargedCents)
      continue
    }
    const line = lineFromRead(rawLine)
    if (line.unitPriceCents > 0 && line.name.length > 0) items.push(line)
  }

  const receiptTotalCents =
    raw.receiptTotalEur === undefined ? undefined : toCents(raw.receiptTotalEur)
  // Printed as „-5,00“ or „5,00“: it comes off either way.
  const discountCents = Math.abs(toCents(raw.discountEur)) || belowZeroCents
  const extras = reconcileReceiptExtras({
    linesCents: scanLinesTotalCents(items),
    discountCents: Math.min(discountCents, EUR_CENTS_MAX),
    serviceCents: toCents(raw.serviceEur),
    totalCents: receiptTotalCents,
  })
  return {
    ...(raw.restaurantName !== undefined
      ? { restaurantName: raw.restaurantName }
      : {}),
    ...(receiptTotalCents !== undefined ? { receiptTotalCents } : {}),
    ...extras,
    items,
  }
}
