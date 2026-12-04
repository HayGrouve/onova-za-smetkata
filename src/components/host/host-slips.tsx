import { AnimatePresence } from 'motion/react'
import { useMutation } from 'convex/react'
import { useState } from 'react'
import { BanknoteIcon, BellIcon, CheckIcon, Undo2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Perforation } from '#/components/receipt/paper.tsx'
import { SeatAvatar } from '#/components/receipt/seats.tsx'
import type { Seat } from '#/components/receipt/seats.tsx'
import { Stamp } from '#/components/receipt/stamp.tsx'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import { Button } from '#/components/ui/button.tsx'
import { shareOrCopyText } from '#/lib/bill-share.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { GIVE_BACK_ATTR } from '#/lib/scroll-to-give-back.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import {
  getPaymentUndoCopy,
  getKeptUndoCopy,
  getRefundUndoCopy,
} from '#/lib/destructive-action-copy.ts'
import { cn } from '#/lib/utils.ts'
import type { ParticipantTotals } from '../../../shared/bill-calculations.ts'
import type { SeatStatus } from '../../../shared/live-receipt.ts'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'

/** One person's slip as the Host sees it. */
export interface HostSlipModel {
  seat: Seat
  status: SeatStatus
  totals: ParticipantTotals
  units: number
  /** Every payment the seat got, before refunds. */
  paidCents: number
  /** What this person sent, for their own seat and for others. */
  sentCents: number
  /** Overpay: still open by who sent it, what went back, what was kept. */
  moneyBack: {
    open: MoneyBackLine[]
    returned: MoneyBackLine[]
    kept: MoneyBackLine[]
  }
  /** The seat's newest row, which its undo takes back. */
  lastRow: 'payment' | 'refund' | 'kept' | null
  /** Money this seat sent that sits on another seat, to come back to it. */
  waitingForMe: Array<{ onSeatId: string; onSeatLabel: string; cents: number }>
  /** That money once given back or kept; undoable while it is the newest row. */
  settledForMe: Array<{
    onSeatId: string
    onSeatLabel: string
    cents: number
    kind: 'refund' | 'kept'
    undoable: boolean
  }>
  /** Awaiting the Host: the request and what it covers. */
  pending: {
    requestId: Id<'combinedPaymentRequests'>
    totalCents: number
    /** Who sent the transfer; a Covered seat's slip points at them. */
    payerId: string
    payerLabel: string
  } | null
}

export interface MoneyBackLine {
  toId: string
  toLabel: string
  cents: number
  /**
   * Someone else's money that the sender's own slip asks back („Чака … от
   * теб“), so this slip only notes it, without a second „Върнах ги“.
   */
  onSenderSlip?: boolean
}

/**
 * Which undo a Slip offers. A „Върнах ги“ or „Задръж ги“ row can always be
 * taken back, whatever the status (a seat whose Share went to 0 shows as
 * empty once its money is back); a payment only once the seat shows paid.
 */
export function slipUndo(
  slip: Pick<HostSlipModel, 'status' | 'lastRow'>,
): 'payment' | 'refund' | 'kept' | null {
  if (slip.status === 'host' || slip.lastRow === null) return null
  if (slip.lastRow === 'payment')
    return slip.status === 'paid' ? 'payment' : null
  return slip.lastRow
}

const UNDO_LABEL = {
  payment: 'Отмени плащането',
  refund: 'Отмени връщането',
  kept: 'Отмени задържането',
} as const

const RANK: Record<SeatStatus, number> = {
  pending: 0,
  owes: 1,
  empty: 2,
  paid: 3,
  host: 4,
}

export function sortSlips(slips: HostSlipModel[]): HostSlipModel[] {
  return [...slips].sort((a, b) => RANK[a.status] - RANK[b.status])
}

