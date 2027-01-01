import { useMutation, useQuery } from 'convex/react'
import { AlertTriangleIcon, CheckIcon, Undo2Icon, XIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Button } from '#/components/ui/button.tsx'
import type {
  GuestTransfers,
  LostPayments,
} from '#/hooks/use-guest-transfers.ts'
import { formatEur } from '#/lib/format-currency.ts'
import type { PhoneOverpay } from '#/lib/guest-money-back.ts'
import { joinLabels } from '#/lib/participant-labels.ts'
import { GUEST_MONEY_COPY as C } from '#/lib/money-back-copy.ts'
import { PAY_COPY } from '#/lib/pay-copy.ts'
import { COMBINED_PAYMENT_MESSAGES } from '../../../shared/combined-payment-messages.ts'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'

function overpaidText({ cents, forName, fromName }: PhoneOverpay): string {
  return fromName === null
    ? C.overpaidMine(formatEur(cents), forName)
    : C.overpaidOther(fromName, formatEur(cents), forName)
}

function askBackText({ fromName }: PhoneOverpay, hostName: string): string {
  return fromName === null
    ? C.askMine(hostName)
    : C.askOther(hostName, fromName)
}

/** The claim page's slip has one place for words: the same, as plain text. */
export function moneyBackText(
  items: readonly PhoneOverpay[],
  returnedCents: number,
  hostName: string,
): string {
  return [
    ...items.map(
      (item) => `${overpaidText(item)} ${askBackText(item, hostName)}`,
    ),
    ...(returnedCents > 0
      ? [C.returned(hostName, formatEur(returnedCents))]
      : []),
  ].join(' ')
}

/**
 * On the Guest's slip: money paid above a Share, to get back. This phone's own
 * money reads „Даде 3,30 € повече за Мария.“; a Covered seat's own money
 * names who paid it.
 */
export function OverpaidNote({
  items,
  hostName,
}: {
  items: readonly PhoneOverpay[]
  hostName: string
}) {
  return (
    <>
      {items.map((item) => (
        <p
          key={`${item.fromName ?? ''}-${item.forName ?? ''}`}
          className="mt-2 flex items-start gap-1.5 text-[12px] leading-snug"
          data-testid="guest-overpaid"
        >
          <Undo2Icon
            className="mt-px size-3.5 shrink-0 text-stamp"
            strokeWidth={2}
            aria-hidden
          />
          <span>
            <b>{overpaidText(item)}</b> {askBackText(item, hostName)}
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
          ? C.returnedAfterSent(
              formatEur(sentCents),
              hostName,
              formatEur(cents),
            )
          : C.returned(hostName, formatEur(cents))}
        {settled ? ` ${C.settled}` : ''}
      </span>
    </p>
  )
}

/**
 * On the Pay step, instead of the ways to pay: a transfer for one of these
 * seats, sent from another phone, waits for the Host. `names` are the other
 * seats it pays for; the phone can still pay without them.
 */
export function TransferWaitingNote({
  own,
  names,
  hostName,
}: {
  own: boolean
  names: string[]
  hostName: string
}) {
  return (
    <div
      className="space-y-2 text-[12px] leading-relaxed"
      data-testid="transfer-waiting"
    >
      <p className="font-semibold">
        {own ? C.waitingOwn : C.waitingOther(joinLabels(names))}
      </p>
      <p>{C.waitingAsk(hostName)}</p>
      {own ? null : <p>{C.waitingDrop(joinLabels(names))}</p>}
    </div>
  )
}

/**
 * The Host rejected this phone's last transfer and the Guest has not closed
 * the news yet. The page asks, so it can keep its red button quiet meanwhile.
 */
export function useRejectedTransfer({
  billId,
  sessionToken,
  closed,
}: {
  billId: Id<'bills'>
  sessionToken: string
  closed: boolean
}) {
  const rejected = useQuery(
    api.combinedPayments.getRejectedForGuest,
    closed ? 'skip' : { billId, sessionToken },
  )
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

  return { ...rejected, close }
}

/**
 * „<Host> не вижда превода ти“, on the claim and pay pages until the Guest
 * closes it, once.
 */
export function TransferRejectedNotice({
  rejected,
  hostName,
}: {
  rejected: NonNullable<ReturnType<typeof useRejectedTransfer>>
  hostName: string
}) {
  return (
    <MoneyNotice
      role="alert"
      testId="transfer-rejected"
      onClose={rejected.close}
    >
      {(rejected.method === 'cash'
        ? COMBINED_PAYMENT_MESSAGES.cashRejected
        : COMBINED_PAYMENT_MESSAGES.transferRejected
      )
        .replaceAll('{host}', hostName)
        .replace('{amount}', formatEur(rejected.totalCents))}
    </MoneyNotice>
  )
}

/** Something is wrong with this phone's payment, above what the page is for. */
function MoneyNotice({
  role,
  testId,
  onClose,
  action,
  children,
}: {
  role: 'alert' | 'status'
  testId: string
  /** Without it the notice goes only when what it says is over. */
  onClose?: () => void
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <div
      role={role}
      className="rounded-[18px] border-2 border-stamp bg-paper px-3 py-2.5 text-ink"
      data-testid={testId}
    >
      <div className="flex items-start gap-1.5">
        <AlertTriangleIcon
          className="mt-px size-4 shrink-0 text-stamp"
          strokeWidth={2}
          aria-hidden
        />
        <p className="min-w-0 flex-1 text-xs leading-snug">{children}</p>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            className="-my-3.5 -mr-3 -ml-1 grid size-11 shrink-0 place-items-center rounded-full"
            aria-label="Разбрах, скрий"
          >
            <XIcon className="size-4" strokeWidth={2} aria-hidden />
          </button>
        ) : null}
      </div>
      {action}
    </div>
  )
}

