import { motion } from 'motion/react'
import { useState } from 'react'
import {
  AlertTriangleIcon,
  CameraIcon,
  CheckIcon,
  ImageIcon,
  Loader2Icon,
  PlusIcon,
  RotateCcwIcon,
} from 'lucide-react'
import { ItemEditSheet } from '#/components/bills/item-edit-sheet.tsx'
import { ReceiptStrip } from '#/components/host/receipt-strip.tsx'
import { Button } from '#/components/ui/button.tsx'
import type { useReceiptScan } from '#/hooks/use-receipt-scan.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { GuidanceTarget } from '#/lib/guidance-focus/guidance-target.tsx'
import type { GuidanceFocusHandle } from '#/lib/guidance-focus/use-guidance-focus.ts'
import { cn } from '#/lib/utils.ts'
import { receiptsCheckTotal } from '../../../shared/bill-receipts.ts'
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
  const sorted = [...items].sort((a, b) => a.sortOrder - b.sortOrder)
  const hasItems = sorted.length > 0
  const receipts = receiptScan.receipts
  const checkTotal = receiptsCheckTotal(receipts, items)
  const reading = receiptScan.isUploading || receiptScan.isScanning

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
        onClick={() => receiptScan.cameraInputRef.current?.click()}
      >
        <CameraIcon className="size-4" strokeWidth={1.75} aria-hidden />
        {receiptScan.isUploading ? 'Качване...' : 'Снимай бележката'}
      </Button>
      <Button
        type="button"
        variant="outline"
        disabled={receiptScan.isOcrBusy}
        onClick={() => receiptScan.galleryInputRef.current?.click()}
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
            scanningReceiptId={receiptScan.scanningReceiptId}
            busy={receiptScan.isOcrBusy}
            canAdd={receiptScan.canAddReceipt}
            onScan={(receiptId) => void receiptScan.scanReceipt(receiptId)}
            onRemove={receiptScan.removeReceiptPhoto}
            onTakePhoto={() => receiptScan.cameraInputRef.current?.click()}
            onPickFromGallery={() =>
              receiptScan.galleryInputRef.current?.click()
            }
          />
          <ReceiptReadStatus
            receiptScan={receiptScan}
            hasItems={hasItems}
            guidanceFocus={guidanceFocus}
            onAddByHand={() => setAdding(true)}
          />
        </div>
      ) : null}

      {reading && !hasItems ? (
        <PrintingSkeleton />
      ) : !hasItems && receiptUploaded ? null : !hasItems ? (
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
                  onClick={() => setAdding(true)}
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
              <Button
                type="button"
                variant="outline"
                onClick={() => setAdding(true)}
              >
                <PlusIcon className="size-4" strokeWidth={1.75} aria-hidden />
                Добави ред
              </Button>
            </GuidanceTarget>
            {!receiptUploaded && !receiptScan.receiptsLoading ? (
              <Button
                type="button"
                variant="outline"
                disabled={receiptScan.isOcrBusy}
                onClick={() => receiptScan.cameraInputRef.current?.click()}
              >
                <CameraIcon className="size-4" strokeWidth={1.75} aria-hidden />
                Снимай бележката
              </Button>
            ) : null}
          </div>
          {checkTotal ? (
            <ScanCheck
              linesCents={itemsSubtotalCents}
              receiptCents={checkTotal.totalCents}
              receiptCount={checkTotal.receiptCount}
            />
          ) : null}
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
      />
    </section>
  )
}

/**
 * Under the receipt photos: the photo being read, why one could not be read
 * (with „Опитай пак“ and the way to type the lines in), or that all are in.
 * Every photo is read by itself once uploaded, so there is no read button in
 * the normal case.
 */
