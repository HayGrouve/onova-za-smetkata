import { useMutation, useQuery } from 'convex/react'
import {
  AlertTriangleIcon,
  Loader2Icon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '#/components/ui/sheet.tsx'
import { ICON } from '#/lib/app-icons.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import { getScanDismissCopy } from '#/lib/destructive-action-copy.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { formatEurInput } from '../../../shared/validation/eur.ts'
import {
  validateReceiptImportRow,
  validateReceiptImportSelection,
} from '../../../shared/receipt-import-schema.ts'
import {
  firstScanProblemIndex,
  scanLinesTotalCents,
  scanTotalsDiffer,
} from '../../../shared/receipt-scan-trust.ts'
import { cn } from '#/lib/utils.ts'
import { GuidanceTarget } from '#/lib/guidance-focus/guidance-target.tsx'
import type { GuidanceFocusHandle } from '#/lib/guidance-focus/use-guidance-focus.ts'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { focusContentInsteadOfField } from '#/lib/dialog-focus.ts'
import type { ScanImportMode } from '#/hooks/use-receipt-scan.ts'

export interface ReceiptScanReviewSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  billId: Id<'bills'>
  importMode: ScanImportMode
  scanId: Id<'receiptScans'>
  /** The scanned receipt's place on the bill; shown when there are several. */
  receiptPosition?: { number: number; count: number } | null
  onImportSuccess?: () => void
  scanReviewGuidance?: GuidanceFocusHandle
}

interface ReviewRow {
  name: string
  priceInput: string
  quantity: string
  confidence: 'high' | 'low'
  /** Taken out by the Host: not imported, can be put back. */
  removed: boolean
  /** Open for editing; a row that cannot be imported as read starts open. */
  editing: boolean
}

function linesCopy(count: number): string {
  return count === 1 ? '1 ред' : `${count} реда`
}

/**
 * The check for a scan the phone did not trust to add by itself: the
 * problems first (totals that miss, uncertain lines), then one tap per line to
 * fix or take it out.
 */
