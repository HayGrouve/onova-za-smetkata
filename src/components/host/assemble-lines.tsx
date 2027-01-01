import { motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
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
import { Fold } from '#/components/host/fold.tsx'
import { AddReceipt, ReceiptCheck } from '#/components/host/receipt-check.tsx'
import { ReceiptStrip } from '#/components/host/receipt-strip.tsx'
import { Rule } from '#/components/receipt/paper.tsx'
import { Button } from '#/components/ui/button.tsx'
import type { useReceiptScan } from '#/hooks/use-receipt-scan.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { GuidanceTarget } from '#/lib/guidance-focus/guidance-target.tsx'
import type { GuidanceFocusHandle } from '#/lib/guidance-focus/use-guidance-focus.ts'
import { takeManualStartFor } from '#/lib/photo-start.ts'
import { cn } from '#/lib/utils.ts'
import type { BillExtras } from '../../../shared/bill-calculations.ts'
import type { StatusAction } from '../../../shared/receipt-scan-status.ts'
import { MISSING_LINE_NAME } from '#/components/bills/receipt-scan-review-sheet.tsx'
import type { Doc, Id } from '../../../convex/_generated/dataModel'

/**
 * „Бележка“: what the bill comes to and whether the paper receipt agrees,
 * the extras, then the lines to tap. Photos that need the Host come first;
 * once they are read they fold away under the lines.
 */
export function AssembleLines({
  billId,
  items,
  bill,
  receiptScan,
  receiptUploaded,
  guidanceFocus,
  extras,
  folds,
}: {
  billId: Id<'bills'>
  items: Doc<'items'>[]
  /** Its discount, service charge and tip. */
  bill: BillExtras
  receiptScan: ReturnType<typeof useReceiptScan>
  receiptUploaded: boolean
  guidanceFocus: GuidanceFocusHandle
  /** Tip, discount and service charge. */
  extras: ReactNode
  /** What folds away after the photos: people, note, date. */
  folds: ReactNode
}) {
  const [editing, setEditing] = useState<Doc<'items'> | null>(null)
  const [adding, setAdding] = useState(false)
  const [photosOpen, setPhotosOpen] = useState(false)
  const statusRef = useRef<HTMLParagraphElement>(null)
  const photosRef = useRef<HTMLDivElement>(null)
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
  const { status, receipts, isReading: reading } = receiptScan
  const hasPhotos = receiptUploaded || receiptScan.isUploading
  /** With no lines the photos are all there is to see. */
  const photosOnTop = hasPhotos && !hasItems

  // „Въведи на ръка“ on Home: straight to the first line.
  useEffect(() => {
    if (takeManualStartFor(billId)) setAdding(true)
  }, [billId])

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
        Снимай бележката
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

  const strip = (
    <ReceiptStrip
      receipts={receipts}
      lines={items}
      extras={receiptScan.extras}
      scanningReceiptId={receiptScan.scanningReceiptId}
      waitingReceiptId={receiptScan.waitingReceiptId}
      failedReceiptId={receiptScan.failedReceiptId}
      busy={receiptScan.isOcrBusy}
      onScan={(receiptId, options) =>
        void receiptScan.scanReceipt(receiptId, options)
      }
      onReview={() => receiptScan.reopenReview()}
      onRemove={receiptScan.removeReceiptPhoto}
    />
  )
  const statusOnTop = photosOnTop || (hasPhotos && status.onTop)
  const readStatus = (
    <ReceiptReadStatus
      receiptScan={receiptScan}
      hasItems={hasItems}
      guidanceFocus={guidanceFocus}
      onType={() => addLine({ receiptLine: true })}
      statusRef={statusOnTop ? statusRef : undefined}
      onUndo={() => {
        // What it did is said at the top, where the button's focus goes.
        requestAnimationFrame(() => statusRef.current?.focus())
      }}
    />
  )
  return (
    <>
      {fileInputs}
      {/* Lines that went in by themselves are only said: the photos, with the
          status that tells it, are folded away by then. */}
      <p role="status" className="sr-only">
        {status.state === 'imported' && !photosOpen ? status.message : null}
      </p>

      {statusOnTop ? (
        <div className="mb-4 pt-3">
          {photosOnTop ? (
            <div className="flex items-end justify-between gap-3">
              <div className="min-w-0">{strip}</div>
              <div className="shrink-0">
                <AddReceipt receiptScan={receiptScan} />
              </div>
            </div>
          ) : null}
          {readStatus}
        </div>
      ) : null}

      {hasItems || status.addMissing.length > 0 ? (
        <>
          <ReceiptCheck
            linesCents={items.reduce(
              (sum, item) => sum + item.unitPriceCents * item.quantity,
              0,
            )}
            extras={bill}
            receiptScan={receiptScan}
            onShowPhotos={() => {
              setPhotosOpen(true)
              requestAnimationFrame(() => {
                photosRef.current?.scrollIntoView({
                  behavior: 'smooth',
                  block: 'center',
                })
                photosRef.current?.querySelector('button')?.focus({
                  preventScroll: true,
                })
              })
            }}
            onAddMissing={(priceCents, receiptId) =>
              addLine({ priceCents, receiptId, receiptLine: true })
            }
          />
          <Rule />
        </>
      ) : null}
      {extras}

      <section aria-label="Редове">
        {reading && !hasItems ? (
          <PrintingSkeleton />
        ) : status.manualLine && hasPhotos ? (
          // No lines and nothing being read: typing them in is always at hand,
          // as a link under the photo's own buttons.
          <GuidanceTarget stepId="items" focus={guidanceFocus}>
            <Button
              type="button"
              variant="link"
              className="mt-1 h-11 px-0 text-ink"
              onClick={() => addLine({ receiptLine: true })}
            >
              Добави ред на ръка
            </Button>
          </GuidanceTarget>
        ) : !hasItems ? (
          <GuidanceTarget stepId="scan-upload" focus={guidanceFocus}>
            <div className="my-2 border-2 border-dashed border-rule px-4 py-8 text-center">
              <p className="font-display text-[15px] font-bold">
                Празна бележка
              </p>
              {/* Напътствия already say it above; on short phones the repeat
                pushed the camera button under the dock. */}
              {guidanceFocus.activeStepId === 'scan-upload' ? null : (
                <p className="mx-auto mt-2 max-w-[32ch] text-[12px] leading-relaxed text-ink-muted">
                  Снимай касовата бележка и редовете ще се отпечатат тук. Или ги
                  въведи на ръка.
                </p>
              )}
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
                        : item.quantity > 1
                          ? `${item.quantity} × ${formatEur(item.unitPriceCents)}`
                          : '1 бр.'}
                    </span>
                  </button>
                </motion.li>
              ))}
            </ul>
            <GuidanceTarget stepId="items" focus={guidanceFocus}>
              <Button
                type="button"
                variant="outline"
                className="mt-2"
                onClick={() => addLine()}
              >
                <PlusIcon className="size-4" strokeWidth={1.75} aria-hidden />
                Добави ред
              </Button>
            </GuidanceTarget>
          </>
        )}
      </section>
      <Rule />

      {receipts.length > 0 && !photosOnTop ? (
        <div ref={photosRef}>
          <Fold
            title="Снимки на бележки"
            detail={receipts.length}
            open={photosOpen}
            onOpenChange={setPhotosOpen}
          >
            {strip}
            {/* The sum on top already says how the lines compare. */}
            {statusOnTop || (status.state === 'check' && !status.showUndo)
              ? null
              : readStatus}
          </Fold>
        </div>
      ) : null}
      {folds}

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
    </>
  )
}

