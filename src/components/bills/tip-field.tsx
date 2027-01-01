import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { formatEur } from '#/lib/format-currency.ts'
import { cn } from '#/lib/utils.ts'
import { centsFromPercent } from '../../../shared/bill-extras.ts'
import { parseExtraInputToCents } from '../../../shared/bill-metadata-schema.ts'
import {
  readTipPreference,
  writeTipPreference,
} from '#/lib/tip-preferences-storage.ts'
import type { TipPercent } from '#/lib/tip-preferences-storage.ts'
import {
  formatEurInputValue,
  TIP_PRESETS,
} from '../../../shared/tip-calculations.ts'

export interface TipFieldProps {
  /** The lines after the discount: what a percent is taken of. */
  itemsSubtotalCents: number
  /** The lines as printed: a discount may cover them all. */
  linesCents: number
  value: string
  onValueChange: (value: string) => void
  /** `tapped`: a percent, done in one go; a typed amount may still change. */
  onValidCents: (cents: number, options: { tapped: boolean }) => void
  error?: string
  onClearError?: () => void
  /** At the end of the „Бакшиш“ line („Отстъпка или такса“). */
  aside?: ReactNode
}

/** The first percent that gives exactly this tip; null when none does. */
function percentGiving(
  value: string,
  itemsSubtotalCents: number,
): TipPercent | null {
  const tip = parseExtraInputToCents(value)
  if (!tip.ok) return null
  return (
    TIP_PRESETS.find(
      (percent) => centsFromPercent(itemsSubtotalCents, percent) === tip.cents,
    ) ?? null
  )
}

/**
 * The bill's tip is cents. Editing lines never changes it: the percent that
 * gives exactly this tip is lit, and it applies only when tapped. When lines
 * move the lit percent away, one line says what the tip is now and what the
 * tap would make it. „Друг“ holds any other tip, as an amount, and the one
 * being typed there.
 */
