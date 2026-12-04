import { motion } from 'motion/react'
import { useRef, useState } from 'react'
import {
  AlertTriangleIcon,
  CameraIcon,
  CheckIcon,
  ImageIcon,
  Loader2Icon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
  Undo2Icon,
} from 'lucide-react'
import { ItemEditSheet } from '#/components/bills/item-edit-sheet.tsx'
import { ReceiptStrip } from '#/components/host/receipt-strip.tsx'
import { Button } from '#/components/ui/button.tsx'
import type { useReceiptScan } from '#/hooks/use-receipt-scan.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { GuidanceTarget } from '#/lib/guidance-focus/guidance-target.tsx'
import type { GuidanceFocusHandle } from '#/lib/guidance-focus/use-guidance-focus.ts'
import { cn } from '#/lib/utils.ts'
import {
  receiptsCheckTotal,
  shortReceipts,
} from '../../../shared/bill-receipts.ts'
import { MISSING_LINE_NAME } from '#/components/bills/receipt-scan-review-sheet.tsx'
import type { Doc, Id } from '../../../convex/_generated/dataModel'

/**
 * Сглобяване: the receipt is built on the paper itself. Scan the paper
 * receipt (lines print in), or add and edit lines by hand.
 */
export function AssembleLines({
  billId,
  items,
  receiptScan,
  receiptUploaded,
  itemsSubtotalCents,
  guidanceFocus,
}: {
  billId: Id<'bills'>
  items: Doc<'items'>[]
  receiptScan: ReturnType<typeof useReceiptScan>
  receiptUploaded: boolean
  itemsSubtotalCents: number
  guidanceFocus: GuidanceFocusHandle
}) {
  const [editing, setEditing] = useState<Doc<'items'> | null>(null)
  const [adding, setAdding] = useState(false)
  /**
   * How the new line opens: from the photos (a receipt line, „Нов ред“), and
   * for a missing sum with that price, on that receipt.
   */
  const [addFor, setAddFor] = useState<AddLineFor>({})
  const addLine = (options: AddLineFor = {}) => {
    setAddFor(options)
    setAdding(true)
  }
  const sorted = [...items].sort((a, b) => a.sortOrder - b.sortOrder)
  const hasItems = sorted.length > 0
  const receipts = receiptScan.receipts
  const checkTotal = receiptsCheckTotal(receipts, items)
  const reading = receiptScan.isReading

  const fileInputs = (
    <>
      <input
        ref={receiptScan.galleryInputRef}
        type="file"
        accept="image/*,.heic,.heif"
        multiple
        className="hidden"
        onChange={receiptScan.handleReceiptChange}
      />
      <input
        ref={receiptScan.cameraInputRef}
        type="file"
        accept="image/*,.heic,.heif"
        capture="environment"
        className="hidden"
        onChange={receiptScan.handleReceiptChange}
      />
    </>
  )

  const uploadButtons = (
    <div className="flex w-full max-w-[300px] flex-col gap-2">
      <Button
        type="button"
        disabled={receiptScan.isOcrBusy}
        onClick={receiptScan.openCamera}
      >
        <CameraIcon className="size-4" strokeWidth={1.75} aria-hidden />
        {receiptScan.isUploading ? 'Качване...' : 'Снимай бележката'}
      </Button>
      <Button
        type="button"
        variant="outline"
        disabled={receiptScan.isOcrBusy}
        onClick={receiptScan.openGallery}
      >
        <ImageIcon className="size-4" strokeWidth={1.75} aria-hidden />
        От галерията
      </Button>
    </div>
  )

  return (
    <section aria-label="Редове">
      {fileInputs}

      {receiptUploaded ? (
        <div className="mb-3">
          <ReceiptStrip
            receipts={receipts}
            lines={items}
            scanningReceiptId={receiptScan.scanningReceiptId}
            busy={receiptScan.isOcrBusy}
            canAdd={receiptScan.canAddReceipt}
            onScan={(receiptId) => void receiptScan.scanReceipt(receiptId)}
            onRemove={receiptScan.removeReceiptPhoto}
            onTakePhoto={receiptScan.openCamera}
            onPickFromGallery={receiptScan.openGallery}
          />
          <ReceiptReadStatus
            receiptScan={receiptScan}
            hasItems={hasItems}
            checkTotal={checkTotal}
            linesCents={itemsSubtotalCents}
            guidanceFocus={guidanceFocus}
            onAddLine={addLine}
            lines={items}
          />
        </div>
      ) : null}

      {reading && !hasItems ? (
        <PrintingSkeleton />
      ) : !hasItems && receiptUploaded ? (
        // No lines and nothing being read: typing them in is always at hand,
        // as a link under the photo's own buttons.
        <GuidanceTarget stepId="items" focus={guidanceFocus}>
          <Button
            type="button"
            variant="link"
            className="mt-1 h-11 px-0 text-ink underline decoration-dotted underline-offset-4"
            onClick={() => addLine({ receiptLine: true })}
          >
            Добави ред на ръка
          </Button>
        </GuidanceTarget>
      ) : !hasItems ? (
        <GuidanceTarget stepId="scan-upload" focus={guidanceFocus}>
          <div className="my-2 border-2 border-dashed border-rule px-4 py-8 text-center">
            <p className="font-display text-[15px] font-bold">Празна бележка</p>
            <p className="mx-auto mt-2 max-w-[32ch] text-[12px] leading-relaxed text-ink-muted">
              Снимай касовата бележка и редовете ще се отпечатат тук. Или ги
              въведи на ръка.
            </p>
            <div className="mt-5 flex flex-col items-center gap-2">
              {receiptScan.receiptsLoading ? null : uploadButtons}
              <GuidanceTarget stepId="items" focus={guidanceFocus}>
                <Button
                  type="button"
                  variant="link"
                  className="mt-1"
                  onClick={() => addLine()}
                >
                  Добави ред на ръка
                </Button>
              </GuidanceTarget>
            </div>
          </div>
        </GuidanceTarget>
      ) : (
        <>
          <ul className="-mx-2">
            {sorted.map((item, index) => (
              <motion.li
                key={item._id}
                initial={{ opacity: 0, y: -8, clipPath: 'inset(0 0 100% 0)' }}
                animate={{ opacity: 1, y: 0, clipPath: 'inset(0 0 0% 0)' }}
                transition={{
                  duration: 0.3,
                  delay: Math.min(index, 12) * 0.05,
                }}
                className="list-none"
              >
                <button
                  type="button"
                  onClick={() => setEditing(item)}
                  className="min-h-[52px] w-full px-2 py-2 text-left hover:bg-paper-2"
                  aria-label={`Редактирай ${item.name}`}
                >
                  <span className="flex items-baseline">
                    <span className="min-w-0 font-medium wrap-anywhere">
                      {item.name}
                    </span>
                    <span className="leader" aria-hidden />
                    <span className="shrink-0 font-semibold">
                      {formatEur(item.unitPriceCents * item.quantity)}
                    </span>
                  </span>
                  <span
                    className={cn(
                      'mt-0.5 block text-[11px] text-ink-muted',
                      item.unitPriceCents <= 0 &&
                        'font-semibold text-destructive',
                    )}
                  >
                    {item.unitPriceCents <= 0
                      ? 'Без цена. Докосни, за да я въведеш.'
                      : `${item.quantity} × ${formatEur(item.unitPriceCents)}`}
                  </span>
                </button>
              </motion.li>
            ))}
          </ul>
          <div className="mt-2 flex flex-wrap gap-2">
            <GuidanceTarget stepId="items" focus={guidanceFocus}>
              <Button type="button" variant="outline" onClick={() => addLine()}>
                <PlusIcon className="size-4" strokeWidth={1.75} aria-hidden />
                Добави ред
              </Button>
            </GuidanceTarget>
            {!receiptUploaded && !receiptScan.receiptsLoading ? (
              <Button
                type="button"
                variant="outline"
                disabled={receiptScan.isOcrBusy}
                onClick={receiptScan.openCamera}
              >
                <CameraIcon className="size-4" strokeWidth={1.75} aria-hidden />
                Снимай бележката
              </Button>
            ) : null}
          </div>
          <p className="mt-3 text-[11px] text-ink-muted">
            Данък или такса за обслужване? Добави ги като отделен ред.
          </p>
        </>
      )}

      <ItemEditSheet
        open={adding || editing !== null}
        onOpenChange={(open) => {
          if (!open) {
            setAdding(false)
            setEditing(null)
          }
        }}
        billId={billId}
        item={editing ?? undefined}
        defaultPriceCents={editing ? undefined : addFor.priceCents}
        defaultName={
          editing || addFor.priceCents === undefined
            ? undefined
            : MISSING_LINE_NAME
        }
        receiptId={editing ? undefined : addFor.receiptId}
        receiptLine={!editing && addFor.receiptLine === true}
      />
    </section>
  )
}

