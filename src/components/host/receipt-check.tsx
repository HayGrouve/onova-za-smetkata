import {
  AlertTriangleIcon,
  CameraIcon,
  CheckIcon,
  ImageIcon,
  PlusIcon,
} from 'lucide-react'
import { Button } from '#/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import type { useReceiptScan } from '#/hooks/use-receipt-scan.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { cn } from '#/lib/utils.ts'
import { billTotalCents } from '../../../shared/bill-calculations.ts'
import type { BillExtras } from '../../../shared/bill-calculations.ts'
import { billExtraRows } from '../../../shared/bill-extras.ts'
import type { Id } from '../../../convex/_generated/dataModel'

/**
 * The top of „Бележка“: what the bill comes to, whether it is what the paper
 * receipt says, and one more receipt.
 */
export function ReceiptCheck({
  linesCents,
  extras,
  receiptScan,
  onShowPhotos,
  onAddMissing,
}: {
  linesCents: number
  extras: BillExtras
  receiptScan: ReturnType<typeof useReceiptScan>
  /** Opens the photos below, to compare. */
  onShowPhotos: () => void
  /** A new line with the sum a receipt is short of, on that receipt. */
  onAddMissing: (priceCents: number, receiptId: Id<'billReceipts'>) => void
}) {
  const { check, addMissing } = receiptScan.status
  const rows = billExtraRows(linesCents, extras)

  const agrees = check?.tone === 'ok'
  const checkLine = check ? (
    <p
      className={cn(
        'flex items-start gap-2 text-[12px] leading-snug',
        agrees ? 'text-ink-muted' : 'mt-2 font-semibold',
      )}
      role="status"
    >
      {agrees ? (
        <CheckIcon
          className="mt-0.5 size-3.5 shrink-0"
          strokeWidth={2.25}
          aria-hidden
        />
      ) : (
        <AlertTriangleIcon
          className="mt-0.5 size-3.5 shrink-0 text-stamp"
          strokeWidth={2}
          aria-hidden
        />
      )}
      {/* The sum above has the tip in it; no receipt does. */}
      {agrees && (extras.tipCents ?? 0) > 0
        ? `Без бакшиша: ${check.message.toLowerCase()}`
        : check.message}
    </p>
  ) : null

  return (
    <section aria-label="Общо" className="pt-3">
      <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
        <div>
          <p className="text-[12px] text-ink-muted">Общо</p>
          <p
            className="font-display text-[32px] leading-none font-bold tracking-[-0.01em]"
            data-testid="bill-total"
          >
            {formatEur(billTotalCents(linesCents, extras))}
          </p>
        </div>
        {check ? null : <AddReceipt receiptScan={receiptScan} />}
      </div>
      {rows.length > 0 ? (
        <p className="mt-2 text-[11px] leading-relaxed text-ink-muted">
          Редове {formatEur(linesCents)}
          {rows.map((row) => (
            <span key={row.kind}>
              {' · '}
              <span className="whitespace-nowrap">
                {row.label} {formatEur(row.amountCents)}
              </span>
            </span>
          ))}
        </p>
      ) : null}
      {agrees ? (
        <div className="mt-2 flex items-center justify-between gap-3">
          {checkLine}
          <AddReceipt receiptScan={receiptScan} />
        </div>
      ) : (
        checkLine
      )}
      {addMissing.length > 0 || check?.tone === 'warn' ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {addMissing.map(({ receiptId, missingCents, number }) => (
            <Button
              key={receiptId}
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                onAddMissing(missingCents, receiptId as Id<'billReceipts'>)
              }
            >
              <PlusIcon className="size-4" strokeWidth={1.75} aria-hidden />
              {number
                ? `Добави ред за ${formatEur(missingCents)} в бележка ${number}`
                : `Добави ред за ${formatEur(missingCents)}`}
            </Button>
          ))}
          {check?.tone === 'warn' ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="link"
                className="min-h-11 px-1"
                onClick={onShowPhotos}
              >
                {receiptScan.receipts.length > 1
                  ? 'Виж снимките'
                  : 'Виж снимката'}
              </Button>
              <AddReceipt receiptScan={receiptScan} />
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

/** „Още бележка“, or the first photo of a bill typed by hand. */
export function AddReceipt({
  receiptScan,
}: {
  receiptScan: ReturnType<typeof useReceiptScan>
}) {
  if (receiptScan.receiptsLoading || !receiptScan.canAddReceipt) return null
  // The first photo is on its way.
  if (receiptScan.receipts.length === 0 && receiptScan.isOcrBusy) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="px-3.5 text-[12px]"
          disabled={receiptScan.isOcrBusy}
        >
          <PlusIcon className="size-4" strokeWidth={1.75} aria-hidden />
          {receiptScan.receipts.length > 0 ? 'Още бележка' : 'Снимка'}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          className="min-h-11"
          onSelect={receiptScan.openCamera}
        >
          <CameraIcon strokeWidth={1.75} aria-hidden />
          Снимай бележката
        </DropdownMenuItem>
        <DropdownMenuItem
          className="min-h-11"
          onSelect={receiptScan.openGallery}
        >
          <ImageIcon strokeWidth={1.75} aria-hidden />
          От галерията
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
