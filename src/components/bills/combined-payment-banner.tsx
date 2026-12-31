import { useMutation, useQuery } from 'convex/react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '#/components/ui/sheet.tsx'
import { SeatAvatar, useSeatLookup } from '#/components/receipt/seats.tsx'
import { formatEur } from '#/lib/format-currency.ts'
import { HOST_SLIP_COPY } from '#/lib/money-back-copy.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import { getCoveredParticipantIds } from '../../../shared/combined-payment.ts'
import { buildParticipantLabels, joinLabels } from '#/lib/participant-labels.ts'
import { cn } from '#/lib/utils.ts'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { COMBINED_PAYMENT_MESSAGES } from '../../../shared/combined-payment-messages'

type PendingRequest = FunctionReturnType<
  typeof api.combinedPayments.listPendingForBill
>[number]

function formatCombinedCopy(
  payerName: string,
  coveredNames: string[],
  totalCents: number,
  cash: boolean,
): { banner: string; toast: string } {
  const joined = joinLabels([payerName, ...coveredNames])
  const toastText = HOST_SLIP_COPY.paidToast(joined)

  if (cash) {
    return {
      banner: COMBINED_PAYMENT_MESSAGES.hostCashBanner
        .replace('{payer}', payerName)
        .replace('{total}', formatEur(totalCents))
        .replace('{for}', coveredNames.length > 0 ? ` за ${joined}` : ''),
      toast: toastText,
    }
  }

  if (coveredNames.length === 0) {
    return {
      banner: COMBINED_PAYMENT_MESSAGES.soloHostBanner
        .replace('{payer}', payerName)
        .replace('{total}', formatEur(totalCents)),
      toast: toastText,
    }
  }

  if (coveredNames.length === 1) {
    const coveredName = coveredNames[0]
    return {
      banner: COMBINED_PAYMENT_MESSAGES.hostBanner
        .replaceAll('{payer}', payerName)
        .replace('{total}', formatEur(totalCents))
        .replace('{covered}', coveredName),
      toast: toastText,
    }
  }

  return {
    banner: `${payerName} отбеляза превод ${formatEur(totalCents)} за ${joined}`,
    toast: toastText,
  }
}

/**
 * A payment that just came under the Host's finger, by whatever way (the one
 * before it was answered or taken back, or a first one arrived): for this long
 * its buttons wait, so no tap ever confirms money nobody saw.
 */
const NEW_PAYMENT_GUARD_MS = 700

/** False for a moment after `key` changes, from the very same render. */
function useSettled(key: string): boolean {
  const [settledKey, setSettledKey] = useState<string | null>(null)
  useEffect(() => {
    const timer = window.setTimeout(
      () => setSettledKey(key),
      NEW_PAYMENT_GUARD_MS,
    )
    return () => window.clearTimeout(timer)
  }, [key])
  return settledKey === key
}

/**
 * Oldest sent first (the server lists them by when the phone picked its
 * seats). The one on screen keeps its place while it still waits.
 */
function inOrder(
  pending: PendingRequest[],
  shownId: PendingRequest['_id'] | null,
): PendingRequest[] {
  const sentAt = (request: PendingRequest) => request.transferInitiatedAt ?? 0
  return [...pending].sort(
    (a, b) =>
      Number(b._id === shownId) - Number(a._id === shownId) ||
      sentAt(a) - sentAt(b),
  )
}

const TEXT_BUTTON =
  'min-h-11 shrink-0 text-[11px] whitespace-nowrap underline decoration-dotted decoration-2 underline-offset-4'

export const PAYMENTS_WAITING_COPY = {
  /** The rest of the payments, one tap away. */
  more: (count: number) => (count === 1 ? 'Още 1 чака' : `Още ${count} чакат`),
  title: 'Чакат потвърждение',
  hint: 'Потвърди всяко плащане, щом видиш парите.',
} as const

/**
 * „Деси отбеляза превод“ / „Деси ще даде 3,00 € в брой“: guests who opened
 * Revolut, copied the IBAN or will pay in cash wait here for the Host, in
 * every phase of an open bill (other screens: `WaitingPaymentsNotice`). The
 * dock shows the first one and „Още 3 чакат“, which opens them all, so it
 * stays the same height however many wait. One tap confirms the whole request
 * (payer and Covered seats); a mistake is undone from that person's slip.
 */
export function CombinedPaymentBanner({ billId }: { billId: Id<'bills'> }) {
  const pending = useQuery(api.combinedPayments.listPendingForBill, { billId })
  // Gone with the last payment, its open list too: the next one starts afresh.
  return pending?.length ? (
    <WaitingPayments billId={billId} pending={pending} />
  ) : null
}

