import { reconcileReceiptExtras } from './receipt-extras'
import { scanLinesTotalCents } from './receipt-scan-trust'
import type { ScannedLine } from './receipt-scan-trust'
import {
  EUR_CENTS_MAX,
  ITEM_NAME_MAX,
  QUANTITY_MAX,
} from './validation/constants'

/** A line as the model copies it off the paper, in the receipt's currency. */
export interface RawReceiptLine {
  name: string
  /** The number in front of the price: portions, or a weight (0,420). */
  quantity: number
  /** The unit printed after it, for what is sold by weight or volume. */
  quantityUnit?: string
  unitPrice: number
  /** What the receipt charges for the line. */
  lineTotal?: number
  confidence: 'high' | 'low'
}

export interface RawReceipt {
  /** Of every amount here: an ISO code, or as printed. */
  currency?: string
  restaurantName?: string
  receiptTotal?: number
  discount?: number
  service?: number
  items: RawReceiptLine[]
}

/** For a receipt in another currency. */
export interface ReadScale {
  perEur?: number
  /** The most a discount or service charge may be, in its hundredths. */
  maxCents?: number
}

export interface ReceiptRead {
  restaurantName?: string
  receiptTotalCents?: number
  discountCents: number
  serviceCents: number
  items: ScannedLine[]
}

function toCents(amount: number | undefined): number {
  const cents = Math.round((amount ?? 0) * 100)
  return Number.isFinite(cents) ? cents : 0
}

function isWholeCount(quantity: number): boolean {
  return (
    quantity >= 1 &&
    quantity <= QUANTITY_MAX &&
    Math.abs(quantity - Math.round(quantity)) < 0.0005
  )
}

const KILO_OR_LITRE = /^(кг|kg|кило|л|l|лт|литър|литра)$/i
const SMALLER_UNIT = /^(гр?|gr?|грама?|мл|ml|сл|cl|дл|dl)$/i
const GRAM_OR_ML = /^(гр?|gr?|грама?|мл|ml)$/i
/** Nobody is served less than this many grams or millilitres. */
const LEAST_GRAMS = 10
/** In euro. Nothing on a menu costs this much a gram: it is a portion's. */
const PORTION_PRICE_EUR = 0.5

/** The printed unit when it is one of weight or volume, else empty. */
function weightUnit(unit: string | undefined): string {
  const printed = unit?.trim().replace(/\.$/, '').toLowerCase() ?? ''
  return KILO_OR_LITRE.test(printed) || SMALLER_UNIT.test(printed)
    ? printed
    : ''
}

