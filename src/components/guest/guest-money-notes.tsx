import { useMutation, useQuery } from 'convex/react'
import { AlertTriangleIcon, CheckIcon, Undo2Icon, XIcon } from 'lucide-react'
import { useState } from 'react'
import { formatEur } from '#/lib/format-currency.ts'
import { COMBINED_PAYMENT_MESSAGES } from '../../../shared/combined-payment-messages.ts'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'

/** On the Guest's slip: they paid above their Share and get it back. */
export function OverpaidNote({
  cents,
  hostName,
}: {
  cents: number
  hostName: string
}) {
  return (
    <p
      className="mt-2 flex items-start gap-1.5 text-[12px] leading-snug"
      data-testid="guest-overpaid"
    >
      <Undo2Icon
        className="mt-px size-3.5 shrink-0 text-stamp"
        strokeWidth={2}
        aria-hidden
      />
      <span>
        <b>Надплати {formatEur(cents)}.</b> Кажи на {hostName} да ти ги върне.
      </span>
    </p>
  )
}

/** On the Guest's slip: the Host gave the overpay back („Върнах ги“). */
export function ReturnedNote({
  cents,
  hostName,
}: {
  cents: number
  hostName: string
}) {
  return (
    <p
      className="mt-2 flex items-start gap-1.5 text-[12px] leading-snug"
      data-testid="guest-returned"
    >
      <CheckIcon
        className="mt-px size-3.5 shrink-0 text-ink-muted"
        strokeWidth={2}
        aria-hidden
      />
      <span>
        {hostName} ти върна {formatEur(cents)}.
      </span>
    </p>
  )
}

/** Overpay sums on this phone: the server sends only what concerns it. */
export function moneyBackForPhone(
  seats: ReadonlyArray<{
    overpaidCents: number
    returned: ReadonlyArray<{ cents: number }>
  }>,
): { overpaidCents: number; returnedCents: number } {
  let overpaidCents = 0
  let returnedCents = 0
  for (const seat of seats) {
    overpaidCents += seat.overpaidCents
    for (const back of seat.returned) returnedCents += back.cents
  }
  return { overpaidCents, returnedCents }
}

/**
 * „<Host> не вижда превода ти“: the Host rejected this phone's last transfer.
 * Shown on the claim and pay pages until the Guest closes it, once.
 */
export function TransferRejectedNotice({
  billId,
  sessionToken,
  hostName,
}: {
  billId: Id<'bills'>
  sessionToken: string
  hostName: string
}) {
  const rejected = useQuery(api.combinedPayments.getRejectedForGuest, {
    billId,
    sessionToken,
  })
  const dismiss = useMutation(api.combinedPayments.dismissRejection)
  const [hiddenId, setHiddenId] = useState<string | null>(null)
  if (!rejected || rejected.requestId === hiddenId) return null

  function close() {
    if (!rejected) return
    setHiddenId(rejected.requestId)
    // Best effort: if it fails, the notice comes back on the next visit.
    void dismiss({ billId, sessionToken, requestId: rejected.requestId }).catch(
      () => undefined,
    )
  }

  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-[18px] border-2 border-stamp bg-paper px-3.5 py-3 text-ink"
      data-testid="transfer-rejected"
    >
      <AlertTriangleIcon
        className="mt-0.5 size-4 shrink-0 text-stamp"
        strokeWidth={2}
        aria-hidden
      />
      <p className="min-w-0 flex-1 text-[13px] leading-snug">
        {COMBINED_PAYMENT_MESSAGES.transferRejected.replaceAll(
          '{host}',
          hostName,
        )}
        <span className="mt-0.5 block text-[11px] text-ink-muted">
          Преводът беше за {formatEur(rejected.totalCents)}.
        </span>
      </p>
      <button
        type="button"
        onClick={close}
        className="-my-2 -mr-2 grid size-11 shrink-0 place-items-center rounded-full"
        aria-label="Разбрах, скрий"
      >
        <XIcon className="size-4" strokeWidth={2} aria-hidden />
      </button>
    </div>
  )
}
