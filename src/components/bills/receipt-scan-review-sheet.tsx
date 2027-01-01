import { useMutation, useQuery } from 'convex/react'
import {
  AlertTriangleIcon,
  Loader2Icon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
  ZoomInIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  ForeignMoney,
  NotInEuroButton,
} from '#/components/bills/foreign-money.tsx'
import { ReceiptTapToFullscreen } from '#/components/bills/receipt-tap-to-fullscreen.tsx'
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
import { formatEur } from '#/lib/format-currency.ts'
import { formatEurInput } from '../../../shared/validation/eur.ts'
import {
  validateReceiptImportRow,
  validateReceiptImportSelection,
} from '../../../shared/receipt-import-schema.ts'
import {
  scanLinesTotalCents,
  scanTotalsGapCents,
} from '../../../shared/receipt-scan-trust.ts'
import type { ScannedLine } from '../../../shared/receipt-scan-trust.ts'
import {
  convertForeignRead,
  formatForeign,
  rateOfRead,
  relineAtRate,
} from '../../../shared/receipt-currency.ts'
import type {
  ConvertedRead,
  ForeignRead,
  ReceiptRate,
} from '../../../shared/receipt-currency.ts'
import { EXTRA_LABELS, billExtraRows } from '../../../shared/bill-extras.ts'
import type { PrintedExtras } from '../../../shared/bill-receipts.ts'
import { cn } from '#/lib/utils.ts'
import { GuidanceTarget } from '#/lib/guidance-focus/guidance-target.tsx'
import type { GuidanceFocusHandle } from '#/lib/guidance-focus/use-guidance-focus.ts'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { focusContentInsteadOfField } from '#/lib/dialog-focus.ts'
import type { ImportedLine, ScanImportMode } from '#/hooks/use-receipt-scan.ts'
import { linesCopy } from '#/lib/scan-lines-toast.ts'

export interface ReceiptScanReviewSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  importMode: ScanImportMode
  scanId: Id<'receiptScans'>
  /** The scanned receipt's place on the bill; shown when there are several. */
  receiptPosition?: { number: number; count: number } | null
  /** The photo read, shown small in the header (tap: full size). */
  receiptUrl?: string | null
  /** The read looks like this receipt on the bill (its number), if any. */
  duplicateOfNumber?: number | null
  /** Lines no receipt put there are on the bill: they may be the same ones. */
  besideOwnLines?: boolean
  /** Read again because it is not in euro: ask for its currency at once. */
  asksCurrency?: boolean
  /** Asked before the lines go in: somebody may have paid already. */
  allowsImport: (
    lines: ReadonlyArray<{ unitPriceCents: number; quantity: number }>,
    printed: { discountCents: number; serviceCents: number },
  ) => Promise<boolean>
  /** The lines went in; the caller says so (with „Махни редовете“). */
  /** Lines are in: the status under the photos says so (no toast). */
  onImportSuccess: (lines: ImportedLine[]) => void
  /** Take the read photo off the bill (a receipt added twice). */
  onRemovePhoto?: () => void
  scanReviewGuidance?: GuidanceFocusHandle
}

type RowField = 'name' | 'price' | 'quantity'

interface ReviewRow {
  name: string
  priceInput: string
  quantity: string
  confidence: 'high' | 'low'
  /** Taken out by the Host: not imported, can be put back. */
  removed: boolean
  /** For a receipt not in euro: its place among the lines as printed. */
  from?: number
  /** Its price or count was typed here: a new rate leaves them. */
  typed?: boolean
  /** Added here, not read: taking it out drops it altogether. */
  added?: boolean
  /** A new line's fields not left yet: their errors wait until then. */
  quiet?: readonly RowField[]
}

const NEW_ROW: ReviewRow = {
  name: '',
  priceInput: '',
  quantity: '1',
  confidence: 'high',
  removed: false,
  added: true,
  quiet: ['name', 'price', 'quantity'],
}

function rowFromLine(item: ScannedLine, from?: number): ReviewRow {
  return {
    name: item.name,
    // No price yet: to be typed, or to come with the rate.
    priceInput:
      from !== undefined && item.unitPriceCents === 0
        ? ''
        : formatEurInput(item.unitPriceCents),
    quantity: String(item.quantity),
    confidence: item.confidence,
    removed: false,
    ...(from !== undefined ? { from } : {}),
    ...(from !== undefined && item.unitPriceCents === 0
      ? { quiet: ['price' as const] }
      : {}),
  }
}

/**
 * A receipt not in euro at a rate, or with no rate yet: then its lines are
 * there with no price.
 */