function ReceiptReadStatus({
  receiptScan,
  hasItems,
  guidanceFocus,
  onAddByHand,
}: {
  receiptScan: ReturnType<typeof useReceiptScan>
  hasItems: boolean
  guidanceFocus: GuidanceFocusHandle
  onAddByHand: () => void
}) {
  const { receipts, nextScan, failedRead, unreviewedScan } = receiptScan
  const position = (receiptId: string | null | undefined) => {
    const index = receipts.findIndex((r) => r._id === receiptId)
    return receipts.length > 1 && index !== -1
      ? ` ${index + 1} от ${receipts.length}`
      : ''
  }

  if (receiptScan.isUploading || receiptScan.isScanning) {
    return (
      <div role="status" className="mt-3">
        <p className="flex items-center gap-2 text-[13px] font-semibold">
          <Loader2Icon
            className="size-4 animate-spin motion-reduce:animate-none"
            aria-hidden
          />
          {receiptScan.isUploading
            ? 'Качваме снимката…'
            : position(receiptScan.scanningReceiptId)
              ? `Четем бележка${position(receiptScan.scanningReceiptId)}…`
              : 'Четем бележката…'}
        </p>
        <p className="mt-1 text-[12px] text-ink-muted">
          {hasItems
            ? 'Редовете ѝ ще се добавят под другите.'
            : 'Редовете ще се отпечатат тук.'}
        </p>
      </div>
    )
  }

  const handEntry = hasItems ? null : (
    <GuidanceTarget stepId="items" focus={guidanceFocus}>
      <Button type="button" variant="link" onClick={onAddByHand}>
        Добави ред на ръка
      </Button>
    </GuidanceTarget>
  )

  if (unreviewedScan) {
    return (
      <div className="mt-3 text-[12px] leading-relaxed">
        <p className="text-ink-muted">
          Прочетохме бележката, но редовете още не са добавени.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            onClick={() => receiptScan.reopenReview()}
          >
            Провери редовете
          </Button>
          {handEntry}
        </div>
      </div>
    )
  }

  if (failedRead || nextScan) {
    const unread = receipts.filter((r) => r.importedAt === undefined).length
    const message = failedRead
      ? failedRead.message
      : nextScan?.othersImported
        ? unread === 1
          ? 'Още една бележка не е прочетена.'
          : `Още ${unread} бележки не са прочетени.`
        : 'Бележката още не е прочетена.'
    return (
      <div className="mt-3 text-[12px] leading-relaxed">
        <p
          className={cn(
            'flex items-start gap-2',
            failedRead ? 'font-semibold text-ink' : 'text-ink-muted',
          )}
          role={failedRead ? 'alert' : undefined}
        >
          {failedRead ? (
            <AlertTriangleIcon
              className="mt-0.5 size-3.5 shrink-0 text-stamp"
              strokeWidth={2}
              aria-hidden
            />
          ) : null}
          {message}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <GuidanceTarget stepId="scan-run-ocr" focus={guidanceFocus}>
            <Button
              type="button"
              size="sm"
              variant={hasItems ? 'outline' : 'default'}
              onClick={receiptScan.retryRead}
            >
              <RotateCcwIcon
                className="size-4"
                strokeWidth={1.75}
                aria-hidden
              />
              {failedRead
                ? 'Опитай пак'
                : nextScan?.othersImported
                  ? 'Прочети следващата'
                  : 'Прочети бележката'}
            </Button>
          </GuidanceTarget>
          {handEntry}
        </div>
      </div>
    )
  }

  if (receipts.length === 0) return null
  return (
    <p className="mt-2 text-[12px] leading-relaxed text-ink-muted">
      {receipts.length === 1
        ? 'Редовете от бележката са добавени. Докосни снимката, за да я провериш.'
        : 'Редовете от бележките са добавени. Докосни снимка, за да я провериш.'}
    </p>
  )
}

/** Sum of the lines against the totals printed on the imported receipts. */
function ScanCheck({
  linesCents,
  receiptCents,
  receiptCount,
}: {
  linesCents: number
  receiptCents: number
  receiptCount: number
}) {
  const diff = linesCents - receiptCents
  const onPaper = receiptCount === 1 ? 'на бележката' : 'на бележките'
  return (
    <p
      className={cn(
        'mt-3 flex items-start gap-2 text-[11px] leading-snug',
        diff === 0 ? 'text-ink-muted' : 'font-semibold text-ink',
      )}
    >
      {diff === 0 ? (
        <CheckIcon
          className="mt-px size-3.5 shrink-0"
          strokeWidth={2.25}
          aria-hidden
        />
      ) : (
        <AlertTriangleIcon
          className="mt-px size-3.5 shrink-0 text-stamp"
          strokeWidth={2}
          aria-hidden
        />
      )}
      {diff === 0
        ? `Редовете дават ${formatEur(receiptCents)}, колкото е и ${onPaper}.`
        : `Редовете дават ${formatEur(linesCents)}, а ${onPaper} пише ${formatEur(receiptCents)}. Провери ${diff > 0 ? 'за излишен ред' : 'дали липсва ред'}.`}
    </p>
  )
}

function PrintingSkeleton() {
  return (
    <div className="py-2" role="status" aria-label="Четем бележката">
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
