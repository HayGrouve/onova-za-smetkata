import { scanLinesTotalCents } from './receipt-scan-trust'
import type { ScannedLine } from './receipt-scan-trust'
import { EUR_CENTS_MAX } from './validation/constants'

/**
 * A receipt in another currency. Its amounts are turned into euro once, when
 * it is read, at a rate the Host sees and may correct; the rate and its date
 * stay with the receipt, so nothing on the bill moves later. A receipt with
 * no known rate is never taken for euro: its prices wait for the Host.
 */

/** The lev's rate, fixed for good when Bulgaria joined the euro. */
export const BGN_PER_EUR = 1.95583

/** Where a rate came from: set by law, the ECB's daily list, or typed. */
export type RateSource = 'fixed' | 'ecb' | 'host'

export interface ReceiptRate {
  /** ISO code: „BGN“, „GBP“. */
  currency: string
  /** How much of it one euro is, as the ECB quotes it. */
  perEur: number
  source: RateSource
  /** The day of an ECB rate, „2026-12-24“. */
  date?: string
}

/** The ECB's daily list, as kept on the server. */
export interface EcbRates {
  date: string
  rates: Record<string, number>
}

/** What a receipt says in its own currency, in hundredths of it. */
export interface ForeignRead {
  /** ISO code; empty when the photo does not tell. */
  currency: string
  /** Absent: no rate known. */
  perEur?: number
  rateSource?: RateSource
  rateDate?: string
  items: ScannedLine[]
  receiptTotal?: number
  discount: number
  service: number
}

/** What stays with a receipt once its lines are on the bill. */
export type ReceiptCurrency = Pick<
  ForeignRead,
  'currency' | 'perEur' | 'rateSource' | 'rateDate' | 'receiptTotal'
>

/**
 * What the Host may pick from, whatever is known of the rates just now: what
 * the ECB lists, then neighbours and trips it does not (their rate is typed).
 */
const PICKABLE = [
  ...['AUD', 'BRL', 'CAD', 'CHF', 'CNY', 'CZK', 'DKK', 'GBP', 'HKD', 'HUF'],
  ...['IDR', 'ILS', 'INR', 'ISK', 'JPY', 'KRW', 'MXN', 'MYR', 'NOK', 'NZD'],
  ...['PHP', 'PLN', 'RON', 'SEK', 'SGD', 'THB', 'TRY', 'USD', 'ZAR'],
  ...['RSD', 'MKD', 'ALL', 'BAM', 'MDL', 'UAH', 'GEL', 'EGP', 'AED'],
]

/** Every currency to choose, with the receipt's own and any the ECB adds. */
export function currencyChoices(
  ecb: EcbRates | null,
  current: string,
): string[] {
  const codes = new Set([...PICKABLE, ...Object.keys(ecb?.rates ?? {})])
  if (current) codes.add(current)
  codes.delete('EUR')
  codes.delete('BGN')
  return ['BGN', 'EUR', ...[...codes].sort()]
}

const CURRENCY_CODE = /^[A-Z]{3}$/
/** Any rate past these is a typing mistake. */
const RATE_MIN = 0.001
const RATE_MAX = 10_000_000

const SPELLED = new Map([
  ['€', 'EUR'],
  ['ЕВРО', 'EUR'],
  ['EURO', 'EUR'],
  ['ЛВ', 'BGN'],
  ['ЛВ.', 'BGN'],
  ['ЛЕВА', 'BGN'],
  ['£', 'GBP'],
])

/**
 * The currency the scan names. Nothing named is euro, like nearly every
 * receipt here; something it could not name („$“) is empty, for the Host.
 */
export function currencyFromScan(printed: string | undefined): string {
  const text = printed?.trim().toUpperCase() ?? ''
  if (text === '') return 'EUR'
  const spelled = SPELLED.get(text)
  if (spelled) return spelled
  return CURRENCY_CODE.test(text) && text !== 'XXX' ? text : ''
}

export function isUsableRate(perEur: number): boolean {
  return Number.isFinite(perEur) && perEur >= RATE_MIN && perEur <= RATE_MAX
}

export function isCurrencyCode(currency: string): boolean {
  return CURRENCY_CODE.test(currency)
}

