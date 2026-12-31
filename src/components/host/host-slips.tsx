import { AnimatePresence } from 'motion/react'
import { useMutation } from 'convex/react'
import { useState } from 'react'
import { BellIcon, CheckIcon, Undo2Icon } from 'lucide-react'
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
import { getRefundUndoCopy } from '#/lib/destructive-action-copy.ts'
import { HOST_SLIP_COPY as C, overpayForWhom } from '#/lib/money-back-copy.ts'
import { cn } from '#/lib/utils.ts'
import type { ParticipantTotals } from '../../../shared/bill-calculations.ts'
import type { SeatStatus } from '../../../shared/live-receipt.ts'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'

/** Part of a person's overpay, on the seat it sits on. */
interface SeatPart {
  seatId: string
  seatLabel: string
  cents: number
}

/** One person's slip as the Host sees it. */
export interface HostSlipModel {
  seat: Seat
  status: SeatStatus
  totals: ParticipantTotals
  units: number
  /** Every payment the seat got, before refunds. */
  paidCents: number
  /** Who paid this seat, when it was all one other person's money. */
  paidByLabel: string | null
  /** What this person sent, for their own seat and for others, less refunds. */
  sentCents: number
  /**
   * This person's own overpay across the bill, seat by seat: the sum gets one
   * „Върнах ги“ here, and once given back, one „Отмени връщането“.
   */
  myMoneyBack: {
    open: SeatPart[]
    returned: SeatPart[]
    /** The newest „Върнах ги“ to them: what its undo takes back. */
    newestRefundCents: number
  } | null
  /** Someone else's money on this seat: a grey note, their Slip acts. */
  othersOnMe: Array<{
    toId: string
    fromLabel: string
    cents: number
    state: 'open' | 'returned'
  }>
  /** Awaiting the Host: the request and what it covers. */
  pending: {
    requestId: Id<'combinedPaymentRequests'>
    totalCents: number
    /** Who sent the transfer; a Covered seat's slip points at them. */
    payerId: string
    payerLabel: string
    cash?: true
  } | null
}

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

/** A person's overpay summed, with whose seats it sits on. */
function moneyBackLine(
  seatId: string,
  parts: readonly SeatPart[],
): { cents: number; whom: string | null } {
  return {
    cents: parts.reduce((sum, part) => sum + part.cents, 0),
    whom: overpayForWhom({
      self: parts.some((part) => part.seatId === seatId),
      others: parts
        .filter((part) => part.seatId !== seatId)
        .map((part) => part.seatLabel),
    }),
  }
}

