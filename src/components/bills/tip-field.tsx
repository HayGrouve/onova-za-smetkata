import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { Label } from '#/components/ui/label.tsx'
import { formatEur } from '#/lib/format-currency.ts'
import { cn } from '#/lib/utils.ts'
import { parseTipInputToCents } from '../../../shared/bill-metadata-schema.ts'
import {
  readTipPreference,
  writeTipPreference,
} from '#/lib/tip-preferences-storage.ts'
import type { TipPercent } from '#/lib/tip-preferences-storage.ts'
import {
  formatEurInputValue,
  TIP_PRESETS,
  tipCentsFromPercent,
} from '../../../shared/tip-calculations.ts'

export interface TipFieldProps {
  itemsSubtotalCents: number
  /** The bill's saved tip; undefined until a tip was ever set on it. */
  storedTipCents: number | undefined
  value: string
  onValueChange: (value: string) => void
  onValidCents: (cents: number) => void
  error?: string
  onClearError?: () => void
}

export function TipField({
  itemsSubtotalCents,
  storedTipCents,
  value,
  onValueChange,
  onValidCents,
  error,
  onClearError,
}: TipFieldProps) {
  const [selectedPercent, setSelectedPercent] = useState<TipPercent | null>(
    null,
  )
  const [suggestedPercent, setSuggestedPercent] = useState<TipPercent | null>(
    null,
  )
  const checkedSavedTipRef = useRef(false)

  const showTipPresets = itemsSubtotalCents > 0

  const chipAmounts = useMemo(
    () =>
      TIP_PRESETS.map((percent) => ({
        percent,
        cents: tipCentsFromPercent(itemsSubtotalCents, percent),
      })),
    [itemsSubtotalCents],
  )

  useEffect(() => {
    if (checkedSavedTipRef.current) return
    if (itemsSubtotalCents <= 0) return
    checkedSavedTipRef.current = true

    // The remembered percent is only a suggestion the Host may tap: a new
    // bill starts at 0 % and nothing is applied behind their back.
    const pref = readTipPreference()
    if (pref?.mode === 'percent' && pref.percent > 0) {
      setSuggestedPercent(pref.percent)
    }
    // A reopened bill keeps its saved tip; a percent chip lights up (and
    // keeps tracking the lines) when the saved tip is exactly that percent.
    if (storedTipCents !== undefined && storedTipCents > 0) {
      const match = TIP_PRESETS.find(
        (percent) =>
          percent > 0 &&
          tipCentsFromPercent(itemsSubtotalCents, percent) === storedTipCents,
      )
      if (match !== undefined) setSelectedPercent(match)
    }
  }, [itemsSubtotalCents])

  useEffect(() => {
    if (selectedPercent === null || itemsSubtotalCents <= 0) return
    const cents = tipCentsFromPercent(itemsSubtotalCents, selectedPercent)
    const shown = parseTipInputToCents(value)
    // Already showing it (e.g. a reopened bill): nothing to save again.
    if (shown.ok && shown.cents === cents) return
    onValueChange(formatEurInputValue(cents))
    onValidCents(cents)
  }, [itemsSubtotalCents, selectedPercent])

  const currentCents = parseTipInputToCents(value)
  const noTip = currentCents.ok && currentCents.cents === 0
  const isLit = (percent: TipPercent) =>
    selectedPercent === null
      ? percent === 0 && noTip
      : selectedPercent === percent

  function handlePercentSelect(percent: TipPercent) {
    setSelectedPercent(percent)
    writeTipPreference({ mode: 'percent', percent })
    const cents = tipCentsFromPercent(itemsSubtotalCents, percent)
    onValueChange(formatEurInputValue(cents))
    onClearError?.()
    onValidCents(cents)
  }

  function handleCustomChange(next: string) {
    setSelectedPercent(null)
    // onValueChange validates and sets or clears the error itself.
    onValueChange(next)
    const parsed = parseTipInputToCents(next)
    if (parsed.ok) {
      writeTipPreference({ mode: 'custom', customCents: parsed.cents })
      onValidCents(parsed.cents)
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="tip">Бакшиш</Label>
      {showTipPresets ? (
        <div className="grid grid-cols-2 gap-2">
          {chipAmounts.map(({ percent, cents }) => {
            const lit = isLit(percent)
            const suggested = !lit && suggestedPercent === percent
            return (
              <Button
                key={percent}
                type="button"
                variant={lit ? 'default' : 'outline'}
                aria-pressed={lit}
                className={cn(
                  'w-full min-w-0 px-2 text-xs sm:text-sm',
                  suggested &&
                    'relative border-2 border-dashed border-foreground/50',
                )}
                onClick={() => handlePercentSelect(percent)}
              >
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
      <Input
        id="tip"
        inputMode="decimal"
        autoComplete="off"
        value={value}
        onChange={(e) => handleCustomChange(e.target.value)}
        placeholder="0,00"
        className="h-11"
        // No priced lines: nobody ate anything a tip could follow. A tip set
        // earlier stays editable so it can be cleared (it is the Host's).
        disabled={!showTipPresets && noTip}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? 'tip-error' : undefined}
      />
      {error ? (
        <p id="tip-error" className="text-xs text-destructive">
          {error}
        </p>
      ) : !showTipPresets ? (
        <p className="text-xs text-muted-foreground" data-testid="tip-disabled">
          {noTip
            ? 'Бакшишът идва след първия ред с цена.'
            : 'Няма редове с цена, затова бакшишът е за теб.'}
        </p>
      ) : (
        <>
          {noTip ? (
            <p className="text-xs" data-testid="tip-none">
              Без бакшиш. Докосни процент, ако искаш.
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            Всеки дава бакшиш според това, което е поръчал.
          </p>
        </>
      )}
    </div>
  )
}