/** The ECB's daily XML, or null when it is not the list we know. */
export function parseEcbRates(xml: string): EcbRates | null {
  const date = /time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1]
  if (!date) return null
  const rates: Record<string, number> = {}
  for (const [, currency, rate] of xml.matchAll(
    /currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g,
  )) {
    const perEur = Number(rate)
    if (isUsableRate(perEur)) rates[currency] = perEur
  }
  return Object.keys(rates).length > 0 ? { date, rates } : null
}

/** The rate to use for a currency without asking; null when there is none. */
export function knownRate(
  currency: string,
  ecb: EcbRates | null,
): ReceiptRate | null {
  if (currency === 'BGN') {
    return { currency, perEur: BGN_PER_EUR, source: 'fixed' }
  }
  const perEur = Object.entries(ecb?.rates ?? {}).find(
    ([listed]) => listed === currency,
  )?.[1]
  if (!ecb || perEur === undefined) return null
  return {
    currency,
    perEur,
    source: 'ecb',
    date: ecb.date,
  }
}

/** The rate a read came with, if any. */
export function rateOfRead(
  read: Pick<ForeignRead, 'currency' | 'perEur' | 'rateSource' | 'rateDate'>,
): ReceiptRate | null {
  if (read.perEur === undefined) return null
  return {
    currency: read.currency,
    perEur: read.perEur,
    source: read.rateSource ?? 'host',
    ...(read.rateDate !== undefined ? { date: read.rateDate } : {}),
  }
}

/** Read as euro: the amounts as they are, until the Host names a currency. */
export const AS_EURO: ReceiptRate = {
  currency: 'EUR',
  perEur: 1,
  source: 'host',
}

/** „0,8654“ or „1.95583“ as typed; null when it is no rate. */
export function parseRateInput(value: string): number | null {
  const text = value.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.')
  if (!/^\d+(\.\d+)?$/.test(text)) return null
  const perEur = Number(text)
  return isUsableRate(perEur) ? perEur : null
}

export function toEurCents(hundredths: number, perEur: number): number {
  return Math.round(hundredths / perEur)
}

export interface ConvertedLine extends ScannedLine {
  /** Its place among the read lines; a split line's parts share it. */
  from: number
}

export interface ConvertedRead {
  items: ConvertedLine[]
  receiptTotalCents?: number
  discountCents: number
  serviceCents: number
  /** Units priced a cent off their own rounding, so the total comes out. */
  adjustedUnits: number
}

/**
 * The receipt in euro. Each amount rounds on its own, so the lines are then
 * settled to the cent: if they add up to the total on the paper, they add up
 * to the converted total too. A few Units cost a cent more or less for that,
 * those nearest to rounding the other way first; a line is split in two only
 * when no whole line fits. Lines that miss the printed total go on missing
 * it, by the converted difference.
 */
export function convertForeignRead(
  read: Pick<ForeignRead, 'items' | 'receiptTotal' | 'discount' | 'service'>,
  perEur: number,
): ConvertedRead {
  const extra = (hundredths: number) =>
    Math.min(EUR_CENTS_MAX, toEurCents(hundredths, perEur))
  const discountCents = extra(read.discount)
  const serviceCents = extra(read.service)
  const linesSum = scanLinesTotalCents(read.items)

  let target = toEurCents(linesSum, perEur)
  let receiptTotalCents: number | undefined
  if (read.receiptTotal !== undefined) {
    receiptTotalCents = toEurCents(read.receiptTotal, perEur)
    const gap = linesSum - read.discount + read.service - read.receiptTotal
    // A real difference never rounds away to nothing.
    const gapCents = toEurCents(gap, perEur) || Math.sign(gap)
    target = receiptTotalCents + discountCents - serviceCents + gapCents
  }
  return {
    ...settleLines(read.items, perEur, target),
    ...(receiptTotalCents !== undefined ? { receiptTotalCents } : {}),
    discountCents,
    serviceCents,
  }
}