interface AddLineFor {
  priceCents?: number
  receiptId?: Id<'billReceipts'>
  /** Opened from the photos: a line of the receipt. */
  receiptLine?: boolean
}

/**
 * Under the receipt photos: the photo being read, a read waiting for the
 * Host's check, why one could not be read, or how the lines compare with the
 * printed totals once all are in. Every photo is read by itself once
 * uploaded, so there is no read button in the normal case. The live region
 * stays mounted; only its text changes.
 */
function ReceiptReadStatus({
  receiptScan,
  hasItems,
  checkTotal,
  linesCents,
  guidanceFocus,
  onAddLine,
  lines,
}: {
  receiptScan: ReturnType<typeof useReceiptScan>
  hasItems: boolean
  checkTotal: { totalCents: number; receiptCount: number } | null
  linesCents: number
  guidanceFocus: GuidanceFocusHandle
  /** Opens a new line, with the missing sum as its price when given. */
  onAddLine: (options: AddLineFor) => void
  lines: Doc<'items'>[]
}) {
  const { receipts, nextScan, failedRead, unreviewedScan } = receiptScan
  const numberOf = (receiptId: string | null | undefined) => {
    const index = receipts.findIndex((r) => r._id === receiptId)
    return receipts.length > 1 && index !== -1 ? index + 1 : null
  }
  const undoneReceipt = receipts.find(
    (r) =>
      r.importedAt === undefined && receiptScan.undoneReceiptIds.has(r._id),
  )

  let tone: 'muted' | 'busy' | 'warn' | 'ok' = 'muted'
  let message: string | null = null
  let actions: React.ReactNode = null

  const statusRef = useRef<HTMLParagraphElement>(null)
  const undo = receiptScan.undoLastImport
  const undoButton = undo ? (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() => {
        undo()
        // The button goes with the lines: keep focus on what happened.
        statusRef.current?.focus()
      }}
    >
      <Undo2Icon className="size-4" strokeWidth={1.75} aria-hidden />
      Отмени
    </Button>
  ) : null

  if (receiptScan.isReading) {
    tone = 'busy'
    const number = numberOf(receiptScan.readingReceiptId)
    message = receiptScan.isUploading
      ? 'Качваме снимката…'
      : number
        ? `Четем бележка ${number} от ${receipts.length}…`
        : 'Четем бележката…'
  } else if (unreviewedScan) {
    message = 'Прочетохме бележката. Провери редовете, преди да ги добавим.'
    actions = (
      <>
        <GuidanceTarget stepId="scan-review" focus={guidanceFocus}>
          <Button
            type="button"
            size="sm"
            onClick={() => receiptScan.reopenReview()}
          >
            Провери редовете
          </Button>
        </GuidanceTarget>
        {receiptScan.queuedReads > 0 ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={receiptScan.readNextQueued}
          >
            Прочети следващата
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => void receiptScan.dismissUnreviewed()}
        >
          Откажи
        </Button>
      </>
    )
  } else if (failedRead) {
    tone = 'warn'
    message = failedRead.message
    actions =
      failedRead.kind === 'photo' ? (
        <>
          <GuidanceTarget stepId="scan-run-ocr" focus={guidanceFocus}>
            <Button
              type="button"
              size="sm"
              variant={hasItems ? 'outline' : 'default'}
              onClick={() => receiptScan.retakePhoto(failedRead.receiptId)}
            >
              <CameraIcon className="size-4" strokeWidth={1.75} aria-hidden />
              Снимай пак
            </Button>
          </GuidanceTarget>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              void receiptScan.removeReceiptPhoto(failedRead.receiptId)
            }
          >
            <Trash2Icon className="size-4" strokeWidth={1.75} aria-hidden />
            Махни снимката
          </Button>
        </>
      ) : (
        <GuidanceTarget stepId="scan-run-ocr" focus={guidanceFocus}>
          <Button
            type="button"
            size="sm"
            variant={hasItems ? 'outline' : 'default'}
            onClick={receiptScan.retryRead}
          >
            <RotateCcwIcon className="size-4" strokeWidth={1.75} aria-hidden />
            Опитай пак
          </Button>
        </GuidanceTarget>
      )
  } else if (undoneReceipt) {
    const number = numberOf(undoneReceipt._id)
    message = number
      ? `Редовете на бележка ${number} са махнати.`
      : 'Редовете на бележката са махнати.'
    actions = (
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => void receiptScan.scanReceipt(undoneReceipt._id)}
      >
        <RotateCcwIcon className="size-4" strokeWidth={1.75} aria-hidden />
        Прочети пак
      </Button>
    )
  } else if (nextScan) {
    const unread = receipts.filter((r) => r.importedAt === undefined).length
    message = nextScan.othersImported
      ? unread === 1
        ? 'Още една бележка не е прочетена.'
        : `Още ${unread} бележки не са прочетени.`
      : 'Бележката още не е прочетена.'
    actions = (
      <GuidanceTarget stepId="scan-run-ocr" focus={guidanceFocus}>
        <Button
          type="button"
          size="sm"
          variant={hasItems ? 'outline' : 'default'}
          onClick={receiptScan.retryRead}
        >
          <RotateCcwIcon className="size-4" strokeWidth={1.75} aria-hidden />
          {nextScan.othersImported ? 'Прочети следващата' : 'Прочети бележката'}
        </Button>
      </GuidanceTarget>
    )
    if (undoButton) {
      actions = (
        <>
          {actions}
          {undoButton}
        </>
      )
    }
  } else if (receipts.length > 0 && hasItems && checkTotal) {
    const diff = linesCents - checkTotal.totalCents
    const onPaper =
      checkTotal.receiptCount === 1 ? 'на бележката' : 'на бележките'
    tone = diff === 0 ? 'ok' : 'warn'
    message =
      diff === 0
        ? `Редовете дават ${formatEur(linesCents)}, колкото е и ${onPaper}.`
        : diff < 0
          ? `Липсват ${formatEur(-diff)} до сумата ${onPaper}. Има ли пропуснат ред?`
          : `Редовете са с ${formatEur(diff)} повече от сумата ${onPaper}. Има ли излишен ред?`
    // One line per receipt that misses its own total, linked to it, so the
    // check holds once the line is in.
    const short = diff < 0 ? shortReceipts(receipts, lines) : []
    actions =
      short.length > 0 || undoButton ? (
        <>
          {short.map(({ receiptId, missingCents }) => {
            const number = short.length > 1 ? numberOf(receiptId) : null
            return (
              <Button
                key={receiptId}
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  onAddLine({
                    priceCents: missingCents,
                    receiptId,
                    receiptLine: true,
                  })
                }
              >
                <PlusIcon className="size-4" strokeWidth={1.75} aria-hidden />
                {number
                  ? `Добави ред за ${formatEur(missingCents)} в бележка ${number}`
                  : `Добави ред за ${formatEur(missingCents)}`}
              </Button>
            )
          })}
          {undoButton}
        </>
      ) : null
  } else if (receipts.length > 0 && hasItems) {
    message =
      receipts.length === 1
        ? 'Редовете от бележката са добавени. Докосни снимката, за да я провериш.'
        : 'Редовете от бележките са добавени. Докосни снимка, за да я провериш.'
    actions = undoButton
  }

  return (
    <div className="mt-3">
      <p
        ref={statusRef}
        role="status"
        tabIndex={-1}
        className={cn(
          'flex items-start gap-2 text-[13px] leading-snug outline-none',
          tone === 'muted' && 'text-ink-muted',
          (tone === 'busy' || tone === 'warn') && 'font-semibold text-ink',
          tone === 'ok' && 'text-ink-muted',
        )}
      >
        {tone === 'busy' ? (
          <Loader2Icon
            className="mt-px size-4 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden
          />
        ) : tone === 'warn' ? (
          <AlertTriangleIcon
            className="mt-0.5 size-3.5 shrink-0 text-stamp"
            strokeWidth={2}
            aria-hidden
          />
        ) : tone === 'ok' ? (
          <CheckIcon
            className="mt-0.5 size-3.5 shrink-0"
            strokeWidth={2.25}
            aria-hidden
          />
        ) : null}
        {message}
      </p>
      {tone === 'busy' ? (
        <p className="mt-1 text-[12px] text-ink-muted">
          {hasItems
            ? 'Редовете ѝ ще се добавят под другите.'
            : 'Редовете ще се отпечатат тук.'}
        </p>
      ) : null}
      {actions ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">{actions}</div>
      ) : null}
    </div>
  )
}

function PrintingSkeleton() {
  return (
    // Decoration only: the status line above already says it is reading.
    <div className="py-2" aria-hidden>
      {[78, 52, 66, 44, 70, 38].map((width, index) => (
        <motion.div
          key={index}
          initial={{ opacity: 0, clipPath: 'inset(0 0 100% 0)' }}
          animate={{ opacity: 1, clipPath: 'inset(0 0 0% 0)' }}
          transition={{ delay: index * 0.22, duration: 0.25 }}
          className="flex items-center gap-3 py-2.5"
        >
          <span className="skeleton-print h-3" style={{ width: `${width}%` }} />
          <span className="flex-1 border-b-2 border-dotted border-paper-2" />
          <span className="skeleton-print h-3 w-14" />
        </motion.div>
      ))}
    </div>
  )
}