/** The page has just opened and sends it: usually it is there before this. */
const SETTLE_MS = 2_000

/** A payment to warn about on the claim page: the Host does not know of it. */
export function useUndelivered(intent: GuestTransfers['intent']) {
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [])
  const stuck = intent && !intent.delivered && (intent.late || intent.refused)
  return settled && stuck ? intent : null
}

/**
 * On the claim page, where a phone lands after its seat lapsed in the bank
 * app: the Host does not know of the payment yet. The Pay step says the same
 * on the slip itself, with „Отмени“.
 */
export function UndeliveredNotice({
  intent,
  retry,
  hostName,
}: {
  intent: NonNullable<GuestTransfers['intent']>
  retry: GuestTransfers['retry']
  hostName: string
}) {
  return (
    <MoneyNotice
      role="status"
      testId="undelivered-notice"
      action={
        <Button
          type="button"
          variant="outline"
          className="mt-2 w-full"
          onClick={retry}
        >
          {PAY_COPY.retryNow}
        </Button>
      }
    >
      {intent.refused
        ? PAY_COPY.refused(hostName, intent.refused, intent.method === 'cash')
        : PAY_COPY.undelivered(hostName, intent.method === 'cash')}
    </MoneyNotice>
  )
}

/**
 * Payments this phone marked that the Host will not hear of from the app: for
 * a seat it no longer has, or one someone else paid for first. The Guest has to
 * say it. On every Guest page until the Guest closes it.
 */
export function LostPaymentNotices({
  payments: { lost, dismiss },
  closed,
  hostName,
}: {
  payments: LostPayments
  closed: boolean
  hostName: string
}) {
  const text = closed ? PAY_COPY.lostOnClosed : PAY_COPY.lost
  return lost.map((one) => (
    <MoneyNotice
      key={one.intentId}
      role="status"
      testId="lost-payment"
      onClose={() => dismiss(one.intentId)}
    >
      {one.coveredBy
        ? PAY_COPY.coveredByOther(
            one.coveredBy,
            hostName,
            formatEur(one.amountCents),
            one.method === 'cash',
          )
        : one.arrivedCents !== undefined
          ? PAY_COPY.arrivedForLess(
              hostName,
              formatEur(one.amountCents),
              one.arrivedCents > 0 ? formatEur(one.arrivedCents) : null,
            )
          : text(hostName, formatEur(one.amountCents), one.method === 'cash')}
    </MoneyNotice>
  ))
}