function settleLines(
  read: readonly ScannedLine[],
  perEur: number,
  targetCents: number,
): Pick<ConvertedRead, 'items' | 'adjustedUnits'> {
  const lines = read.map((line, from) => ({
    ...line,
    from,
    exact: line.unitPriceCents / perEur,
    unitPriceCents: Math.max(1, toEurCents(line.unitPriceCents, perEur)),
  }))
  let left = targetCents - scanLinesTotalCents(lines)
  const step = Math.sign(left)
  left = Math.abs(left)
  // More than a cent a Unit is no rounding: leave it to the totals check.
  const units = lines.reduce((sum, line) => sum + line.quantity, 0)
  if (left === 0 || left > units)
    return { items: strip(lines), adjustedUnits: 0 }

  const adjustedUnits = left
  const byNearest = lines
    .filter((line) => line.unitPriceCents + step >= 1)
    .sort(
      (a, b) =>
        (b.exact - b.unitPriceCents - (a.exact - a.unitPriceCents)) * step,
    )
  const moved = new Set<(typeof lines)[number]>()
  for (const line of byNearest) {
    if (line.quantity > left) continue
    line.unitPriceCents += step
    left -= line.quantity
    moved.add(line)
  }
  const toSplit = byNearest.find((line) => !moved.has(line))
  if (left > 0 && toSplit) {
    // Longer than what is left, or it would have moved whole.
    const part = {
      ...toSplit,
      quantity: left,
      unitPriceCents: toSplit.unitPriceCents + step,
    }
    toSplit.quantity -= left
    left = 0
    lines.splice(lines.indexOf(toSplit) + 1, 0, part)
  }
  return { items: strip(lines), adjustedUnits: adjustedUnits - left }
}

function strip(
  lines: ReadonlyArray<ConvertedLine & { exact: number }>,
): ConvertedLine[] {
  return lines.map(({ exact: _exact, ...line }) => line)
}

/**
 * The lines on screen after the Host corrects the rate. A read line gets its
 * new price, keeping what else the Host did to it (`make`); one whose price
 * or count they typed stays as typed, and so does a line of their own.
 */
export function relineAtRate<TLine>({
  current,
  converted,
  fromOf,
  isTyped,
  make,
  missing,
}: {
  current: readonly TLine[]
  converted: readonly ConvertedLine[]
  fromOf: (line: TLine) => number | undefined
  isTyped: (line: TLine) => boolean
  make: (line: ConvertedLine, before: TLine | undefined) => TLine
  /** A read line no longer there: the Host took it out, or it had no price. */
  missing: 'leaveOut' | 'bringIn'
}): TLine[] {
  const count = Math.max(-1, ...converted.map((line) => line.from)) + 1
  const lines = Array.from({ length: count }, (_, from) => {
    const before = current.filter((line) => fromOf(line) === from)
    if (before.some(isTyped)) return before
    if (before.length === 0 && missing === 'leaveOut') return []
    return converted
      .filter((line) => line.from === from)
      .map((line, part) => make(line, before[part] ?? before[0]))
  })
  return [
    ...lines.flat(),
    ...current.filter((line) => fromOf(line) === undefined),
  ]
}

/** „42,00 лв.“, „1 200,50 GBP“: an amount as the receipt has it. */
export function formatForeign(hundredths: number, currency: string): string {
  const amount = new Intl.NumberFormat('bg-BG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(hundredths / 100)
  return `${amount}\u00a0${currencyMark(currency)}`.trim()
}

function currencyMark(currency: string): string {
  return currency === 'BGN' ? 'лв.' : currency
}

/** „На бележката: 43,60 GBP. 1 € = 0,8354 GBP (ЕЦБ, 28.12.2026).“ */
export function receiptCurrencyNote(receipt: ReceiptCurrency): string {
  const rate = rateOfRead(receipt)
  return [
    receipt.receiptTotal === undefined
      ? null
      : // „лв.“ brings its own full stop.
        `На бележката: ${formatForeign(receipt.receiptTotal, receipt.currency)}.`.replace(
          /\.\.$/,
          '.',
        ),
    rate ? `${formatRate(rate)}.` : 'Цените в евро са въведени от теб.',
  ]
    .filter(Boolean)
    .join(' ')
}

/** „0,8654“, with every digit the rate has. */
export function formatRateInput(perEur: number): string {
  return String(perEur).replace('.', ',')
}

/** „1 € = 0,8354 GBP (ЕЦБ, 28.12.2026)“. */
export function formatRate(rate: ReceiptRate): string {
  const source =
    rate.source === 'fixed'
      ? 'фиксиран курс'
      : rate.source === 'ecb'
        ? ['ЕЦБ', rate.date?.split('-').reverse().join('.')]
            .filter(Boolean)
            .join(', ')
        : 'въведен от теб'
  return `1\u00a0€ = ${formatRateInput(rate.perEur)}\u00a0${currencyMark(rate.currency)} (${source})`
}