function convertedAt(
  foreign: Parameters<typeof convertForeignRead>[0],
  rate: ReceiptRate | null,
): ConvertedRead {
  if (rate) return convertForeignRead(foreign, rate.perEur)
  return {
    items: foreign.items.map((item, from) => ({
      ...item,
      unitPriceCents: 0,
      from,
    })),
    discountCents: 0,
    serviceCents: 0,
    adjustedUnits: 0,
  }
}

/** A receipt read as euro, as the amounts on screen have it, in hundredths. */
function printedRead(
  rows: readonly ReviewRow[],
  extras: { discountCents: number; serviceCents: number },
  receiptTotalCents: number | undefined,
): ForeignRead {
  return {
    currency: 'EUR',
    items: rows.map((row) => {
      const valid = validateReceiptImportRow({
        name: MISSING_LINE_NAME,
        priceInput: row.priceInput,
        quantityInput: row.quantity,
      })
      return {
        name: row.name,
        // One that cannot go in yet stays empty, to be typed.
        unitPriceCents: valid.ok ? valid.data.unitPriceCents : 0,
        quantity: valid.ok ? valid.data.quantity : 1,
        confidence: row.confidence,
      }
    }),
    receiptTotal: receiptTotalCents,
    discount: extras.discountCents,
    service: extras.serviceCents,
  }
}

/** The name a line for a missing sum starts with, selected to type over. */
export const MISSING_LINE_NAME = 'Пропуснат ред'

/** One thing to check; a missing sum offers a line for that much. */
export interface ScanProblem {
  text: string
  /** „+ Добави ред за …“: a new line with this price. */
  addCents?: number
  /** Or the difference is a service charge / a discount for that much. */
  extra?: { kind: 'discount' | 'service'; cents: number }
  /** Tap opens the photo full size, with this under it (what was read). */
  photoCaption?: string
  /** A reminder, not a problem: it does not hold the import. */
  quiet?: boolean
  /** „Вярно е“: these lines were read right; their „?“ goes. */
  confirmIndexes?: number[]
}

/** A line the read was unsure of, as it was read. */
export interface DoubtfulLine {
  /** Its place in the review's list. */
  index: number
  name: string
  unitPriceCents: number
  quantity: number
}

function readValues(line: DoubtfulLine): string {
  return `${line.name}: ${line.quantity} × ${formatEur(line.unitPriceCents)} = ${formatEur(line.unitPriceCents * line.quantity)}`
}

/** One short sentence per thing to check, most likely cause first. */
export function scanProblemLines({
  nothingRead,
  linesCents,
  extras = {},
  receiptTotalCents,
  doubtful,
  unnamedCents = [],
  noRate = false,
  besideOwnLines = false,
}: {
  nothingRead: boolean
  linesCents: number
  /** The discount and service charge read, as the Host left them. */
  extras?: PrintedExtras
  receiptTotalCents: number | undefined
  doubtful: DoubtfulLine[]
  /** Lines still named „Пропуснат ред“, by what each costs. */
  unnamedCents?: number[]
  /** Not in euro and no rate yet: the currency box asks, not „no total“. */
  noRate?: boolean
  besideOwnLines?: boolean
}): ScanProblem[] {
  const problems: ScanProblem[] = []
  if (nothingRead) {
    problems.push({ text: 'Не намерихме редове. Добави ги на ръка.' })
    return problems
  }
  if (besideOwnLines) {
    problems.push({ text: 'Вече има редове на сметката. Виж да не са същите.' })
  }
  const diff = scanTotalsGapCents(linesCents, receiptTotalCents, extras)
  if (receiptTotalCents === undefined) {
    if (!noRate)
      problems.push({
        text: 'Няма обща сума на снимката. Сравни редовете с бележката.',
      })
  } else if (diff !== 0) {
    problems.push(
      diff < 0
        ? {
            text: `Липсват ${formatEur(-diff)}: има ли пропуснат ред или такса?`,
            addCents: -diff,
            // One already read is not all of it: a line is likelier.
            ...((extras.serviceCents ?? 0) === 0
              ? { extra: { kind: 'service' as const, cents: -diff } }
              : {}),
          }
        : {
            text: `${formatEur(diff)} в повече: има ли отстъпка или излишен ред?`,
            ...((extras.discountCents ?? 0) === 0
              ? { extra: { kind: 'discount' as const, cents: diff } }
              : {}),
          },
    )
  }
  // A quiet reminder; it does not hold the import.
  for (const cents of unnamedCents) {
    problems.push({
      text: `Как се казва редът за ${formatEur(cents)}?`,
      quiet: true,
    })
  }
  if (doubtful.length > 2) {
    problems.push({
      text: `Сравни ${linesCopy(doubtful.length)} (?) със снимката.`,
      photoCaption: `Прочетохме: ${doubtful.map(readValues).join('; ')}`,
      confirmIndexes: doubtful.map((line) => line.index),
    })
  } else {
    for (const line of doubtful) {
      problems.push({
        text: `Сравни „${line.name}“ (${formatEur(line.unitPriceCents * line.quantity)}) със снимката.`,
        photoCaption: `Прочетохме: ${readValues(line)}`,
        confirmIndexes: [line.index],
      })
    }
  }
  return problems
}