/** The subtitle under the name: one figure per entry, never split. */
function slipSubtitle(
  slip: Pick<
    HostSlipModel,
    | 'seat'
    | 'status'
    | 'totals'
    | 'units'
    | 'pending'
    | 'myMoneyBack'
    | 'paidCents'
    | 'paidByLabel'
  >,
): string[] {
  const { status, totals, pending } = slip
  if (status === 'pending' && pending) {
    return [
      pending.payerId === slip.seat.id
        ? (pending.cash ? C.cashPromised : C.transferMarked)(
            formatEur(pending.totalCents),
          )
        : C.paysOther(pending.payerLabel),
    ]
  }
  if (status === 'host') return [C.hostShare(formatEur(totals.owedCents))]
  if (status === 'paid') {
    // Net of refunds; the Share beside it only while money is to go back.
    const paid = slip.paidByLabel
      ? C.paidBy(slip.paidByLabel, formatEur(totals.paidCents))
      : C.paid(formatEur(totals.paidCents))
    return slip.myMoneyBack?.open.length && totals.owedCents > 0
      ? [paid, C.share(formatEur(totals.owedCents))]
      : [paid]
  }
  // Share 0 and its money all went back: the notes below say it all.
  if (totals.owedCents === 0 && slip.paidCents > 0) return []
  // A discount can take a Share down to 0 with Units on it.
  if (totals.owedCents === 0 && slip.units === 0) return [C.nothingYet]
  return slip.units > 0
    ? [C.units(slip.units), C.share(formatEur(totals.owedCents))]
    : [C.tipOnly(formatEur(totals.owedCents))]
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
  const addPayment = useMutation(api.payments.add)
  const refund = useMutation(api.payments.refund)
  const undoRefund = useMutation(api.payments.undoRefund)
  const { confirm } = useConfirmAction()
  const [busy, setBusy] = useState(false)
  const { seat, status, totals } = slip
  const remaining = Math.max(0, totals.balanceCents)
  const participantId = seat.id as Id<'participants'>
  const open = slip.myMoneyBack?.open.length
    ? moneyBackLine(seat.id, slip.myMoneyBack.open)
    : null
  const returned = slip.myMoneyBack?.returned.length
    ? moneyBackLine(seat.id, slip.myMoneyBack.returned)
    : null
  const canUndo = big && !readOnly
  // A Share of 0 on a seat that got money (now given back, or a few cents
  // of rounding): nothing owed.
  const owesNothing =
    (status === 'paid' || status === 'empty') &&
    totals.owedCents === 0 &&
    slip.paidCents > 0
  // Paid for others too: what they sent net of refunds, on a line of its own,
  // unless the red overpay line already explains the gap. Once the refund
  // takes back what they paid for others, the line goes.
  const gaveInAll =
    slip.sentCents > slip.paidCents &&
    !open &&
    status !== 'pending' &&
    status !== 'host'
      ? C.gaveInAll(formatEur(slip.sentCents))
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

  async function undoGiveBack() {
    if (!(await confirm(getRefundUndoCopy()))) return
    await run(
      () => undoRefund({ billId, toParticipantId: participantId }),
      C.refundUndone,
    )
  }

  async function remind() {
    const where = restaurantName.trim()
      ? `„${restaurantName.trim()}“`
      : 'сметката'
    try {
      const result = await shareOrCopyText(
        C.remindText(seat.label, where, formatEur(remaining), joinUrl ?? ''),
        C.remindTitle,
      )
      if (result === 'copied') toast.success(C.remindCopied)
    } catch (error) {
      // The Host closed the share sheet.
      if (error instanceof Error && error.name === 'AbortError') return
      toast.error('Неуспешно копиране')
    }
  }

  // A Sent transfer is confirmed from the banner in the dock, which shows it in
  // every phase and also holds „Не виждам превода“: one „Потвърди“ per transfer.
  const actions = readOnly ? null : status === 'owes' && big ? (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        aria-label={C.receivedAria(seat.label)}
        onClick={() =>
          void run(
            () =>
              addPayment({
                billId,
                participantId,
                amountCents: remaining,
                note: C.receivedNote,
              }),
            C.paidToast(seat.label),
          )
        }
      >
        <CheckIcon className="size-4" strokeWidth={1.75} aria-hidden />
        {C.received}
      </Button>
      <Button type="button" variant="secondary" onClick={() => void remind()}>
        <BellIcon className="size-4" strokeWidth={1.75} aria-hidden />
        {C.remind}
      </Button>
    </>
  ) : null

  const notes = slip.othersOnMe
  const showMoneyLines = open || returned || notes.length > 0

  return (
    <div className={cn('py-3', big && 'py-4')}>
      <div className="flex items-center gap-3">
        <SeatAvatar seat={seat} size={big ? 'md' : 'sm'} />
        <button
          type="button"
          onClick={onOpen}
          className="min-h-11 min-w-0 flex-1 text-left"
          aria-label={C.breakdownAria(seat.label)}
        >
          <span className="flex items-baseline gap-2">
            <span className="truncate font-semibold">{seat.label}</span>
            {status === 'host' ? (
              <span className="text-[11px] text-ink-muted">{C.host}</span>
            ) : null}
          </span>
          <span
            className="block text-[11px] leading-snug text-ink-muted"
            data-testid="slip-subtitle"
          >
            {slipSubtitle(slip).map((part, index) => (
              <span key={part}>
                {index > 0 ? ', ' : null}
                {/* Drops to its own line, then wraps: never under the stamp. */}
                <span className="inline-block">{part}</span>
              </span>
            ))}
          </span>
          {gaveInAll ? (
            <span
              className="block pr-2 text-[11px] leading-snug text-ink-muted"
              data-testid="slip-sent"
            >
              {gaveInAll}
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
          {owesNothing ? (
            <span
              className="text-[12px] text-ink-muted"
              data-testid="slip-owes-nothing"
            >
              {C.owesNothing}
            </span>
          ) : null}
          <AnimatePresence initial={false}>
            {status === 'paid' && !owesNothing ? (
              <Stamp
                key="paid"
                className={
                  big ? 'text-[16px] max-[359px]:text-[13px]' : 'text-[12px]'
                }
              >
                {C.paidStamp}
              </Stamp>
            ) : null}
            {status === 'pending' ? (
              <Stamp
                key="wait"
                kind="wait"
                className={big ? 'text-[14px]' : 'text-[11px]'}
              >
                {C.waitStamp}
              </Stamp>
            ) : null}
          </AnimatePresence>
        </div>
      </div>
      {/* Confirming a waiting transfer comes first, above any overpay. */}
      {actions ? (
        <div className="mt-2 flex flex-wrap justify-end gap-1.5">{actions}</div>
      ) : null}
      {showMoneyLines ? (
        <ul className="mt-1.5 space-y-1.5">
          {open ? (
            <li
              className="flex flex-wrap items-start gap-1.5 text-[12px] leading-snug"
              data-testid="slip-overpaid"
            >
              <Undo2Icon
                className="mt-px size-3.5 shrink-0 text-stamp"
                strokeWidth={2}
                aria-hidden
              />
              <b className="min-w-0 flex-1 text-stamp">
                {C.overpaid(seat.label, formatEur(open.cents), open.whom)}
              </b>
              {readOnly ? null : (
                <span className="flex basis-full justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    // Outlined for a moment when the close dialog leads here.
                    className="shrink-0 data-[flash]:ring-2 data-[flash]:ring-stamp data-[flash]:ring-offset-2 data-[flash]:ring-offset-paper motion-safe:transition-shadow"
                    disabled={busy}
                    aria-label={C.gaveBackAria(
                      formatEur(open.cents),
                      seat.label,
                    )}
                    {...{ [GIVE_BACK_ATTR]: true }}
                    onClick={() =>
                      void run(
                        () =>
                          refund({
                            billId,
                            toParticipantId: participantId,
                            amountCents: open.cents,
                          }),
                        C.gaveBackToast(formatEur(open.cents), seat.label),
                      )
                    }
                  >
                    {C.gaveBack}
                  </Button>
                </span>
              )}
            </li>
          ) : null}
          {returned ? (
            <li
              className="flex flex-wrap items-start gap-1.5 text-[12px] leading-snug text-ink-muted"
              data-testid="slip-returned"
            >
              <CheckIcon
                className="mt-px size-3.5 shrink-0"
                strokeWidth={2}
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                {C.returned(
                  formatEur(returned.cents),
                  seat.label,
                  returned.whom,
                )}
              </span>
              {canUndo ? (
                <span className="-my-2 flex basis-full justify-end">
                  <button
                    type="button"
                    className="min-h-11 px-1 text-[11px] text-ink-muted underline decoration-dotted decoration-2 underline-offset-4"
                    disabled={busy}
                    onClick={() => void undoGiveBack()}
                  >
                    {C.undoRefund(
                      formatEur(slip.myMoneyBack?.newestRefundCents ?? 0),
                    )}
                  </button>
                </span>
              ) : null}
            </li>
          ) : null}
          {notes.map((note) => (
            <li
              key={`${note.state}-${note.toId}`}
              className="flex items-start gap-1.5 text-[12px] leading-snug text-ink-muted"
              data-testid={
                note.state === 'open'
                  ? 'slip-overpaid-note'
                  : 'slip-returned-note'
              }
            >
              {note.state === 'open' ? (
                <Undo2Icon
                  className="mt-px size-3.5 shrink-0"
                  strokeWidth={2}
                  aria-hidden
                />
              ) : (
                <CheckIcon
                  className="mt-px size-3.5 shrink-0"
                  strokeWidth={2}
                  aria-hidden
                />
              )}
              <span>
                {note.state === 'open'
                  ? C.coveredOverpaid(note.fromLabel, seat.label)
                  : C.coveredReturned(note.fromLabel)}
              </span>
            </li>
          ))}
        </ul>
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
