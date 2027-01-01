import type {
  BillBreakdownInput,
  ParticipantTotals,
} from '../../../shared/bill-calculations.ts'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '#/components/ui/sheet.tsx'
import { ParticipantBreakdownContent } from '#/components/bills/participant-breakdown-content.tsx'
import { SeatManageSection } from '#/components/bills/seat-manage-section.tsx'
import { focusContentInsteadOfField } from '#/lib/dialog-focus.ts'
import type { Doc, Id } from '../../../convex/_generated/dataModel'

export interface ParticipantDetailSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  billId: Id<'bills'>
  participantId: Id<'participants'>
  label: string
  breakdownInput: BillBreakdownInput
  totals: ParticipantTotals
  payments?: Doc<'payments'>[]
  onOpenPaymentSettings?: () => void
  showPaymentActions?: boolean
  paymentActionsReadOnly?: boolean
  showPayActions?: boolean
  /** Host on a draft: rename, merge or remove this seat (its stored name). */
  manageName?: string
  /** A Guest's phone holds this seat: the Host may free it. */
  heldByPhone?: boolean
}

export function ParticipantDetailSheet({
  open,
  onOpenChange,
  billId,
  participantId,
  label,
  breakdownInput,
  totals,
  payments,
  onOpenPaymentSettings,
  showPaymentActions = true,
  paymentActionsReadOnly = false,
  showPayActions = true,
  manageName,
  heldByPhone = false,
}: ParticipantDetailSheetProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[85vh] max-w-lg rounded-t-xl"
        onOpenAutoFocus={
          manageName !== undefined ? focusContentInsteadOfField : undefined
        }
      >
        <SheetHeader>
          <SheetTitle className="pr-8">{label}</SheetTitle>
        </SheetHeader>
        <div className="overflow-y-auto px-4 pb-4">
          {manageName !== undefined ? (
            <SeatManageSection
              billId={billId}
              participantId={participantId}
              name={manageName}
              heldByPhone={heldByPhone}
              onGone={() => onOpenChange(false)}
            />
          ) : null}
          <ParticipantBreakdownContent
            billId={billId}
            participantId={participantId}
            label={label}
            breakdownInput={breakdownInput}
            totals={totals}
            payments={payments}
            onOpenPaymentSettings={onOpenPaymentSettings}
            showPaymentActions={showPaymentActions}
            paymentActionsReadOnly={paymentActionsReadOnly}
            showPayActions={showPayActions}
            // The seat tools above say enough for a seat with nothing yet.
            emptyNote={manageName === undefined}
          />
        </div>
      </SheetContent>
    </Sheet>
  )
}