/**
 * The check for a scan the phone did not trust to add by itself: the
 * problems first, one line each, then the list from its top („Сравни“
 * scrolls to its line). One tap opens a line to fix or take out.
 */
export function ReceiptScanReviewSheet({
  open,
  onOpenChange,
  importMode,
  scanId,
  receiptPosition,
  receiptUrl = null,
  duplicateOfNumber = null,
  besideOwnLines = false,
  asksCurrency = false,
  allowsImport,
  onImportSuccess,
  onRemovePhoto,
  scanReviewGuidance,
}: ReceiptScanReviewSheetProps) {
  const scan = useQuery(api.receiptScan.getScan, { scanId })
  const importScannedItems = useMutation(api.receiptScan.importScannedItems)

  const [rows, setRows] = useState<ReviewRow[]>([])
  const [extras, setExtras] = useState({ discountCents: 0, serviceCents: 0 })
  /** The rate the lines are in euro at, for a receipt not in euro. */
  const [rate, setRate] = useState<ReceiptRate | null>(null)
  /** Read as euro, and the Host says it is not: in which currency? */
  const [asking, setAsking] = useState(false)
  /** What such a receipt says, once they named it. */
  const [notEuro, setNotEuro] = useState<ForeignRead | null>(null)
  /** The one line open for editing. */
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  /** A duplicate's lines stay folded until asked for. */
  const [showDuplicateLines, setShowDuplicateLines] = useState(false)
  /** A new line whose name takes focus, selected, once it renders. */
  const [focusIndex, setFocusIndex] = useState<number | null>(null)
  /** The photo full size, and what was read for a doubtful line under it. */
  const [photoOpen, setPhotoOpen] = useState(false)
  const [photoCaption, setPhotoCaption] = useState<string | null>(null)
  const initializedScanIdRef = useRef<Id<'receiptScans'> | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const rowRefs = useRef(new Map<number, HTMLElement>())
  /** A line to scroll to (a fresh object each time, to scroll again). */
  const [scrollTarget, setScrollTarget] = useState<{ index: number } | null>(
    null,
  )

  const scanReady =
    scan && scan._id === scanId && scan.status === 'done' ? scan : undefined

  useEffect(() => {
    if (!scanReady) return
    if (initializedScanIdRef.current === scanReady._id) return
    initializedScanIdRef.current = scanReady._id
    const readRate = scanReady.foreign ? rateOfRead(scanReady.foreign) : null
    const initial = scanReady.foreign
      ? convertedAt(scanReady.foreign, readRate).items.map((item) =>
          rowFromLine(item, item.from),
        )
      : (scanReady.extractedItems ?? []).map((item) => rowFromLine(item))
    setRate(readRate)
    setNotEuro(null)
    setAsking(asksCurrency && !scanReady.foreign)
    const firstInvalid = initial.findIndex(
      (row) =>
        !validateReceiptImportRow({
          name: row.name,
          priceInput: row.priceInput,
          quantityInput: row.quantity,
        }).ok,
    )
    setRows(initial)
    setExtras({
      discountCents: scanReady.discountCents ?? 0,
      serviceCents: scanReady.serviceCents ?? 0,
    })
    setShowDuplicateLines(false)
    // A line that cannot go in opens ready to fix. A doubtful one stays
    // closed: the box above names it once, with „Вярно е“. The list opens
    // at its top, in the receipt's order.
    // With no rate yet every line waits for the same thing, said above.
    const waitsForRate = scanReady.foreign !== undefined && readRate === null
    setEditingIndex(firstInvalid === -1 || waitsForRate ? null : firstInvalid)
  }, [scanReady, asksCurrency])

  // „Сравни“ or a new line: bring that line into view.
  useEffect(() => {
    if (scrollTarget === null) return
    const frame = requestAnimationFrame(() => {
      const list = listRef.current
      const row = rowRefs.current.get(scrollTarget.index)
      if (list && row) {
        list.scrollTop = row.offsetTop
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

  // No read to check (taken in, dismissed or its photo removed, here or on
  // another phone, even before it first loaded): close. The status under
  // the photos says where things stand; no toast.
  useEffect(() => {
    if (open && scan === null) onOpenChange(false)
  }, [open, scan, onOpenChange])

  /** The receipt's euro amounts at the rate on screen. */
  const foreign = scanReady?.foreign ?? notEuro
  const converted = foreign ? convertedAt(foreign, rate) : null

  /** The Host corrected the currency or its rate: price the read lines again. */
  function applyRate(next: ReceiptRate) {
    if (foreign && converted) {
      priceAt(next, foreign, converted, rows)
      return
    }
    // Read as euro until now: every amount, one typed here too, is what the
    // paper says, so all of them are in its currency.
    const printed = printedRead(rows, extras, scanReady?.receiptTotalCents)
    setNotEuro(printed)
    setAsking(false)
    priceAt(
      next,
      printed,
      extras,
      rows.map((row, from) => ({ ...row, from, typed: false })),
    )
  }

  function priceAt(
    next: ReceiptRate,
    read: ForeignRead,
    /** The discount and service charge it had until now, in euro. */
    before: { discountCents: number; serviceCents: number },
    current: ReviewRow[],
  ) {
    const at = convertedAt(read, next)
    setRate(next)
    setRows(
      relineAtRate({
        current,
        converted: at.items,
        fromOf: (row) => row.from,
        isTyped: (row) => row.typed === true,
        make: (line, row) => ({
          ...rowFromLine(line, line.from),
          ...(row
            ? {
                name: row.name,
                confidence: row.confidence,
                removed: row.removed,
                added: row.added,
              }
            : {}),
        }),
        missing: 'bringIn',
      }),
    )
    // An amount the Host took off or put in stays theirs.
    setExtras((prev) => ({
      discountCents:
        prev.discountCents === before.discountCents
          ? at.discountCents
          : prev.discountCents,
      serviceCents:
        prev.serviceCents === before.serviceCents
          ? at.serviceCents
          : prev.serviceCents,
    }))
    setEditingIndex(null)
  }

  function setExtra(kind: 'discount' | 'service', cents: number) {
    setExtras((prev) =>
      kind === 'discount'
        ? { ...prev, discountCents: cents }
        : { ...prev, serviceCents: cents },
    )
  }

  /** „Вярно е“: read right after all; the „?“ goes without editing. */
  function confirmRows(indexes: readonly number[]) {
    setRows((prev) =>
      prev.map((r, i) =>
        indexes.includes(i) ? { ...r, confidence: 'high' as const } : r,
      ),
    )
  }

  function updateRow(index: number, patch: Partial<ReviewRow>) {
    setRows((prev) =>
      prev.map((r, i) => (i === index ? { ...r, ...patch } : r)),
    )
  }

  /** Open another line; the one open before shows its errors now. */
  function editRow(index: number | null) {
    if (editingIndex !== null && editingIndex !== index) {
      updateRow(editingIndex, { quiet: [] })
    }
    setEditingIndex(index)
  }

  /**
   * A new line, open and focused. For a missing sum it is whole at once
   * (named „Пропуснат ред“, priced at the gap), so it counts straight away.
   */
  function addRow(priceCents?: number) {
    const index = rows.length
    setRows((prev) => [
      ...prev,
      priceCents === undefined
        ? NEW_ROW
        : {
            ...NEW_ROW,
            name: MISSING_LINE_NAME,
            priceInput: formatEurInput(priceCents),
          },
    ])
    editRow(index)
    setScrollTarget({ index })
    setFocusIndex(index)
  }

  /**
   * „Махни реда“: a read line stays, struck through, to put back; a line
   * added here goes altogether.
   */
  function removeRow(index: number) {
    if (rows[index]?.added) {
      setRows((prev) => prev.filter((_, i) => i !== index))
      setEditingIndex(null)
      setFocusIndex(null)
      return
    }
    updateRow(index, { removed: true })
    editRow(null)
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

  const keptLines = rows.flatMap((row) => {
    if (row.removed) return []
    const validated = validateReceiptImportRow({
      name: row.name,
      priceInput: row.priceInput,
      quantityInput: row.quantity,
    })
    return validated.ok ? [validated.data] : []
  })
  /** What the receipt prints for one of a line, when it is not in euro. */
  const printedPrice = (row: ReviewRow) => {
    if (!foreign || row.from === undefined || rate?.currency === 'EUR') {
      return null
    }
    return formatForeign(
      foreign.items[row.from].unitPriceCents,
      rate?.currency ?? foreign.currency,
    )
  }
  const linesCents = scanLinesTotalCents(keptLines)
  const receiptTotalCents = converted
    ? converted.receiptTotalCents
    : scanReady?.receiptTotalCents
  const nothingRead = scanReady !== undefined && rows.length === 0
  // A duplicate says one thing, under the title; the rest is noise.
  const problems =
    scanReady && duplicateOfNumber === null
      ? scanProblemLines({
          nothingRead,
          linesCents,
          extras,
          receiptTotalCents,
          noRate: foreign !== null && rate === null,
          besideOwnLines,
          doubtful: rows.flatMap((row, index) => {
            if (row.removed || row.confidence !== 'low') return []
            const valid = validateReceiptImportRow({
              name: row.name,
              priceInput: row.priceInput,
              quantityInput: row.quantity,
            })
            return [
              {
                index,
                name: row.name.trim() || `ред ${index + 1}`,
                unitPriceCents: valid.ok ? valid.data.unitPriceCents : 0,
                quantity: valid.ok ? valid.data.quantity : 1,
              },
            ]
          }),
          unnamedCents: rows.flatMap((row) => {
            if (row.removed || row.name.trim() !== MISSING_LINE_NAME) return []
            const valid = validateReceiptImportRow({
              name: row.name,
              priceInput: row.priceInput,
              quantityInput: row.quantity,
            })
            return valid.ok
              ? [valid.data.unitPriceCents * valid.data.quantity]
              : []
          }),
        })
      : []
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

  async function handleImport() {
    const importSelection = validateReceiptImportSelection(selectionInput)
    if (!importSelection.ok || importSelection.data.length === 0) return

    setIsSubmitting(true)
    try {
      if (!(await allowsImport(importSelection.data, extras))) return
      // The import consumes the scan.
      const { lines } = await importScannedItems({
        scanId,
        mode: importMode,
        selectedIndexes: importSelection.checkedIndexes,
        updateRestaurantName: false,
        ...extras,
        ...(foreign && rate
          ? { rate: { currency: rate.currency, perEur: rate.perEur } }
          : {}),
        items: importSelection.data.map((item) => ({
          name: item.name,
          unitPriceCents: item.unitPriceCents,
          quantity: item.quantity,
        })),
      })
      onImportSuccess(lines)
      onOpenChange(false)
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      setIsSubmitting(false)
    }
  }

  // While the currency is asked, the amounts on screen are not known to be euro.
  const importDisabled =
    isSubmitting || asking || keptCount === 0 || selection.ok === false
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
  /** A read that looks like a receipt already in: taking the photo off leads. */
  const duplicateFirst =
    duplicateOfNumber !== null && onRemovePhoto !== undefined
  const importButton = (
    <Button
      type="button"
      variant={duplicateFirst ? 'outline' : 'default'}
      className="h-11 w-full"
      onClick={() => void handleImport()}
      disabled={importDisabled}
    >
      {duplicateFirst && !isSubmitting ? (
        <span className="truncate">Добави ги пак</span>
      ) : (
        importLabel
      )}
    </Button>
  )

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        onOpenAutoFocus={focusContentInsteadOfField}
        {...(subtitle || duplicateOfNumber !== null
          ? {}
          : { 'aria-describedby': undefined })}
        className="mx-auto flex max-h-[85dvh] w-full max-w-lg flex-col gap-0 overflow-hidden rounded-t-xl border-t bg-background p-0 pb-[env(safe-area-inset-bottom)] shadow-lg"
      >
        <SheetClose className="absolute top-2 right-2 z-10 grid size-11 place-items-center rounded-full opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-hidden disabled:pointer-events-none">
          <XIcon className="size-4" aria-hidden />
          <span className="sr-only">Затвори</span>
        </SheetClose>

        <SheetHeader className="flex-row items-center gap-3 pr-14 pb-2 text-left">
          <ReceiptTapToFullscreen
            receiptUrl={receiptUrl}
            label="Виж снимката"
            showHint={false}
            open={photoOpen}
            onOpenChange={(next) => {
              setPhotoOpen(next)
              if (!next) setPhotoCaption(null)
            }}
            caption={photoCaption}
            className="w-[76px] shrink-0"
            thumbnailClassName="mx-auto block h-[88px] w-16 rounded-sm object-cover object-top"
          >
            <span
              aria-hidden
              className="pointer-events-none absolute top-[64px] right-2.5 grid size-5 place-items-center rounded-full bg-ink text-paper"
            >
              <ZoomInIcon className="size-3" strokeWidth={2.25} />
            </span>
            <span
              aria-hidden
              className="mt-1 block text-center text-[11px] leading-tight font-semibold whitespace-nowrap underline underline-offset-2"
            >
              Виж снимката
            </span>
          </ReceiptTapToFullscreen>
          <div className="min-w-0">
            <SheetTitle
              className={cn(duplicateOfNumber === null && 'whitespace-nowrap')}
            >
              {duplicateOfNumber === null
                ? 'Провери редовете'
                : 'Тази бележка вече е добавена?'}
            </SheetTitle>
            {duplicateOfNumber !== null ? (
              <SheetDescription className="mt-1 flex items-start gap-1.5 text-[13px] leading-snug font-semibold text-foreground">
                <AlertTriangleIcon
                  className="mt-0.5 size-3.5 shrink-0 text-stamp"
                  strokeWidth={2}
                  aria-hidden
                />
                <span>
                  Същата сума и редове като бележка {duplicateOfNumber}.
                  {subtitle ? (
                    <span className="block font-normal text-muted-foreground">
                      {subtitle}
                    </span>
                  ) : null}
                </span>
              </SheetDescription>
            ) : subtitle ? (
              <SheetDescription className="text-sm text-muted-foreground">
                {subtitle}
              </SheetDescription>
            ) : null}
          </div>
        </SheetHeader>

        {asking && scanReady && duplicateOfNumber === null ? (
          <div className="px-4 pb-3">
            <ForeignMoney
              currency=""
              receiptTotal={scanReady.receiptTotalCents}
              rate={null}
              adjustedUnits={0}
              onRate={applyRate}
              onKeepEuro={() => setAsking(false)}
            />
          </div>
        ) : foreign ? (
          // On a duplicate too: „Добави ги пак“ takes the lines at this rate.
          <div className="px-4 pb-3">
            <ForeignMoney
              currency={foreign.currency}
              receiptTotal={foreign.receiptTotal}
              rate={rate}
              adjustedUnits={converted?.adjustedUnits ?? 0}
              onRate={applyRate}
            />
          </div>
        ) : null}

        {problems.length > 0 ? (
          // Outside the list, so it stays in view while the list opens on
          // the first line to check.
          <div className="px-4 pb-3">
            <ul
              aria-label="За проверка"
              className="flex flex-col gap-1 border-2 border-dashed border-stamp/60 px-3 py-2 text-[13px] leading-snug font-semibold"
            >
              {problems.map((problem) => (
                <li key={problem.text} className="list-none">
                  <p
                    className={cn(
                      'flex items-start gap-2',
                      problem.quiet && 'font-medium text-ink-muted',
                    )}
                  >
                    {problem.quiet ? (
                      <PencilIcon
                        className="mt-0.5 size-3.5 shrink-0"
                        strokeWidth={2}
                        aria-hidden
                      />
                    ) : (
                      <AlertTriangleIcon
                        className="mt-0.5 size-3.5 shrink-0 text-stamp"
                        strokeWidth={2}
                        aria-hidden
                      />
                    )}
                    <span className="min-w-0 flex-1">
                      {problem.photoCaption ? (
                        // Scrolls to the line, and opens the photo (when it
                        // has one) with what was read under it.
                        <button
                          type="button"
                          className="text-left underline decoration-dotted underline-offset-4"
                          onClick={() => {
                            const line = problem.confirmIndexes?.[0]
                            if (line !== undefined) {
                              setScrollTarget({ index: line })
                            }
                            if (!receiptUrl) return
                            setPhotoCaption(problem.photoCaption ?? null)
                            setPhotoOpen(true)
                          }}
                        >
                          {problem.text}
                        </button>
                      ) : (
                        problem.text
                      )}
                    </span>
                    {problem.confirmIndexes ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="min-h-11 shrink-0"
                        aria-label={
                          problem.confirmIndexes.length === 1
                            ? `Вярно е, ред ${problem.confirmIndexes[0] + 1}`
                            : `Вярно е, всички ${linesCopy(problem.confirmIndexes.length)}`
                        }
                        onClick={() =>
                          confirmRows(problem.confirmIndexes ?? [])
                        }
                      >
                        Вярно е
                      </Button>
                    ) : null}
                  </p>
                  {problem.addCents !== undefined ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-1.5 ml-5.5 min-h-11"
                      onClick={() => addRow(problem.addCents)}
                    >
                      <PlusIcon
                        className="size-4"
                        strokeWidth={1.75}
                        aria-hidden
                      />
                      Добави ред за {formatEur(problem.addCents)}
                    </Button>
                  ) : null}
                  {problem.extra ? (
                    <ExtraProblemButton
                      extra={problem.extra}
                      onAdd={setExtra}
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div
          ref={listRef}
          className={cn(
            'relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4 pb-4',
            scanReady === undefined && 'min-h-[40vh]',
          )}
        >
          {scanReady === undefined ? (
            <div className="flex flex-1 items-center justify-center py-10">
              <p className="text-sm text-muted-foreground">Зареждане…</p>
            </div>
          ) : duplicateOfNumber !== null && !showDuplicateLines ? (
            // Folded: the lines are the same as on the receipt named above.
            <Button
              type="button"
              variant="ghost"
              className="min-h-11 justify-start self-stretch px-1 font-semibold text-ink underline decoration-dotted underline-offset-4"
              onClick={() => setShowDuplicateLines(true)}
            >
              Покажи редовете ({rows.length})
            </Button>
          ) : (
            <>
              {rows.length > 0 ? (
                <ul
                  aria-label="Прочетени редове"
                  className="-mx-1 flex flex-col"
                >
                  {rows.map((row, index) => (
                    <li
                      key={index}
                      ref={(element) => {
                        if (element) rowRefs.current.set(index, element)
                        else rowRefs.current.delete(index)
                      }}
                      className="list-none border-b border-dashed border-rule"
                    >
                      <ReviewRowView
                        row={row}
                        printed={printedPrice(row)}
                        index={index}
                        editing={editingIndex === index}
                        errors={
                          index in rowErrors ? rowErrors[index] : undefined
                        }
                        focusName={focusIndex === index}
                        onFocused={() => setFocusIndex(null)}
                        onEdit={() => editRow(index)}
                        onDone={() => editRow(null)}
                        onChange={(patch) => updateRow(index, patch)}
                        onRemove={() => removeRow(index)}
                      />
                    </li>
                  ))}
                </ul>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                className="min-h-11 justify-start self-stretch px-1 font-semibold text-ink"
                onClick={() => addRow()}
              >
                <PlusIcon className="size-4" strokeWidth={1.75} aria-hidden />
                Добави ред
              </Button>
            </>
          )}
        </div>

        {scanReady && (
          <SheetFooter className="mt-0 gap-3 border-t">
            {duplicateOfNumber !== null ? null : (
              <div className="flex flex-col gap-1 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Редовете</span>
                  <span className="money font-medium">
                    {formatEur(linesCents)}
                  </span>
                </div>
                {billExtraRows(linesCents, extras).map((row) => (
                  <div
                    key={row.kind}
                    className="flex items-center justify-between"
                  >
                    <span className="flex items-center text-muted-foreground">
                      {row.label}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="-my-3 size-11"
                        aria-label={`Махни: ${row.label}`}
                        onClick={() =>
                          setExtra(
                            row.kind === 'discount' ? 'discount' : 'service',
                            0,
                          )
                        }
                      >
                        <XIcon className="size-3.5" aria-hidden />
                      </Button>
                    </span>
                    <span className="money font-medium">
                      {formatEur(row.amountCents)}
                    </span>
                  </div>
                ))}
                {receiptTotalCents !== undefined && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">На бележката</span>
                    <span className="money font-medium">
                      {formatEur(receiptTotalCents)}
                    </span>
                  </div>
                )}
                {foreign || asking || nothingRead ? null : (
                  <NotInEuroButton
                    className="-mb-2 self-start"
                    onClick={() => setAsking(true)}
                  />
                )}
              </div>
            )}
            <div className={cn('flex gap-2', duplicateFirst && 'flex-col')}>
              {duplicateFirst ? (
                <Button
                  type="button"
                  className="h-11 w-full"
                  onClick={onRemovePhoto}
                  disabled={isSubmitting}
                >
                  <Trash2Icon className={ICON.button} aria-hidden />
                  <span className="truncate">Махни снимката</span>
                </Button>
              ) : null}
              {scanReviewGuidance ? (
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

/** „Това е отстъпка“: the whole difference, in one tap. */
function ExtraProblemButton({
  extra,
  onAdd,
}: {
  extra: NonNullable<ScanProblem['extra']>
  onAdd: (kind: 'discount' | 'service', cents: number) => void
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="mt-1.5 ml-5.5 min-h-11"
      onClick={() => onAdd(extra.kind, extra.cents)}
    >
      <PlusIcon className="size-4" strokeWidth={1.75} aria-hidden />
      {EXTRA_LABELS[extra.kind]} {formatEur(extra.cents)}
    </Button>
  )
}

function ReviewRowView({
  row,
  printed,
  index,
  editing,
  errors: allErrors,
  focusName,
  onFocused,
  onEdit,
  onDone,
  onChange,
  onRemove,
}: {
  row: ReviewRow
  /** „3,50 лв.“: the unit price as printed, when it is not in euro. */
  printed: string | null
  index: number
  editing: boolean
  errors?: Partial<Record<'name' | 'price' | 'quantity' | 'note', string>>
  /** Focus the name and select it (a line just added). */
  focusName: boolean
  onFocused: () => void
  onEdit: () => void
  onDone: () => void
  onChange: (patch: Partial<ReviewRow>) => void
  /** „Махни реда“. */
  onRemove: () => void
}) {
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!editing || !focusName) return
    nameRef.current?.focus()
    nameRef.current?.select()
    onFocused()
  }, [editing, focusName, onFocused])
  // A new line's field shows its error once it is left, not while typed.
  const quiet = row.quiet ?? []
  const errors = allErrors
    ? {
        name: quiet.includes('name') ? undefined : allErrors.name,
        price: quiet.includes('price') ? undefined : allErrors.price,
        quantity: quiet.includes('quantity') ? undefined : allErrors.quantity,
      }
    : undefined
  const leave = (field: RowField) => () => {
    if (quiet.includes(field)) {
      onChange({ quiet: quiet.filter((f) => f !== field) })
    }
  }
  const label = row.name.trim() || `ред ${index + 1}`
  const errorId = (field: string) => `scan-row-${index}-${field}-error`
  const firstError = errors?.name ?? errors?.price ?? errors?.quantity
  const doneOnEnter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') onDone()
  }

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

  if (!editing) {
    const validated = validateReceiptImportRow({
      name: row.name,
      priceInput: row.priceInput,
      quantityInput: row.quantity,
    })
    const euro = validated.ok
      ? `${validated.data.quantity} × ${formatEur(validated.data.unitPriceCents)}`
      : null
    // „12 × 1,79 € (3,50 лв.)“; with no euro price yet „12 × 3,50 лв.“.
    const sums =
      printed === null
        ? euro
        : euro
          ? `${euro} (${printed})`
          : `${row.quantity} × ${printed}`
    return (
      <button
        type="button"
        onClick={onEdit}
        aria-label={`Промени ${label}`}
        className={cn(
          'min-h-[52px] w-full px-1 py-2 text-left hover:bg-paper-2',
          row.confidence === 'low' && 'bg-accent/50',
        )}
      >
        <span className="flex items-baseline gap-1">
          {row.confidence === 'low' ? (
            <span className="shrink-0 font-bold text-stamp" title="Под въпрос">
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
          {firstError ?? sums}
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
      <div className="flex items-center gap-2">
        {row.confidence === 'low' ? (
          // Stays while the row is open: this is the line to compare.
          <span
            className="w-3 shrink-0 text-center font-bold text-stamp"
            title="Под въпрос"
          >
            ?
          </span>
        ) : null}
        <Input
          ref={nameRef}
          value={row.name}
          onChange={(e) => onChange({ name: e.target.value })}
          onBlur={leave('name')}
          onKeyDown={doneOnEnter}
          name={`items.${index}.name`}
          autoComplete="off"
          placeholder="Име на реда"
          aria-label={`Име, ред ${index + 1}`}
          className="h-10 focus-visible:border-ink focus-visible:shadow-[0_2px_0_0_var(--ink)]"
          aria-invalid={Boolean(errors?.name)}
          aria-describedby={errors?.name ? errorId('name') : undefined}
        />
      </div>
      {errors?.name ? (
        <p id={errorId('name')} className="text-xs text-destructive">
          {errors.name}
        </p>
      ) : null}
      <div
        className="flex gap-2 text-[11px] font-semibold text-ink-muted"
        aria-hidden
      >
        <span className="flex-1">
          Цена за бройка (€){printed ? `, на бележката ${printed}` : null}
        </span>
        <span className="invisible">×</span>
        <span className="w-16">Бройки</span>
      </div>
      <div className="-mt-1 flex items-center gap-2">
        <Input
          value={row.priceInput}
          onChange={(e) =>
            onChange({ priceInput: e.target.value, typed: true })
          }
          onBlur={leave('price')}
          onKeyDown={doneOnEnter}
          name={`items.${index}.price`}
          autoComplete="off"
          inputMode="decimal"
          placeholder="12,50…"
          aria-label={`Цена за бройка (€), ред ${index + 1}`}
          className="h-10 flex-1"
          aria-invalid={Boolean(errors?.price)}
          aria-describedby={errors?.price ? errorId('price') : undefined}
        />
        <span className="text-muted-foreground" aria-hidden>
          ×
        </span>
        <Input
          value={row.quantity}
          onChange={(e) => onChange({ quantity: e.target.value, typed: true })}
          onBlur={leave('quantity')}
          onKeyDown={doneOnEnter}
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
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="min-h-11 self-start text-destructive"
        onClick={onRemove}
      >
        <Trash2Icon className="size-4" strokeWidth={1.75} aria-hidden />
        Махни реда
      </Button>
    </div>
  )
}
