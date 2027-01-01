import { PlusIcon, XIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { Label } from '#/components/ui/label.tsx'
import { formatEur } from '#/lib/format-currency.ts'
import { cn } from '#/lib/utils.ts'
import {
  EXTRA_LABELS,
  EXTRA_SHARE_RULE_TEXT,
  centsFromPercent,
  percentBaseCents,
} from '../../../shared/bill-extras.ts'
import { parseExtraInputToCents } from '../../../shared/bill-metadata-schema.ts'
import { formatEurInputValue } from '../../../shared/tip-calculations.ts'

type PrintedExtraKind = 'discount' | 'service'
type Unit = 'eur' | 'percent'

/**
 * The bill's discount and service charge, each one button until it is used.
 * Both are stored in cents: a percent is worked out once, when typed, and
 * lines edited later never move it (one line offers the new amount instead,
 * as for the tip).
 */
export function ExtraFields({
  linesCents,
  discountCents,
  serviceCents,
  onChange,
  onInvalid,
}: {
  linesCents: number
  discountCents: number
  serviceCents: number
  onChange: (kind: PrintedExtraKind, cents: number) => void
  /** What is in the field is no amount: nothing typed before it counts. */
  onInvalid?: (kind: PrintedExtraKind) => void
}) {
  const [opened, setOpened] = useState<ReadonlySet<PrintedExtraKind>>(
    () => new Set(),
  )
  const kinds = [
    { kind: 'discount' as const, cents: discountCents },
    { kind: 'service' as const, cents: serviceCents },
  ]
  const isOpen = (entry: (typeof kinds)[number]) =>
    entry.cents > 0 || opened.has(entry.kind)
  const closed = kinds.filter((entry) => !isOpen(entry))

  function setOpen(kind: PrintedExtraKind, open: boolean) {
    setOpened((prev) => {
      const next = new Set(prev)
      if (open) next.add(kind)
      else next.delete(kind)
      return next
    })
  }

  return (
    <div className="space-y-3">
      {kinds.filter(isOpen).map(({ kind, cents }) => (
        <ExtraField
          key={kind}
          kind={kind}
          baseCents={percentBaseCents(kind, linesCents, { discountCents })}
          limitCents={
            kind === 'discount' && linesCents > 0 ? linesCents : undefined
          }
          cents={cents}
          autoFocus={opened.has(kind) && cents === 0}
          onCents={(next) => {
            // Emptied while typing: the field stays.
            setOpen(kind, true)
            onChange(kind, next)
          }}
          onInvalid={() => onInvalid?.(kind)}
          onRemove={() => {
            setOpen(kind, false)
            onChange(kind, 0)
          }}
        />
      ))}
      {closed.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {closed.map(({ kind }) => (
            <Button
              key={kind}
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11"
              onClick={() => setOpen(kind, true)}
            >
              <PlusIcon className="size-4" strokeWidth={1.75} aria-hidden />
              {EXTRA_LABELS[kind]}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** „10“ or „12,5“, at most 100. */
function parsePercent(value: string): number | null {
  const trimmed = value.trim()
  if (trimmed === '') return 0
  if (!/^\d{1,3}([.,]\d{0,2})?$/.test(trimmed)) return null
  const percent = Number(trimmed.replace(',', '.'))
  return percent <= 100 ? percent : null
}

function ExtraField({
  kind,
  baseCents,
  limitCents,
  cents,
  autoFocus,
  onCents,
  onInvalid,
  onRemove,
}: {
  kind: PrintedExtraKind
  /** What a percent is taken of. */
  baseCents: number
  /** The bill counts no more than this: a discount stops at its lines. */
  limitCents?: number
  /** The amount on the bill now. */
  cents: number
  autoFocus: boolean
  onCents: (cents: number) => void
  onInvalid: () => void
  onRemove: () => void
}) {
  const label = EXTRA_LABELS[kind]
  const [unit, setUnit] = useState<Unit>('eur')
  const [text, setText] = useState(() => formatEurInputValue(cents))
  /** Amounts sent from here that the bill may still answer with. */
  const sentRef = useRef(new Set<number>())
  const shownRef = useRef(cents)

  // Changed from elsewhere (a receipt read, another phone): show that amount.
  useEffect(() => {
    if (shownRef.current === cents) return
    shownRef.current = cents
    if (sentRef.current.has(cents)) return
    sentRef.current.clear()
    setUnit('eur')
    setText(formatEurInputValue(cents))
  }, [cents])

  const percent = unit === 'percent' ? parsePercent(text) : null
  const amount = unit === 'eur' ? parseExtraInputToCents(text) : null
  const error =
    unit === 'percent'
      ? percent === null
        ? 'Въведи процент от 0 до 100.'
        : null
      : amount && !amount.ok
        ? amount.message
        : null
  const percentCents =
    percent !== null && percent > 0
      ? centsFromPercent(baseCents, percent)
      : null

  function send(next: number) {
    sentRef.current.add(next)
    onCents(next)
  }

  function change(nextUnit: Unit, nextText: string) {
    setUnit(nextUnit)
    setText(nextText)
    if (nextUnit === 'percent') {
      const typed = parsePercent(nextText)
      if (typed !== null) send(centsFromPercent(baseCents, typed))
      else onInvalid()
      return
    }
    const typed = parseExtraInputToCents(nextText)
    if (typed.ok) send(typed.cents)
    else onInvalid()
  }

  const id = `extra-${kind}`
  const hintId = `${id}-hint`
  // What is in the field, not what is saved: it answers while typing.
  const limited =
    limitCents !== undefined && amount?.ok && amount.cents > limitCents
      ? limitCents
      : null
  // Lines changed after the percent was typed; the amount did not.
  const drifted =
    percentCents !== null && cents > 0 && percentCents !== cents
      ? percentCents
      : null

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="-my-2 size-11 text-ink-muted"
          aria-label={`Махни: ${label}`}
          onClick={onRemove}
        >
          <XIcon className="size-4" strokeWidth={2} aria-hidden />
        </Button>
      </div>
      <div className="flex gap-2">
        <Input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          autoFocus={autoFocus}
          value={text}
          onChange={(event) => change(unit, event.target.value)}
          placeholder={unit === 'eur' ? '0,00' : '10'}
          className="h-11 min-w-0 flex-1"
          aria-invalid={error !== null}
          aria-describedby={hintId}
        />
        <div
          className="grid shrink-0 grid-cols-2 gap-1.5"
          role="group"
          aria-label={`${label}: в евро или в проценти`}
        >
          {(['eur', 'percent'] as const).map((option) => (
            <Button
              key={option}
              type="button"
              variant="outline"
              className={cn(
                'size-11 px-0',
                unit === option &&
                  'border-2 border-stamp bg-stamp/10 font-bold text-stamp hover:bg-stamp/15',
              )}
              aria-pressed={unit === option}
              aria-label={option === 'eur' ? 'В евро' : 'В проценти'}
              onClick={() => {
                if (option === unit) return
                // The amount stays on the bill until something is typed.
                setUnit(option)
                setText(option === 'eur' ? formatEurInputValue(cents) : '')
              }}
            >
              {option === 'eur' ? '€' : '%'}
            </Button>
          ))}
        </div>
      </div>
      <p
        id={hintId}
        className={cn(
          'text-xs',
          error
            ? 'text-destructive'
            : limited !== null
              ? 'text-foreground'
              : 'text-muted-foreground',
        )}
      >
        {error ??
          (limited !== null
            ? `Ограничена до ${formatEur(limited)}, колкото са редовете.`
            : percentCents !== null && drifted === null
              ? `Това са ${formatEur(percentCents)}, ${EXTRA_SHARE_RULE_TEXT}.`
              : kind === 'discount'
                ? `Дели се ${EXTRA_SHARE_RULE_TEXT}: който е поръчал повече, получава повече.`
                : `Дели се ${EXTRA_SHARE_RULE_TEXT}: който е поръчал повече, плаща повече.`)}
      </p>
      {drifted !== null ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-11 self-start"
          onClick={() => send(drifted)}
        >
          Сега {text.trim()}% са {formatEur(drifted)}. Промени
        </Button>
      ) : null}
    </div>
  )
}
