import { useConvexAuth, useQuery } from 'convex/react'
import { CoinsIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { Label } from '#/components/ui/label.tsx'
import { formatEur } from '#/lib/format-currency.ts'
import {
  formatForeign,
  formatRate,
  formatRateInput,
  knownRate,
  parseRateInput,
  toEurCents,
} from '../../../shared/receipt-currency.ts'
import type { EcbRates, ReceiptRate } from '../../../shared/receipt-currency.ts'
import { api } from '../../../convex/_generated/api'

const NO_RATE_FIELD = new Set(['', 'EUR', 'BGN'])
/** Neighbours and trips the ECB list lacks: the Host types their rate. */
const UNLISTED = ['RSD', 'MKD', 'ALL', 'BAM', 'MDL', 'UAH', 'GEL', 'EGP', 'AED']

function currencyName(code: string): string {
  try {
    const name = new Intl.DisplayNames('bg', { type: 'currency' }).of(code)
    return name && name !== code ? `${name} (${code})` : code
  } catch {
    return code
  }
}

function currencyOptions(ecb: EcbRates | null, current: string): string[] {
  const codes = new Set([...Object.keys(ecb?.rates ?? {}), ...UNLISTED])
  if (current) codes.add(current)
  codes.delete('EUR')
  codes.delete('BGN')
  return ['BGN', 'EUR', ...[...codes].sort()]
}

/** What the read says and why a rate is asked for. */
function summaryOf(
  currency: string,
  rate: ReceiptRate | null,
  receiptTotal: number | undefined,
): string {
  if (rate?.currency === 'EUR') return 'Взимаме сумите от бележката като евро.'
  const printed =
    receiptTotal === undefined
      ? null
      : formatForeign(receiptTotal, rate?.currency ?? currency)
  if (rate) {
    return printed === null || receiptTotal === undefined
      ? 'Бележката не е в евро. Превърнахме цените.'
      : `На бележката: ${printed} = ${formatEur(toEurCents(receiptTotal, rate.perEur))}.`
  }
  return currency
    ? `Бележката е в ${currency}, а нямаме курс за нея. Напиши курса или цените в евро.`
    : 'Не разчетохме валутата на бележката. Избери я или напиши цените в евро.'
}

/**
 * A receipt that is not in euro: its total, the rate the lines were converted
 * at with its date, and a way to correct both. Without a rate it asks for one.
 */
export function ForeignMoney({
  currency,
  receiptTotal,
  rate,
  adjustedUnits,
  onRate,
}: {
  /** As read; empty when the photo does not tell. */
  currency: string
  receiptTotal: number | undefined
  rate: ReceiptRate | null
  /** Units a cent off their own rounding, so the total comes out. */
  adjustedUnits: number
  onRate: (rate: ReceiptRate) => void
}) {
  const [editing, setEditing] = useState(false)
  return (
    <section
      aria-label="Валута на бележката"
      className="flex flex-col gap-2 border-2 border-dashed border-rule px-3 py-2 text-[13px] leading-snug"
    >
      <p className="flex items-start gap-2 font-semibold">
        <CoinsIcon
          className="mt-0.5 size-3.5 shrink-0"
          strokeWidth={2}
          aria-hidden
        />
        <span className="min-w-0 flex-1">
          {summaryOf(currency, rate, receiptTotal)}
          {rate && rate.currency !== 'EUR' ? (
            <span className="block font-normal text-ink-muted">
              {formatRate(rate)}
            </span>
          ) : null}
          {adjustedUnits > 0 ? (
            <span className="block font-normal text-ink-muted">
              {adjustedUnits === 1
                ? 'Една бройка е закръглена с цент, за да излезе точно сборът.'
                : `${adjustedUnits} бройки са закръглени с цент, за да излезе точно сборът.`}
            </span>
          ) : null}
        </span>
      </p>
      {editing ? (
        <RateForm
          currency={rate?.currency ?? currency}
          rate={rate}
          onCancel={() => setEditing(false)}
          onRate={(next) => {
            setEditing(false)
            onRate(next)
          }}
        />
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="ml-5.5 min-h-11 self-start"
          onClick={() => setEditing(true)}
        >
          {rate ? 'Смени валута или курс' : 'Въведи курс'}
        </Button>
      )}
    </section>
  )
}

function RateForm({
  currency: initialCurrency,
  rate,
  onCancel,
  onRate,
}: {
  currency: string
  rate: ReceiptRate | null
  onCancel: () => void
  onRate: (rate: ReceiptRate) => void
}) {
  const { isAuthenticated } = useConvexAuth()
  const ecb = useQuery(api.exchangeRates.latest, isAuthenticated ? {} : 'skip')
  const [currency, setCurrency] = useState(initialCurrency)
  const [typed, setTyped] = useState(rate ? formatRateInput(rate.perEur) : '')
  const [error, setError] = useState<string | null>(null)
  const id = useId()
  const asksRate = !NO_RATE_FIELD.has(currency)

  function pick(next: string) {
    setCurrency(next)
    setError(null)
    const known = knownRate(next, ecb ?? null)
    setTyped(known ? formatRateInput(known.perEur) : '')
  }

  function submit() {
    if (!currency) {
      setError('Избери валута.')
      return
    }
    if (currency === 'EUR') {
      onRate({ currency, perEur: 1, source: 'host' })
      return
    }
    const known = knownRate(currency, ecb ?? null)
    const perEur = asksRate ? parseRateInput(typed) : (known?.perEur ?? null)
    if (perEur === null) {
      setError('Напиши колко струва едно евро, например 117,2.')
      return
    }
    // Unchanged numbers keep where they came from, with the date.
    const same = [rate, known].find(
      (other) => other?.currency === currency && other.perEur === perEur,
    )
    onRate(same ?? { currency, perEur, source: 'host' })
  }

  return (
    <form
      className="ml-5.5 flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-currency`}>Валута</Label>
        <select
          id={`${id}-currency`}
          value={currency}
          onChange={(event) => pick(event.target.value)}
          className="h-11 w-full min-w-0 rounded-md border border-input bg-background px-2 text-base focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none md:text-sm"
        >
          {currency === '' ? <option value="">Избери</option> : null}
          {currencyOptions(ecb ?? null, initialCurrency).map((code) => (
            <option key={code} value={code}>
              {currencyName(code)}
            </option>
          ))}
        </select>
      </div>
      {asksRate ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-rate`}>1 € в {currency}</Label>
          <Input
            id={`${id}-rate`}
            value={typed}
            inputMode="decimal"
            autoComplete="off"
            className="h-11"
            aria-invalid={error !== null}
            aria-describedby={error ? `${id}-error` : undefined}
            onChange={(event) => {
              setTyped(event.target.value)
              setError(null)
            }}
          />
        </div>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" className="min-h-11">
          Сметни наново
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-h-11"
          onClick={onCancel}
        >
          Отказ
        </Button>
      </div>
    </form>
  )
}