export function ReceiptScanReviewSheet({
  open,
  onOpenChange,
  billId,
  importMode,
  scanId,
  receiptPosition,
  onImportSuccess,
  scanReviewGuidance,
}: ReceiptScanReviewSheetProps) {
  const scan = useQuery(api.receiptScan.getLatestScan, { billId })
  const importScannedItems = useMutation(api.receiptScan.importScannedItems)
  const dismissScan = useMutation(api.receiptScan.dismissScan)
  const { confirm } = useConfirmAction()

  const [rows, setRows] = useState<ReviewRow[]>([])
  const [isSubmitting, setIsSubmitting] = useState(false)
  const initializedScanIdRef = useRef<Id<'receiptScans'> | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const rowRefs = useRef(new Map<number, HTMLElement>())
  const [scrollTarget, setScrollTarget] = useState<number | null>(null)

  const scanReady = scan && scan._id === scanId ? scan : undefined

  useEffect(() => {
    if (!scanReady) return
    if (initializedScanIdRef.current === scanReady._id) return
    initializedScanIdRef.current = scanReady._id
    const initial: ReviewRow[] = (scanReady.extractedItems ?? []).map(
      (item) => {
        const priceInput = formatEurInput(item.unitPriceCents)
        const quantity = String(item.quantity)
        const invalid = !validateReceiptImportRow({
          name: item.name,
          priceInput,
          quantityInput: quantity,
        }).ok
        return {
          name: item.name,
          priceInput,
          quantity,
          confidence: item.confidence,
          removed: false,
          editing: invalid,
        }
      },
    )
    setRows(initial)
    setScrollTarget(
      firstScanProblemIndex(
        initial.map((row) => ({ ...row, invalid: row.editing })),
      ),
    )
  }, [scanReady])

  // Open on the first line to check, not on a list of fine ones above it.
  useEffect(() => {
    if (scrollTarget === null) return
    const frame = requestAnimationFrame(() => {
      const list = listRef.current
      const row = rowRefs.current.get(scrollTarget)
      if (list && row) {
        list.scrollTop = Math.max(0, row.offsetTop - 12)
      }
    })
    return () => {
      cancelAnimationFrame(frame)
    }
  }, [scrollTarget])

  useEffect(() => {
    if (!open) {
      initializedScanIdRef.current = null
      setScrollTarget(null)
    }
  }, [open])

  function updateRow(index: number, patch: Partial<ReviewRow>) {
    setRows((prev) =>
      prev.map((r, i) => (i === index ? { ...r, ...patch } : r)),
    )
  }

  const selectionInput = rows.map((row) => ({
    checked: !row.removed,
    name: row.name,
    priceInput: row.priceInput,
    quantityInput: row.quantity,
  }))
  const selection = validateReceiptImportSelection(selectionInput)
  const rowErrors = selection.ok === false ? selection.rowErrors : {}
  const keptCount = rows.filter((r) => !r.removed).length
  const lowCount = rows.filter(
    (r) => !r.removed && r.confidence === 'low',
  ).length

  const keptLines = rows.flatMap((row) => {
    if (row.removed) return []
    const validated = validateReceiptImportRow({
      name: row.name,
      priceInput: row.priceInput,
      quantityInput: row.quantity,
    })
    return validated.ok ? [validated.data] : []
  })
  const linesCents = scanLinesTotalCents(keptLines)
  const receiptTotalCents = scanReady?.receiptTotalCents
  const mismatch = scanTotalsDiffer(linesCents, receiptTotalCents)
  const nothingRead = scanReady !== undefined && rows.length === 0
  const subtitle = [
    receiptPosition && receiptPosition.count > 1
      ? `Бележка ${receiptPosition.number} от ${receiptPosition.count}`
      : null,
    importMode === 'replaceReceipt'
      ? 'Заменят досегашните редове от тази бележка.'
      : importMode === 'replace'
        ? 'Заменят всички редове на сметката.'
        : null,
  ]
    .filter(Boolean)
    .join(' · ')

  async function handleCancel() {
    // Dismissing deletes the scan; nothing to lose when nothing was read.
    if (rows.length > 0 && !(await confirm(getScanDismissCopy()))) return
    await dismissScan({ scanId })
    onOpenChange(false)
  }

  async function handleImport() {
    const importSelection = validateReceiptImportSelection(selectionInput)
    if (!importSelection.ok || importSelection.data.length === 0) return

    setIsSubmitting(true)
    try {
      // The import consumes the scan.
      await importScannedItems({
        scanId,
        mode: importMode,
        selectedIndexes: importSelection.checkedIndexes,
        updateRestaurantName: false,
        items: importSelection.data.map((item) => ({
          name: item.name,
          unitPriceCents: item.unitPriceCents,
          quantity: item.quantity,
        })),
      })
      const count = importSelection.data.length
      toast.success(
        importMode === 'add'
          ? count === 1
            ? '1 ред добавен'
            : `${count} реда добавени`
          : `Редовете са заменени с ${linesCopy(count)}`,
      )
      onImportSuccess?.()
      onOpenChange(false)
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      setIsSubmitting(false)
    }
  }

  const importDisabled =
    isSubmitting || keptCount === 0 || selection.ok === false
  const importLabel = isSubmitting ? (
    <>
      <Loader2Icon
        className={cn(ICON.button, 'animate-spin motion-reduce:animate-none')}
        aria-hidden
      />
      <span className="truncate">Добавяне…</span>
    </>
  ) : (
    <span className="truncate">
      {importMode === 'add'
        ? `Добави ${linesCopy(keptCount)}`
        : `Замени с ${linesCopy(keptCount)}`}
    </span>
  )
  const importButton = (
    <Button
      type="button"
      className="h-11 w-full"
      onClick={() => void handleImport()}
      disabled={importDisabled}
    >
      {importLabel}
    </Button>
  )

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        onOpenAutoFocus={focusContentInsteadOfField}
        {...(subtitle ? {} : { 'aria-describedby': undefined })}
        className="mx-auto flex max-h-[85dvh] w-full max-w-lg flex-col gap-0 overflow-hidden rounded-t-xl border-t bg-background p-0 pb-[env(safe-area-inset-bottom)] shadow-lg"
      >
        <SheetClose className="absolute top-2 right-2 z-10 grid size-11 place-items-center rounded-full opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-hidden disabled:pointer-events-none">
          <XIcon className="size-4" aria-hidden />
          <span className="sr-only">Затвори</span>
        </SheetClose>

        <SheetHeader className="pb-2 text-center">
          <SheetTitle className="px-8 text-center">Провери редовете</SheetTitle>
          {subtitle ? (
            <SheetDescription className="text-center text-sm text-muted-foreground">
              {subtitle}
            </SheetDescription>
          ) : null}
        </SheetHeader>

        {scanReady ? (
          // Outside the list, so it stays in view while the list opens on
          // the first line to check.
          <div className="px-4 pb-3 empty:hidden">
            <ScanProblems
              nothingRead={nothingRead}
              linesCents={linesCents}
              receiptTotalCents={receiptTotalCents}
              mismatch={mismatch}
              lowCount={lowCount}
            />
          </div>
        ) : null}

        <div
          ref={listRef}
          className={cn(
            'relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-4 pb-4',
            scanReady === undefined && 'min-h-[40vh]',
          )}
        >
          {scanReady === undefined && (
            <div className="flex flex-1 items-center justify-center py-10">
              <p className="text-sm text-muted-foreground">Зареждане…</p>
            </div>
          )}

          {rows.length > 0 ? (
            <ul aria-label="Прочетени редове" className="-mx-1 flex flex-col">
              {rows.map((row, index) => (
                <li
                  key={index}
                  ref={(element) => {
                    if (element) rowRefs.current.set(index, element)
                    else rowRefs.current.delete(index)
                  }}
                  className="list-none border-b border-dashed border-rule last:border-b-0"
                >
                  <ReviewRowView
                    row={row}
                    index={index}
                    errors={index in rowErrors ? rowErrors[index] : undefined}
                    onChange={(patch) => updateRow(index, patch)}
                  />
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {scanReady && (
          <SheetFooter className="mt-0 gap-3 border-t">
            <div className="flex flex-col gap-1 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Редовете</span>
                <span className="money font-medium">
                  {formatEur(linesCents)}
                </span>
              </div>
              {receiptTotalCents !== undefined && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">На бележката</span>
                  <span className="money font-medium">
                    {formatEur(receiptTotalCents)}
                  </span>
                </div>
              )}
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-11"
                onClick={() => void handleCancel()}
                disabled={isSubmitting}
              >
                Отказ
              </Button>
              {nothingRead ? null : scanReviewGuidance ? (
                <GuidanceTarget
                  stepId="scan-review"
                  focus={scanReviewGuidance}
                  className="min-w-0 flex-1"
                >
                  {importButton}
                </GuidanceTarget>
              ) : (
                <div className="min-w-0 flex-1">{importButton}</div>
              )}
            </div>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  )
}

/** What made the phone ask: shown above the lines. */
function ScanProblems({
  nothingRead,
  linesCents,
  receiptTotalCents,
  mismatch,
  lowCount,
}: {
  nothingRead: boolean
  linesCents: number
  receiptTotalCents: number | undefined
  mismatch: boolean
  lowCount: number
}) {
  const problems: string[] = []
  if (nothingRead) {
    problems.push('Не намерихме редове на снимката. Въведи ги на ръка.')
  } else if (receiptTotalCents === undefined) {
    problems.push('Не намерихме общата сума. Сравни редовете с бележката.')
  } else if (mismatch) {
    const diff = linesCents - receiptTotalCents
    problems.push(
      `Редовете дават ${formatEur(linesCents)}, а на бележката пише ${formatEur(receiptTotalCents)}. Провери ${diff > 0 ? 'за излишен ред' : 'дали липсва ред'}.`,
    )
  }
  if (lowCount > 0) {
    problems.push(
      lowCount === 1
        ? '1 ред е разчетен несигурно (?). Провери го по снимката.'
        : `${lowCount} реда са разчетени несигурно (?). Провери ги по снимката.`,
    )
  }
  if (problems.length === 0) return null
  return (
    <div
      role="status"
      className="flex flex-col gap-1.5 border-2 border-dashed border-stamp/60 px-3 py-2.5 text-[13px] leading-snug font-semibold"
    >
      {problems.map((problem) => (
        <p key={problem} className="flex items-start gap-2">
          <AlertTriangleIcon
            className="mt-0.5 size-3.5 shrink-0 text-stamp"
            strokeWidth={2}
            aria-hidden
          />
          {problem}
        </p>
      ))}
    </div>
  )
}

function ReviewRowView({
  row,
  index,
  errors,
  onChange,
}: {
  row: ReviewRow
  index: number
  errors?: Partial<Record<'name' | 'price' | 'quantity' | 'note', string>>
  onChange: (patch: Partial<ReviewRow>) => void
}) {
  const label = row.name.trim() || `ред ${index + 1}`
  const errorId = (field: string) => `scan-row-${index}-${field}-error`
  const firstError = errors?.name ?? errors?.price ?? errors?.quantity

  if (row.removed) {
    return (
      <div className="flex min-h-[52px] items-center gap-2 px-1">
        <span className="min-w-0 flex-1 text-ink-muted line-through wrap-anywhere">
          {label}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-h-11"
          aria-label={`Върни ${label}`}
          onClick={() => onChange({ removed: false })}
        >
          <Undo2Icon className="size-4" strokeWidth={1.75} aria-hidden />
          Върни
        </Button>
      </div>
    )
  }

  if (!row.editing) {
    const validated = validateReceiptImportRow({
      name: row.name,
      priceInput: row.priceInput,
      quantityInput: row.quantity,
    })
    return (
      <button
        type="button"
        onClick={() => onChange({ editing: true })}
        aria-label={`Промени ${label}`}
        className={cn(
          'min-h-[52px] w-full px-1 py-2 text-left hover:bg-paper-2',
          row.confidence === 'low' && 'bg-accent/50',
        )}
      >
        <span className="flex items-baseline gap-1">
          {row.confidence === 'low' ? (
            <span
              className="shrink-0 font-bold text-stamp"
              title="Несигурно разчетен"
            >
              ?
            </span>
          ) : null}
          <span className="min-w-0 font-medium wrap-anywhere">{label}</span>
          <span className="leader" aria-hidden />
          <span className="shrink-0 font-semibold">
            {validated.ok
              ? formatEur(
                  validated.data.unitPriceCents * validated.data.quantity,
                )
              : null}
          </span>
        </span>
        <span
          className={cn(
            'mt-0.5 block text-[11px] text-ink-muted',
            firstError && 'font-semibold text-destructive',
          )}
        >
          {firstError ?? `${row.quantity} × ${row.priceInput} €`}
        </span>
      </button>
    )
  }

  return (
    <div
      className={cn(
        'flex flex-col gap-2 px-1 py-3',
        row.confidence === 'low' && 'bg-accent/50',
      )}
    >
      <Input
        value={row.name}
        onChange={(e) => onChange({ name: e.target.value })}
        name={`items.${index}.name`}
        autoComplete="off"
        placeholder="Наименование"
        aria-label={`Наименование, ред ${index + 1}`}
        className="h-10"
        aria-invalid={Boolean(errors?.name)}
        aria-describedby={errors?.name ? errorId('name') : undefined}
      />
      {errors?.name ? (
        <p id={errorId('name')} className="text-xs text-destructive">
          {errors.name}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <Input
          value={row.priceInput}
          onChange={(e) => onChange({ priceInput: e.target.value })}
          name={`items.${index}.price`}
          autoComplete="off"
          inputMode="decimal"
          placeholder="12,50…"
          aria-label={`Цена (€), ред ${index + 1}`}
          className="h-10 flex-1"
          aria-invalid={Boolean(errors?.price)}
          aria-describedby={errors?.price ? errorId('price') : undefined}
        />
        <span className="text-muted-foreground" aria-hidden>
          ×
        </span>
        <Input
          value={row.quantity}
          onChange={(e) => onChange({ quantity: e.target.value })}
          name={`items.${index}.quantity`}
          autoComplete="off"
          inputMode="numeric"
          placeholder="1…"
          aria-label={`Бройки, ред ${index + 1}`}
          className="h-10 w-16"
          aria-invalid={Boolean(errors?.quantity)}
          aria-describedby={errors?.quantity ? errorId('quantity') : undefined}
        />
      </div>
      {errors?.price ? (
        <p id={errorId('price')} className="text-xs text-destructive">
          {errors.price}
        </p>
      ) : null}
      {errors?.quantity ? (
        <p id={errorId('quantity')} className="text-xs text-destructive">
          {errors.quantity}
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-h-11 text-destructive"
          onClick={() => onChange({ removed: true, editing: false })}
        >
          <Trash2Icon className="size-4" strokeWidth={1.75} aria-hidden />
          Махни реда
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-11"
          onClick={() => onChange({ editing: false })}
        >
          Готово
        </Button>
      </div>
    </div>
  )
}