export function TipField({
  itemsSubtotalCents,
  linesCents,
  value,
  onValueChange,
  onValidCents,
  error,
  onClearError,
  aside,
}: TipFieldProps) {
  const [otherOpen, setOtherOpen] = useState(false)
  const [focusOther, setFocusOther] = useState(false)
  /** Tapped here, or what the tip came to when the field opened. */
  const [pickedPercent, setPickedPercent] = useState<TipPercent | null>(
    () => percentGiving(value, itemsSubtotalCents) || null,
  )
  const [suggestedPercent, setSuggestedPercent] = useState<TipPercent | null>(
    null,
  )
  const readPreferenceRef = useRef(false)

  /** Something a percent can be taken of. */
  const hasPricedLines = itemsSubtotalCents > 0

  const chipAmounts = useMemo(
    () =>
      TIP_PRESETS.map((percent) => ({
        percent,
        cents: centsFromPercent(itemsSubtotalCents, percent),
      })),
    [itemsSubtotalCents],
  )

  useEffect(() => {
    if (readPreferenceRef.current || !hasPricedLines) return
    readPreferenceRef.current = true
    // The remembered percent is only a suggestion the Host may tap.
    const pref = readTipPreference()
    if (pref?.mode === 'percent' && pref.percent > 0) {
      setSuggestedPercent(pref.percent)
    }
  }, [hasPricedLines])

  const currentCents = parseExtraInputToCents(value)
  const tipCents = currentCents.ok ? currentCents.cents : null
  const isLit = (percent: TipPercent, cents: number) =>
    pickedPercent === null
      ? !otherOpen && percent === percentGiving(value, itemsSubtotalCents)
      : pickedPercent === percent && tipCents === cents
  // The tapped percent no longer gives the saved tip because lines changed.
  const driftedTo =
    pickedPercent !== null && tipCents !== null && hasPricedLines
      ? chipAmounts.find(
          (chip) => chip.percent === pickedPercent && chip.cents !== tipCents,
        )
      : undefined

  const percentNow = Math.round(((tipCents ?? 0) / itemsSubtotalCents) * 100)

  function handlePercentSelect(percent: TipPercent) {
    const cents = centsFromPercent(itemsSubtotalCents, percent)
    setPickedPercent(percent)
    setOtherOpen(false)
    writeTipPreference({ mode: 'percent', percent })
    onValueChange(formatEurInputValue(cents))
    onClearError?.()
    onValidCents(cents, { tapped: true })
  }

  function handleCustomChange(next: string) {
    setPickedPercent(null)
    setOtherOpen(true)
    // onValueChange validates and sets or clears the error itself.
    onValueChange(next)
    const parsed = parseExtraInputToCents(next)
    if (parsed.ok) {
      writeTipPreference({ mode: 'custom', customCents: parsed.cents })
      onValidCents(parsed.cents, { tapped: false })
    }
  }

  /** A tip typed here, or one no percent gives: an amount. */
  const other =
    pickedPercent === null &&
    (otherOpen || percentGiving(value, itemsSubtotalCents) === null)

  const head = (
    <div className="flex min-h-11 items-center justify-between gap-3">
      <p className="text-[13px] font-medium">Бакшиш</p>
      {aside}
    </div>
  )

  // No priced lines: nothing a tip could follow yet. A tip set earlier stays
  // in reach so the Host can clear it (with no food it is the Host's).
  if (linesCents <= 0 && !(tipCents !== null && tipCents > 0)) {
    return (
      <div className="flex flex-col">
        {head}
        <p className="text-xs text-muted-foreground" data-testid="tip-disabled">
          Бакшишът идва след първия ред с цена.
        </p>
      </div>
    )
  }

  const pill = (lit: boolean) =>
    cn(
      'min-w-0 px-0 text-[13px]',
      lit
        ? 'border-ink bg-ink text-paper hover:bg-ink hover:text-paper dark:bg-ink dark:hover:bg-ink'
        : 'border-ink-muted/60',
    )

  return (
    <div className="flex flex-col gap-1.5">
      {head}
      {hasPricedLines ? (
        <div
          role="group"
          aria-label="Бакшиш в проценти"
          className="grid grid-cols-5 gap-1.5"
        >
          {chipAmounts.map(({ percent, cents }) => {
            const lit = isLit(percent, cents)
            return (
              <Button
                key={percent}
                type="button"
                variant="outline"
                aria-pressed={lit}
                aria-label={`${percent}%, ${formatEur(cents)}`}
                className={cn(
                  pill(lit),
                  !lit &&
                    suggestedPercent === percent &&
                    'border-2 border-dashed border-foreground/50',
                )}
                onClick={() => handlePercentSelect(percent)}
              >
                {percent}%
              </Button>
            )
          })}
          <Button
            type="button"
            variant="outline"
            aria-pressed={other}
            className={pill(other)}
            onClick={() => {
              setPickedPercent(null)
              setOtherOpen(true)
              setFocusOther(true)
            }}
          >
            Друг
          </Button>
        </div>
      ) : null}
      {other || !hasPricedLines ? (
        // The amount reads as money: „2,10 €“, not a bare number.
        <div className="relative">
          <Input
            id="tip"
            aria-label="Бакшиш"
            inputMode="decimal"
            autoComplete="off"
            // Opened by „Друг“, not shown with the page.
            autoFocus={focusOther}
            value={value}
            onChange={(e) => handleCustomChange(e.target.value)}
            placeholder="0,00"
            className={cn(
              'h-11 pr-8',
              // The empty field reads as the tip, 0,00 €.
              tipCents === 0 && 'placeholder:text-foreground',
            )}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'tip-error' : undefined}
          />
          <span
            className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground"
            aria-hidden
          >
            €
          </span>
        </div>
      ) : null}
      {error ? (
        <p id="tip-error" className="text-xs text-destructive">
          {error}
        </p>
      ) : driftedTo && tipCents !== null ? (
        <p className="text-xs text-foreground" data-testid="tip-drift">
          Бакшишът е {formatEur(tipCents)}
          {percentNow === driftedTo.percent ? '' : `, вече е ${percentNow}%`}.
          Натисни {driftedTo.percent}% за {formatEur(driftedTo.cents)}.
        </p>
      ) : linesCents <= 0 ? (
        <p className="text-xs text-muted-foreground" data-testid="tip-disabled">
          Няма редове с цена, затова бакшишът е за теб.
        </p>
      ) : !hasPricedLines ? (
        <p className="text-xs text-muted-foreground">
          Отстъпката покрива всичко. Въведи бакшиша като сума.
        </p>
      ) : suggestedPercent !== null &&
        pickedPercent === null &&
        tipCents === 0 ? (
        <p className="text-xs text-muted-foreground">
          {suggestedPercent}% е обичайно за теб.
        </p>
      ) : null}
    </div>
  )
}
