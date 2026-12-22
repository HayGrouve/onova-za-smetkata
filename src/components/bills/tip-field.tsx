import { CheckIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { Label } from '#/components/ui/label.tsx'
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
  onValidCents: (cents: number) => void
  error?: string
  onClearError?: () => void
}

/**
 * The bill's tip is cents. Editing lines never changes it: a percent chip
 * lights only after the Host tapped it here (and while the tip still equals
 * it), and it applies the percent only when tapped. A tip of 0 lights 0 %
 * until something is tapped. When lines move a tapped percent away, one line
 * says what the tip is now and what the tap would make it.
 */
export function TipField({
  itemsSubtotalCents,
  linesCents,
  value,
  onValueChange,
  onValidCents,
  error,
  onClearError,
}: TipFieldProps) {
  const [pickedPercent, setPickedPercent] = useState<TipPercent | null>(null)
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
      ? percent === 0 && tipCents === 0
      : pickedPercent === percent && tipCents === cents
  // The tapped percent no longer gives the saved tip because lines changed.
  const driftedTo =
    pickedPercent !== null && tipCents !== null && hasPricedLines
      ? chipAmounts.find(
          (chip) => chip.percent === pickedPercent && chip.cents !== tipCents,
        )
      : undefined

  function handlePercentSelect(percent: TipPercent) {
    const cents = centsFromPercent(itemsSubtotalCents, percent)
    setPickedPercent(percent)
    writeTipPreference({ mode: 'percent', percent })
    onValueChange(formatEurInputValue(cents))
    onClearError?.()
    onValidCents(cents)
  }

  function handleCustomChange(next: string) {
    setPickedPercent(null)
    // onValueChange validates and sets or clears the error itself.
    onValueChange(next)
    const parsed = parseExtraInputToCents(next)
    if (parsed.ok) {
      writeTipPreference({ mode: 'custom', customCents: parsed.cents })
      onValidCents(parsed.cents)
    }
  }

  // No priced lines: nothing a tip could follow yet. A tip set earlier stays
  // in reach so the Host can clear it (with no food it is the Host's).
  if (linesCents <= 0 && !(tipCents !== null && tipCents > 0)) {
    return (
      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-medium">Бакшиш</p>
        <p className="text-xs text-muted-foreground" data-testid="tip-disabled">
          Бакшишът идва след първия ред с цена.
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="tip">Бакшиш</Label>
      {hasPricedLines ? (
        <div className="grid grid-cols-2 gap-2">
          {chipAmounts.map(({ percent, cents }) => {
            const lit = isLit(percent, cents)
            const suggested = !lit && suggestedPercent === percent
            return (
              <Button
                key={percent}
                type="button"
                variant="outline"
                aria-pressed={lit}
                className={cn(
                  'w-full min-w-0 px-2 text-xs sm:text-sm',
                  // Picked, but lighter than the one solid red action.
                  lit &&
                    'border-2 border-stamp bg-stamp/10 font-bold text-stamp hover:bg-stamp/15',
                  suggested &&
                    'relative border-2 border-dashed border-foreground/50',
                )}
                onClick={() => handlePercentSelect(percent)}
              >
                {lit ? (
                  <CheckIcon
                    className="size-3.5 shrink-0"
                    strokeWidth={2.5}
                    aria-hidden
                  />
                ) : null}
                {percent}% · {formatEur(cents)}
                {suggested ? (
                  <span className="absolute -top-2.5 right-3 rounded-full bg-paper px-1.5 text-[10px] leading-4 font-normal text-ink-muted">
                    обичайно за теб
                  </span>
                ) : null}
              </Button>
            )
          })}
        </div>
      ) : null}
      {/* The amount reads as money: „2,10 €“, not a bare number. */}
      <div className="relative">
        <Input
          id="tip"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          onChange={(e) => handleCustomChange(e.target.value)}
          placeholder="0,00"
          className={cn(
            'h-11 pr-8',
            // 0 % is lit: the empty field reads as the tip, 0,00 €.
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
      {error ? (
        <p id="tip-error" className="text-xs text-destructive">
          {error}
        </p>
      ) : driftedTo && tipCents !== null ? (
        <p className="text-xs text-foreground" data-testid="tip-drift">
          Бакшишът е {formatEur(tipCents)}, вече е{' '}
          {Math.round((tipCents / itemsSubtotalCents) * 100)}%. Натисни{' '}
          {driftedTo.percent}% за {formatEur(driftedTo.cents)}.
        </p>
      ) : linesCents <= 0 ? (
        <p className="text-xs text-muted-foreground" data-testid="tip-disabled">
          Няма редове с цена, затова бакшишът е за теб.
        </p>
      ) : !hasPricedLines ? (
        <p className="text-xs text-muted-foreground">
          Отстъпката покрива всичко. Въведи бакшиша като сума.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Всеки дава бакшиш според това, което е поръчал.
        </p>
      )}
    </div>
  )
}
