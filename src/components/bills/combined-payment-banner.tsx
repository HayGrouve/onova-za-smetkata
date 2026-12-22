import { useMutation, useQuery } from 'convex/react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import { Button } from '#/components/ui/button.tsx'
import { SeatAvatar, useSeatLookup } from '#/components/receipt/seats.tsx'
import { formatEur } from '#/lib/format-currency.ts'
import { HOST_SLIP_COPY } from '#/lib/money-back-copy.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import { getCoveredParticipantIds } from '../../../shared/combined-payment.ts'
import { buildParticipantLabels, joinLabels } from '#/lib/participant-labels.ts'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { COMBINED_PAYMENT_MESSAGES } from '../../../shared/combined-payment-messages'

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
 * „Деси отбеляза превод“ / „Деси ще даде 3,00 € в брой“: guests who opened
 * Revolut, copied the IBAN or will pay in cash wait here for the Host. One tap confirms the whole request (payer and Covered
 * seats); a mistake is undone from that person's slip.
 */
export function CombinedPaymentBanner({ billId }: { billId: Id<'bills'> }) {
  const pending = useQuery(api.combinedPayments.listPendingForBill, { billId })
  const confirmMutation = useMutation(api.combinedPayments.confirm)
  const rejectMutation = useMutation(api.combinedPayments.reject)
  const { confirm: confirmAction } = useConfirmAction()
  const bill = useQuery(api.bills.get, { billId })
  const seatOf = useSeatLookup()
  const [activeRequestId, setActiveRequestId] =
    useState<Id<'combinedPaymentRequests'> | null>(null)

  const labels = useMemo(
    () => (bill ? buildParticipantLabels(bill.participants) : {}),
    [bill],
  )

  if (!pending?.length) return null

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

  return (
    <div className="flex flex-col gap-2">
      {pending.map((request) => {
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
        const isBusy = activeRequestId === request._id
        const seat = seatOf(request.payerParticipantId)

        return (
          <div
            key={request._id}
            className="rounded-[22px] bg-table-2 px-3 py-2.5 text-on-table"
          >
            <div className="flex items-center gap-2.5 text-[12px]">
              {seat ? <SeatAvatar seat={seat} size="sm" /> : null}
              <span className="min-w-0 flex-1 leading-snug">{copy.banner}</span>
              <Button
                type="button"
                size="sm"
                className="shrink-0"
                disabled={isBusy}
                onClick={() => void handleConfirm(request._id, copy)}
              >
                {COMBINED_PAYMENT_MESSAGES.confirm}
              </Button>
            </div>
            <button
              type="button"
              className="mt-1 ml-[42px] min-h-9 text-[11px] text-on-table-muted underline decoration-dotted decoration-2 underline-offset-4"
              disabled={isBusy}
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
          </div>
        )
      })}
    </div>
  )
}
