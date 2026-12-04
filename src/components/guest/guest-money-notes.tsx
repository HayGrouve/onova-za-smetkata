import { useMutation, useQuery } from 'convex/react'
import { AlertTriangleIcon, CheckIcon, Undo2Icon, XIcon } from 'lucide-react'
import { useState } from 'react'
import { formatEur } from '#/lib/format-currency.ts'
import { COMBINED_PAYMENT_MESSAGES } from '../../../shared/combined-payment-messages.ts'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'

/**
 * On the Guest's slip: money this phone paid above a Share, to get back. A
 * seat it covered says whose Share it was („Даде 3,30 € повече за Мария.“).
 */
export function OverpaidNote({
  items,
  hostName,
}: {
  items: ReadonlyArray<{ cents: number; forName: string | null }>
  hostName: string
}) {
  return (
    <>
      {items.map((item) => (
        <p
          key={item.forName ?? ''}
          className="mt-2 flex items-start gap-1.5 text-[12px] leading-snug"
          data-testid="guest-overpaid"
        >
          <Undo2Icon
            className="mt-px size-3.5 shrink-0 text-stamp"
            strokeWidth={2}
            aria-hidden
          />
          <span>
            <b>
              Даде {formatEur(item.cents)} повече
              {item.forName ? ` за ${item.forName}` : ''}.
            </b>{' '}
            Кажи на {hostName} да ти ги върне.
          </span>
        </p>
      ))}
    </>
  )
}

/** On the Guest's slip: the Host gave the overpay back („Върнах ги“). */
export function ReturnedNote({
  cents,
  sentCents,
  settled = false,
  hostName,
}: {
  cents: number
  /** On the Pay step: what the phone sent, before the money came back. */
  sentCents?: number
  /** Nothing more goes back to this phone. */
  settled?: boolean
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
        {sentCents !== undefined
          ? `Ти прати ${formatEur(sentCents)}, ${hostName} ти върна ${formatEur(cents)}.`
          : `${hostName} ти върна ${formatEur(cents)}.`}
        {settled ? ' Сметката ти е чиста.' : ''}
      </span>
    </p>
  )
}

/** Overpay on this phone: the server sends only what goes back to it. */
export function moneyBackForPhone(
  seats: ReadonlyArray<{
    id: string
    name: string
    overpaidCents: number
    returned: ReadonlyArray<{ cents: number }>
  }>,
  ownSeatId: string,
): {
  overpaidCents: number
  returnedCents: number
  overpaid: Array<{ cents: number; forName: string | null }>
} {
  let overpaidCents = 0
  let returnedCents = 0
  const overpaid: Array<{ cents: number; forName: string | null }> = []
  for (const seat of seats) {
    overpaidCents += seat.overpaidCents
    if (seat.overpaidCents > 0) {
      overpaid.push({
        cents: seat.overpaidCents,
        forName: seat.id === ownSeatId ? null : seat.name,
      })
    }
    for (const back of seat.returned) returnedCents += back.cents
  }
  return { overpaidCents, returnedCents, overpaid }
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
      className="flow-root rounded-[18px] border-2 border-stamp bg-paper px-3 py-2.5 text-ink"
      data-testid="transfer-rejected"
    >
      {/* Floats let the text run under the icon and the close button, so
          the notice stays at three lines for a usual Host name. */}
      <button
        type="button"
        onClick={close}
        className="float-right -my-3.5 -mr-3 ml-1 grid size-11 place-items-center rounded-full"
        aria-label="Разбрах, скрий"
      >
        <XIcon className="size-4" strokeWidth={2} aria-hidden />
      </button>
      <AlertTriangleIcon
        className="float-left mt-px mr-1.5 size-4 text-stamp"
        strokeWidth={2}
        aria-hidden
      />
      <p className="text-xs leading-snug">
        {COMBINED_PAYMENT_MESSAGES.transferRejected
          .replaceAll('{host}', hostName)
          .replace('{amount}', formatEur(rejected.totalCents))}
      </p>
    </div>
  )
}