/** The weights and volumes in a name: „Кола 0,5 л“ has 0,5 of „л“. */
function sizesInName(name: string): { amount: number; unit: string }[] {
  return [
    ...name.matchAll(/(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(\p{L}+)/gu),
  ].flatMap(([, amount, word]) => {
    const unit = weightUnit(word)
    return unit ? [{ amount: Number(amount.replace(',', '.')), unit }] : []
  })
}

/**
 * The unit of a weight in the name that is this very number: „Сирене 200 г“.
 * A small whole number is a count that happens to match: „Водка 4 cl“ × 4.
 */
function unitInName(name: string, quantity: number): string {
  const size = sizesInName(name).find(({ amount }) => amount === quantity)
  if (!size) return ''
  const isCount =
    isWholeCount(quantity) &&
    !(GRAM_OR_ML.test(size.unit) && quantity >= LEAST_GRAMS)
  return isCount ? '' : size.unit
}

/**
 * Whether a whole number with a unit counts portions, the unit read off the
 * name: a few „мл“ or „г“, a round of „Кола 330 мл“ × 12 whose printed total
 * is that many portion prices, or „Кола 0,5 л“ × 2 whose price adds up.
 * „Картофи 2 кг“ × 2 is the weight itself.
 */
function countsPortions(
  name: string,
  quantity: number,
  unit: string,
  {
    addsUp,
    totalPrinted,
    unitPriceEur,
  }: { addsUp: boolean; totalPrinted: boolean; unitPriceEur: number },
): boolean {
  if (!unit || !isWholeCount(quantity)) return false
  if (GRAM_OR_ML.test(unit)) {
    return (
      quantity < LEAST_GRAMS ||
      (addsUp &&
        totalPrinted &&
        unitPriceEur >= PORTION_PRICE_EUR &&
        sizesInName(name).some(
          (size) => GRAM_OR_ML.test(size.unit) && size.amount !== quantity,
        ))
    )
  }
  return (
    quantity > 1 &&
    addsUp &&
    sizesInName(name).some(
      (size) =>
        size.unit === unit &&
        (size.amount !== quantity || !KILO_OR_LITRE.test(unit)),
    )
  )
}

/** „0,420 кг“, „200 г“; empty when no unit is printed. */
function printedWeight(quantity: number, unit: string): string {
  if (!unit) return ''
  const amount = Number.isInteger(quantity)
    ? String(quantity)
    : KILO_OR_LITRE.test(unit)
      ? quantity.toFixed(3)
      : String(Number(quantity.toFixed(3)))
  return `${amount.replace('.', ',')} ${unit}`
}

function withSuffix(name: string, suffix: string): string {
  const squeezed = (text: string) => text.replace(/\s+/g, '').toLowerCase()
  if (!suffix || squeezed(name).includes(squeezed(suffix))) return name
  const full = `${name} ${suffix}`
  return full.length <= ITEM_NAME_MAX ? full : name
}

/**
 * What a weighed line may cost by its own numbers, the likeliest first: the
 * price is per printed unit, per kilo (or 100 g) of a line in grams, or
 * already the price of the portion („330 мл 3,50“).
 */
function weighedTotals(
  quantity: number,
  unit: string,
  unitPrice: number,
  perEur: number,
): number[] {
  const product = quantity * unitPrice
  if (!unit) return [toCents(product)]
  if (!SMALLER_UNIT.test(unit)) return [product, unitPrice].map(toCents)
  const options = [product, unitPrice, product / 1000, product / 100]
  // Nothing on a menu costs a euro a gram.
  if (unitPrice / perEur >= 1) options.push(...options.splice(0, 1))
  return options.map(toCents)
}

/**
 * One line of the bill from one line of the paper. The line's printed total
 * is what was charged, so quantity × price must give it to the cent. A bill
 * counts whole Units: a weight or a volume, whole or not („200 г“), becomes
 * 1 × its line total, with the weight kept in the name. So does a number with
 * no unit that is the weight in the name („Сирене 200 г“ × 200), while a few
 * „мл“ or „г“, or a count beside another size, are portions, the unit read off
 * the name („Кола 330 мл“ × 2, „Кола 0,5 л“ × 2).
 * Whole portions whose price does not add up take their price from the line
 * total; when that does not divide into whole cents, the line is one Unit too.
 * All but a printed weight are for the Host to check.
 */
function lineFromRead(raw: RawReceiptLine, perEur: number): ScannedLine {
  const name = raw.name.trim()
  const unitPriceCents = toCents(raw.unitPrice)
  const quantity = raw.quantity > 0 ? raw.quantity : 1
  const lineTotalCents =
    raw.lineTotal === undefined ? 0 : toCents(raw.lineTotal)
  const printedUnit = weightUnit(raw.quantityUnit)
  const nameUnit = quantity > 1 ? unitInName(name, quantity) : ''
  const portions =
    !nameUnit &&
    countsPortions(name, quantity, printedUnit, {
      addsUp:
        lineTotalCents <= 0 || lineTotalCents === unitPriceCents * quantity,
      totalPrinted: lineTotalCents > 0,
      unitPriceEur: raw.unitPrice / perEur,
    })
  const unit = portions ? '' : printedUnit || nameUnit
  // The unit was worked out, not read.
  const guessed = unit !== printedUnit
  const confidence = raw.confidence === 'low' || guessed ? 'low' : 'high'

  if (unit || !isWholeCount(quantity)) {
    const options = weighedTotals(quantity, unit, raw.unitPrice, perEur)
    const total = lineTotalCents > 0 ? lineTotalCents : options[0]
    // A weight is rounded on the paper, so a cent either way is no mistake.
    const adds =
      lineTotalCents > 0
        ? options.some((option) => Math.abs(option - total) <= 1)
        : !SMALLER_UNIT.test(unit)
    return {
      name: nameUnit ? name : withSuffix(name, printedWeight(quantity, unit)),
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
 * no name or no price are dropped. The amounts stay in the receipt's own
 * currency (`shared/receipt-currency.ts` turns them into euro); `perEur` only
 * tells how much a „large“ price is in it.
 */
export function receiptFromRead(
  raw: RawReceipt,
  { perEur = 1, maxCents = EUR_CENTS_MAX }: ReadScale = {},
): ReceiptRead {
  const items: ScannedLine[] = []
  let belowZeroCents = 0
  for (const rawLine of raw.items) {
    const chargedCents = toCents(rawLine.lineTotal ?? rawLine.unitPrice)
    if (chargedCents < 0 || rawLine.unitPrice < 0) {
      belowZeroCents += Math.abs(chargedCents)
      continue
    }
    const line = lineFromRead(rawLine, perEur)
    if (line.unitPriceCents > 0 && line.name.length > 0) items.push(line)
  }

  const receiptTotalCents =
    raw.receiptTotal === undefined ? undefined : toCents(raw.receiptTotal)
  // Printed as „-5,00“ or „5,00“: it comes off either way.
  const discountCents = Math.abs(toCents(raw.discount)) || belowZeroCents
  const extras = reconcileReceiptExtras({
    linesCents: scanLinesTotalCents(items),
    discountCents: Math.min(discountCents, maxCents),
    serviceCents: toCents(raw.service),
    totalCents: receiptTotalCents,
    maxCents,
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