interface AddLineFor {
  priceCents?: number
  receiptId?: Id<'billReceipts'>
  /** Opened from the photos: a line of the receipt. */
  receiptLine?: boolean
}

/**
 * With the receipt photos: carries out `receiptScan.status` (decided in
 * `shared/receipt-scan-status.ts`): its message, the state's own buttons and
 * „Махни редовете“ for the last import that went in by itself. How the lines
 * compare with the paper is at the top of the page (`ReceiptCheck`).
 */
function ReceiptReadStatus({
  receiptScan,
  hasItems,
  guidanceFocus,
  onType,
  statusRef,
  onUndo,
}: {
  receiptScan: ReturnType<typeof useReceiptScan>
  hasItems: boolean
  guidanceFocus: GuidanceFocusHandle
  /** Opens the sheet for a line typed by hand. */
  onType: () => void
  statusRef?: RefObject<HTMLParagraphElement | null>
  onUndo: () => void
}) {
  const { status } = receiptScan
  // The first button leads (filled) while the bill has no lines yet.
  const lead = (index: number) =>
    index === 0 && !hasItems ? 'default' : 'outline'

  const actionButton = (action: StatusAction, index: number) => {
    switch (action.kind) {
      case 'review':
        return (
          <GuidanceTarget
            key="review"
            stepId="scan-review"
            focus={guidanceFocus}
          >
            <Button
              type="button"
              size="sm"
              onClick={() => receiptScan.reopenReview()}
            >
              Провери редовете
            </Button>
          </GuidanceTarget>
        )
      case 'dismiss':
        return (
          <Button
            key="dismiss"
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => void receiptScan.dismissUnreviewed()}
          >
            Не добавяй
          </Button>
        )
      case 'retake':
        return (
          <GuidanceTarget
            key="retake"
            stepId="scan-run-ocr"
            focus={guidanceFocus}
          >
            <Button
              type="button"
              size="sm"
              variant={lead(index)}
              onClick={() =>
                receiptScan.retakePhoto(action.receiptId as Id<'billReceipts'>)
              }
            >
              <CameraIcon className="size-4" strokeWidth={1.75} aria-hidden />
              Снимай пак
            </Button>
          </GuidanceTarget>
        )
      case 'removePhoto':
        return (
          <Button
            key="removePhoto"
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              void receiptScan.removeReceiptPhoto(
                action.receiptId as Id<'billReceipts'>,
              )
            }
          >
            <Trash2Icon className="size-4" strokeWidth={1.75} aria-hidden />
            Махни снимката
          </Button>
        )
      case 'retry':
        return (
          <GuidanceTarget
            key="retry"
            stepId="scan-run-ocr"
            focus={guidanceFocus}
          >
            <Button
              type="button"
              size="sm"
              variant={lead(index)}
              onClick={receiptScan.retryRead}
            >
              <RotateCcwIcon
                className="size-4"
                strokeWidth={1.75}
                aria-hidden
              />
              Опитай пак
            </Button>
          </GuidanceTarget>
        )
      case 'readAgain':
        return (
          <Button
            key="readAgain"
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              void receiptScan.scanReceipt(
                action.receiptId as Id<'billReceipts'>,
              )
            }
          >
            <RotateCcwIcon className="size-4" strokeWidth={1.75} aria-hidden />
            Прочети пак
          </Button>
        )
      case 'camera':
        return (
          <Button
            key="camera"
            type="button"
            size="sm"
            variant={lead(index)}
            onClick={receiptScan.openCamera}
          >
            <CameraIcon className="size-4" strokeWidth={1.75} aria-hidden />
            Снимай пак
          </Button>
        )
      case 'typeMeanwhile':
        return (
          <Button
            key="typeMeanwhile"
            type="button"
            size="sm"
            variant="outline"
            onClick={onType}
          >
            <PlusIcon className="size-4" strokeWidth={1.75} aria-hidden />
            Добави ред на ръка
          </Button>
        )
      case 'cancelUpload':
        return (
          <Button
            key="cancelUpload"
            type="button"
            size="sm"
            variant="ghost"
            onClick={receiptScan.cancelUpload}
          >
            Откажи качването
          </Button>
        )
      case 'readUnread':
        return (
          <GuidanceTarget
            key="readUnread"
            stepId="scan-run-ocr"
            focus={guidanceFocus}
          >
            <Button
              type="button"
              size="sm"
              variant={lead(index)}
              onClick={receiptScan.retryRead}
            >
              <RotateCcwIcon
                className="size-4"
                strokeWidth={1.75}
                aria-hidden
              />
              {action.othersImported
                ? 'Прочети следващата'
                : 'Прочети бележката'}
            </Button>
          </GuidanceTarget>
        )
    }
  }

  const undo = receiptScan.undoLastImport
  const undoButton =
    status.showUndo && undo ? (
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => {
          undo()
          // The button goes with the lines.
          onUndo()
        }}
      >
        <Undo2Icon className="size-4" strokeWidth={1.75} aria-hidden />
        {status.undoLabel}
      </Button>
    ) : null
  // Right under „2 реда … добавени.“, before how the totals compare; after
  // a state's own buttons otherwise.
  const undoFirst = status.state === 'imported'
  const hasActions =
    status.actions.length > 0 || (undoButton !== null && !undoFirst)

  return (
    <div className="mt-3">
      <p
        ref={statusRef}
        role="status"
        tabIndex={-1}
        className={cn(
          'flex items-start gap-2 text-[13px] leading-snug outline-none',
          status.tone === 'muted' && 'text-ink-muted',
          (status.tone === 'busy' || status.tone === 'warn') &&
            'font-semibold text-ink',
          status.tone === 'ok' && 'text-ink-muted',
        )}
      >
        {status.tone === 'busy' ? (
          <Loader2Icon
            className="mt-px size-4 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden
          />
        ) : status.tone === 'warn' ? (
          <AlertTriangleIcon
            className="mt-0.5 size-3.5 shrink-0 text-stamp"
            strokeWidth={2}
            aria-hidden
          />
        ) : status.tone === 'ok' ? (
          <CheckIcon
            className="mt-0.5 size-3.5 shrink-0"
            strokeWidth={2.25}
            aria-hidden
          />
        ) : null}
        {status.message}
      </p>
      {undoFirst && undoButton ? (
        <div className="mt-2">{undoButton}</div>
      ) : null}
      {status.hint ? (
        <p
          className={cn(
            'text-[12px] text-ink-muted',
            undoFirst && undoButton ? 'mt-2' : 'mt-1',
          )}
        >
          {status.hint}
        </p>
      ) : null}
      {hasActions ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {status.actions.map(actionButton)}
          {undoFirst ? null : undoButton}
        </div>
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