export function HostSlip({
  billId,
  slip,
  big,
  readOnly,
  restaurantName,
  joinUrl,
  onOpen,
}: {
  billId: Id<'bills'>
  slip: HostSlipModel
  /** Разплащане: bigger amounts and every action. */
  big: boolean
  readOnly: boolean
  restaurantName: string
  joinUrl: string | null
  onOpen: () => void
}) {
  const confirmRequest = useMutation(api.combinedPayments.confirm)
  const addPayment = useMutation(api.payments.add)
  const undoLast = useMutation(api.payments.undoLast)
  const refund = useMutation(api.payments.refund)
  const keep = useMutation(api.payments.keep)
  const { confirm } = useConfirmAction()
  const [busy, setBusy] = useState(false)
  const { seat, status, totals } = slip
  const remaining = Math.max(0, totals.balanceCents)
  const participantId = seat.id as Id<'participants'>
  const hasMoneyBack =
    slip.moneyBack.open.length > 0 ||
    slip.moneyBack.returned.length > 0 ||
    slip.moneyBack.kept.length > 0
  const showMoneyLines =
    hasMoneyBack || slip.waitingForMe.length > 0 || slip.settledForMe.length > 0
  const canUndo = big && !readOnly
  const undo = canUndo ? slipUndo(slip) : null
  // Paid for others too: what they actually sent, on a line of its own.
  const sentNote =
    slip.sentCents > slip.paidCents
      ? `прати ${formatEur(slip.sentCents)}`
      : null

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true)
    try {
      await action()
      toast.success(success)
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  /** Undo the newest row of `onSeatId` (this seat, or the one it covered). */
  async function undoWithConfirm(
    kind: 'payment' | 'refund' | 'kept',
    onSeatId: string = seat.id,
  ) {
    const target = onSeatId as Id<'participants'>
    if (kind === 'refund' || kind === 'kept') {
      const copy = kind === 'refund' ? getRefundUndoCopy() : getKeptUndoCopy()
      if (!(await confirm(copy))) return
      await run(
        () => undoLast({ billId, participantId: target }),
        kind === 'refund' ? 'Връщането е отменено' : 'Задържането е отменено',
      )
      return
    }
    if (!(await confirm(getPaymentUndoCopy()))) return
    await run(
      () => undoLast({ billId, participantId: target }),
      'Плащането е отменено',
    )
  }

  /** „Върнах ги“: `cents` is what the Host sees; refused if it moved. */
  function giveBack(
    onSeatId: string,
    toId: string,
    toLabel: string,
    cents: number,
  ) {
    void run(
      () =>
        refund({
          billId,
          participantId: onSeatId as Id<'participants'>,
          toParticipantId: toId as Id<'participants'>,
          amountCents: cents,
        }),
      `Върнати ${formatEur(cents)} на ${toLabel}`,
    )
  }

  /** „Задръж ги“: the person leaves the overpay with the Host. */
  function keepIt(
    onSeatId: string,
    toId: string,
    toLabel: string,
    cents: number,
  ) {
    void run(
      () =>
        keep({
          billId,
          participantId: onSeatId as Id<'participants'>,
          toParticipantId: toId as Id<'participants'>,
          amountCents: cents,
        }),
      `${toLabel} остави ${formatEur(cents)} у теб`,
    )
  }

  /** „Върнах ги“ and „Задръж ги“ for one open overpay. */
  const moneyBackButtons = (
    onSeatId: string,
    toId: string,
    toLabel: string,
    cents: number,
  ) =>
    readOnly ? null : (
      <span className="flex basis-full justify-end gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          aria-label={`Задръж ${formatEur(cents)} от ${toLabel}`}
          onClick={() => keepIt(onSeatId, toId, toLabel, cents)}
        >
          Задръж ги
        </Button>
        {gaveBackButton(onSeatId, toId, toLabel, cents)}
      </span>
    )

  const gaveBackButton = (
    onSeatId: string,
    toId: string,
    toLabel: string,
    cents: number,
  ) => (
    <Button
      type="button"
      variant="outline"
      size="sm"
      // Outlined for a moment when the close-blocked dialog leads here.
      className="shrink-0 data-[flash]:ring-2 data-[flash]:ring-stamp data-[flash]:ring-offset-2 data-[flash]:ring-offset-paper motion-safe:transition-shadow"
      disabled={busy}
      aria-label={`Върнах ${formatEur(cents)} на ${toLabel}`}
      {...{ [GIVE_BACK_ATTR]: true }}
      onClick={() => giveBack(onSeatId, toId, toLabel, cents)}
    >
      Върнах ги
    </Button>
  )

  async function remind() {
    const where = restaurantName.trim()
      ? `„${restaurantName.trim()}“`
      : 'сметката'
    const link = joinUrl ? ` Може да платиш от линка: ${joinUrl}` : ''
    try {
      const result = await shareOrCopyText(
        `Здрасти, ${seat.label}! За ${where} остава ${formatEur(remaining)}.${link}`,
        'Напомняне',
      )
      if (result === 'copied') toast.success('Напомнянето е копирано')
    } catch {
      // Cancelled share sheet.
    }
  }

  const paysForSelf = slip.pending?.payerId === seat.id
  const actions = readOnly ? null : status === 'pending' &&
    slip.pending &&
    paysForSelf ? (
    <Button
      type="button"
      disabled={busy}
      onClick={() =>
        void run(
          () => confirmRequest({ billId, requestId: slip.pending!.requestId }),
          `${seat.label}: платено`,
        )
      }
    >
      <CheckIcon className="size-4" strokeWidth={2.25} aria-hidden />
      Потвърди {formatEur(slip.pending.totalCents)}
    </Button>
  ) : status === 'owes' && big ? (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        aria-label={`Отбележи ${seat.label} като платил в брой`}
        onClick={() =>
          void run(
            () =>
              addPayment({
                billId,
                participantId,
                amountCents: remaining,
                note: 'В брой',
              }),
            `${seat.label}: платено`,
          )
        }
      >
        <BanknoteIcon className="size-4" strokeWidth={1.75} aria-hidden />В брой
      </Button>
      <Button type="button" variant="secondary" onClick={() => void remind()}>
        <BellIcon className="size-4" strokeWidth={1.75} aria-hidden />
        Напомни
      </Button>
    </>
  ) : null
  const undoLink = (
    kind: 'payment' | 'refund' | 'kept',
    onSeatId: string = seat.id,
  ) => (
    <button
      type="button"
      className="min-h-11 px-1 text-[11px] text-ink-muted underline decoration-dotted decoration-2 underline-offset-4"
      disabled={busy}
      onClick={() => void undoWithConfirm(kind, onSeatId)}
    >
      {UNDO_LABEL[kind]}
    </button>
  )
  const undoButton = undo ? undoLink(undo) : null

  return (
    <div className={cn('py-3', big && 'py-4')}>
      <div className="flex items-center gap-3">
        <SeatAvatar seat={seat} size={big ? 'md' : 'sm'} />
        <button
          type="button"
          onClick={onOpen}
          className="min-w-0 flex-1 text-left"
          aria-label={`Разбивка за ${seat.label}`}
        >
          <span className="flex items-baseline gap-2">
            <span className="truncate font-semibold">{seat.label}</span>
            {status === 'host' ? (
              <span className="text-[11px] text-ink-muted">домакин</span>
            ) : null}
          </span>
          <span className="block text-[11px] leading-snug text-ink-muted">
            {status === 'pending' && slip.pending
              ? paysForSelf
                ? `отбеляза превод ${formatEur(slip.pending.totalCents)}`
                : `плаща ${slip.pending.payerLabel}`
              : hasMoneyBack && status !== 'host'
                ? `платени ${formatEur(totals.paidCents)}, дял ${formatEur(totals.owedCents)}`
                : status === 'paid'
                  ? `платени ${formatEur(totals.paidCents)}`
                  : status === 'host'
                    ? `твой дял ${formatEur(totals.owedCents)}`
                    : totals.owedCents > 0
                      ? slip.units > 0
                        ? `${slip.units} бр., дял ${formatEur(totals.owedCents)}`
                        : `още нищо, бакшиш ${formatEur(totals.owedCents)}`
                      : 'още нищо не е отбелязал'}
          </span>
          {sentNote && status !== 'pending' && status !== 'host' ? (
            <span
              className="block text-[11px] leading-snug text-ink-muted"
              data-testid="slip-sent"
            >
              {sentNote}
            </span>
          ) : null}
        </button>
        <div className="relative flex min-h-9 shrink-0 items-center justify-end">
          {status === 'owes' ? (
            <span
              className={cn(
                'font-display font-bold',
                big ? 'text-[18px]' : 'text-[14px]',
              )}
            >
              {formatEur(remaining)}
            </span>
          ) : null}
          {status === 'host' ? (
            <span className="text-[12px] text-ink-muted">не дължи</span>
          ) : null}
          <AnimatePresence initial={false}>
            {status === 'paid' ? (
              <Stamp key="paid" className={big ? 'text-[16px]' : 'text-[12px]'}>
                Платено
              </Stamp>
            ) : null}
            {status === 'pending' ? (
              <Stamp
                key="wait"
                kind="wait"
                className={big ? 'text-[14px]' : 'text-[11px]'}
              >
                Чака
              </Stamp>
            ) : null}
          </AnimatePresence>
        </div>
      </div>
      {showMoneyLines ? (
        <ul className="mt-1.5 space-y-1.5">
          {slip.moneyBack.open.map((line) =>
            line.onSenderSlip ? (
              <li
                key={`open-${line.toId}`}
                className="flex items-start gap-1.5 text-[12px] leading-snug text-ink-muted"
                data-testid="slip-overpaid-note"
              >
                <Undo2Icon
                  className="mt-px size-3.5 shrink-0"
                  strokeWidth={2}
                  aria-hidden
                />
                <span>
                  {line.toLabel} даде {formatEur(line.cents)} повече за{' '}
                  {seat.label}. Връщаш ги на {line.toLabel}.
                </span>
              </li>
            ) : (
              <li
                key={`open-${line.toId}`}
                className="flex flex-wrap items-start gap-1.5 text-[12px] leading-snug"
                data-testid="slip-overpaid"
              >
                <Undo2Icon
                  className="mt-px size-3.5 shrink-0 text-stamp"
                  strokeWidth={2}
                  aria-hidden
                />
                <b className="min-w-0 flex-1 text-stamp">
                  {line.toId === seat.id
                    ? `${seat.label} даде ${formatEur(line.cents)} повече.`
                    : `${line.toLabel} даде ${formatEur(line.cents)} повече за ${seat.label}.`}
                </b>
                {moneyBackButtons(seat.id, line.toId, line.toLabel, line.cents)}
              </li>
            ),
          )}
          {slip.waitingForMe.map((line) => (
            <li
              key={`waiting-${line.onSeatId}`}
              className="flex flex-wrap items-start gap-1.5 text-[12px] leading-snug"
              data-testid="slip-waiting-back"
            >
              <Undo2Icon
                className="mt-px size-3.5 shrink-0 text-stamp"
                strokeWidth={2}
                aria-hidden
              />
              <b className="min-w-0 flex-1 text-stamp">
                {seat.label} даде {formatEur(line.cents)} повече за{' '}
                {line.onSeatLabel}.
              </b>
              {moneyBackButtons(line.onSeatId, seat.id, seat.label, line.cents)}
            </li>
          ))}
          {slip.moneyBack.returned.map((line) => (
            <li
              key={`returned-${line.toId}`}
              className="flex items-start gap-1.5 text-[12px] leading-snug text-ink-muted"
              data-testid="slip-returned"
            >
              <CheckIcon
                className="mt-px size-3.5 shrink-0"
                strokeWidth={2}
                aria-hidden
              />
              <span>
                Върнати {formatEur(line.cents)} на {line.toLabel}.
              </span>
            </li>
          ))}
          {slip.settledForMe.map((line) => (
            <li
              key={`settled-${line.kind}-${line.onSeatId}`}
              className="flex flex-wrap items-start gap-1.5 text-[12px] leading-snug text-ink-muted"
              data-testid="slip-settled-for-me"
            >
              <CheckIcon
                className="mt-px size-3.5 shrink-0"
                strokeWidth={2}
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                {line.kind === 'refund'
                  ? `Върнати ${formatEur(line.cents)} на ${seat.label} (за ${line.onSeatLabel}).`
                  : `${seat.label} остави ${formatEur(line.cents)} у теб (за ${line.onSeatLabel}).`}
              </span>
              {canUndo && line.undoable ? (
                <span className="-my-2 flex basis-full justify-end">
                  {undoLink(line.kind, line.onSeatId)}
                </span>
              ) : null}
            </li>
          ))}
          {slip.moneyBack.kept.map((line) => (
            <li
              key={`kept-${line.toId}`}
              className="flex items-start gap-1.5 text-[12px] leading-snug text-ink-muted"
              data-testid="slip-kept"
            >
              <CheckIcon
                className="mt-px size-3.5 shrink-0"
                strokeWidth={2}
                aria-hidden
              />
              <span>
                {line.toLabel} остави {formatEur(line.cents)} у теб.
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {actions || undoButton ? (
        <div className="mt-2 flex flex-wrap justify-end gap-1.5">
          {actions}
          {undoButton}
        </div>
      ) : null}
    </div>
  )
}

/** Slips continuing the receipt on phones: perforation, then each person. */
export function SlipStack(props: {
  billId: Id<'bills'>
  slips: HostSlipModel[]
  big: boolean
  readOnly: boolean
  restaurantName: string
  joinUrl: string | null
  onOpen: (seatId: string) => void
}) {
  return (
    <div>
      {sortSlips(props.slips).map((slip) => (
        <div key={slip.seat.id} className="slip -mt-px px-4 sm:px-6">
          <Perforation className="-mx-4 sm:-mx-6" />
          <HostSlip
            billId={props.billId}
            slip={slip}
            big={props.big}
            readOnly={props.readOnly}
            restaurantName={props.restaurantName}
            joinUrl={props.joinUrl}
            onOpen={() => props.onOpen(slip.seat.id)}
          />
        </div>
      ))}
    </div>
  )
}