function WaitingPayments({
  billId,
  pending,
}: {
  billId: Id<'bills'>
  pending: PendingRequest[]
}) {
  const confirmMutation = useMutation(api.combinedPayments.confirm)
  const rejectMutation = useMutation(api.combinedPayments.reject)
  const { confirm: confirmAction } = useConfirmAction()
  const bill = useQuery(api.bills.get, { billId })
  const seatOf = useSeatLookup()
  const [activeRequestId, setActiveRequestId] =
    useState<Id<'combinedPaymentRequests'> | null>(null)
  const [listOpen, setListOpen] = useState(false)
  const [shownId, setShownId] = useState<PendingRequest['_id'] | null>(null)
  const requests = inOrder(pending, shownId)
  const [first, ...rest] = requests
  useEffect(() => setShownId(first._id), [first._id])
  const dockSettled = useSettled(first._id)
  // The list grows upwards, so there any change moves the rows.
  const listSettled = useSettled(requests.map(({ _id }) => _id).join())

  const labels = useMemo(
    () => (bill ? buildParticipantLabels(bill.participants) : {}),
    [bill],
  )

  async function handleConfirm(
    requestId: Id<'combinedPaymentRequests'>,
    copy: ReturnType<typeof formatCombinedCopy>,
  ) {
    setActiveRequestId(requestId)
    try {
      await confirmMutation({ billId, requestId })
      toast.success(copy.toast)
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      setActiveRequestId(null)
    }
  }

  async function handleReject(
    requestId: Id<'combinedPaymentRequests'>,
    payerName: string,
    totalCents: number,
    cash: boolean,
  ) {
    const confirmed = await confirmAction({
      title: cash ? 'Парите не са при теб?' : 'Не виждаш превода?',
      // Left-aligned, like the other money dialogs.
      reasons: [
        (cash
          ? COMBINED_PAYMENT_MESSAGES.hostRejectCashHint
          : COMBINED_PAYMENT_MESSAGES.hostRejectHint
        )
          .replace('{payer}', payerName)
          .replace('{amount}', formatEur(totalCents)),
      ],
      confirmLabel: cash ? 'Отхвърли плащането' : 'Отхвърли превода',
      cancelLabel: 'Назад',
    })
    if (!confirmed) return
    setActiveRequestId(requestId)
    try {
      await rejectMutation({ billId, requestId })
      toast.success('Плащането е отхвърлено')
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      setActiveRequestId(null)
    }
  }

  const answering = activeRequestId !== null

  /** One payment: in the dock, with how many `more` wait, or in the list. */
  function paymentCard(request: PendingRequest, more?: number) {
    const inDock = more !== undefined
    const busy = answering || !(inDock ? dockSettled : listSettled)
    const payerName = labels[request.payerParticipantId] ?? 'Участник'
    const coveredIds = getCoveredParticipantIds(request)
    const coveredNames = coveredIds.map((id) => labels[id] ?? 'Участник')
    const cash = request.method === 'cash'
    const copy = formatCombinedCopy(
      payerName,
      coveredNames,
      request.totalCents,
      cash,
    )
    const seat = seatOf(request.payerParticipantId)

    return (
      <div
        key={request._id}
        className={
          inDock
            ? cn(
                'shrink-0 rounded-[22px] bg-table px-3 pt-2 text-on-table md:bg-table-2',
                // The open list has this payment too: one „Потвърди“ for it.
                listOpen && 'invisible',
              )
            : 'rule pt-3'
        }
      >
        <div className="flex items-center gap-2.5 text-[12px]">
          {seat ? <SeatAvatar seat={seat} size="sm" /> : null}
          {/* Many long names stop here; the list has them all. */}
          <span
            className={cn(
              'min-w-0 flex-1 leading-snug',
              inDock && 'line-clamp-3',
            )}
          >
            {copy.banner}
          </span>
          <Button
            type="button"
            className="shrink-0 px-3.5 text-[12px]"
            disabled={busy}
            onClick={() => void handleConfirm(request._id, copy)}
          >
            {COMBINED_PAYMENT_MESSAGES.confirm}
          </Button>
        </div>
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            className={cn(
              TEXT_BUTTON,
              inDock ? 'text-on-table-muted' : 'text-ink-muted',
            )}
            disabled={busy}
            onClick={() =>
              void handleReject(
                request._id,
                payerName,
                request.totalCents,
                cash,
              )
            }
          >
            {cash ? 'Парите не са при мен' : 'Не виждам превода'}
          </button>
          {more ? (
            <button
              type="button"
              className={cn(TEXT_BUTTON, 'font-semibold')}
              onClick={() => setListOpen(true)}
            >
              {PAYMENTS_WAITING_COPY.more(more)}
            </button>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <>
      {paymentCard(first, rest.length)}
      <Sheet open={listOpen} onOpenChange={setListOpen}>
        <SheetContent
          side="bottom"
          className="max-h-[85dvh] gap-0 pb-[max(16px,env(safe-area-inset-bottom))]"
        >
          <SheetHeader>
            <SheetTitle>{PAYMENTS_WAITING_COPY.title}</SheetTitle>
            <SheetDescription>{PAYMENTS_WAITING_COPY.hint}</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 overflow-y-auto overscroll-contain px-4">
            {requests.map((request) => paymentCard(request))}
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}
