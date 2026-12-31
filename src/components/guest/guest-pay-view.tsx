import { useCanGoBack, useNavigate, useRouter } from '@tanstack/react-router'
import { AnimatePresence, motion } from 'motion/react'
import { useState } from 'react'
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  BanknoteIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  SendIcon,
} from 'lucide-react'
import { CombinedCoverNotice } from '#/components/bills/combined-cover-notice.tsx'
import {
  LostPaymentNotices,
  OverpaidNote,
  ReturnedNote,
  TransferRejectedNotice,
  TransferWaitingNote,
} from '#/components/guest/guest-money-notes.tsx'
import { moneyBackForPhone, settledBigNumber } from '#/lib/guest-money-back.ts'
import { BillHeaderSlot } from '#/components/layout/bill-header-title.tsx'
import { Perforation } from '#/components/receipt/paper.tsx'
import {
  ReceiptLoading,
  ReceiptMessage,
} from '#/components/receipt/receipt-states.tsx'
import { SeatsProvider } from '#/components/receipt/seats.tsx'
import { ShareLines } from '#/components/receipt/share-lines.tsx'
import { Stamp } from '#/components/receipt/stamp.tsx'
import { Timeline } from '#/components/receipt/timeline.tsx'
import { Button } from '#/components/ui/button.tsx'
import { useGuestPayment } from '#/hooks/use-guest-payment.ts'
import type { GuestTransfers } from '#/hooks/use-guest-transfers.ts'
import type { SessionCheck } from '#/hooks/use-guest-session-heartbeat.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { PAY_COPY } from '#/lib/pay-copy.ts'
import { joinLabels } from '#/lib/participant-labels.ts'
import { cn } from '#/lib/utils.ts'
import { useGuestLiveReceipt } from '#/hooks/use-guest-live-receipt.ts'
import type { FunctionReturnType } from 'convex/server'
import type { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { formatIbanGroups } from '../../../shared/payment-settings-schema.ts'

type GuestBillData = NonNullable<
  FunctionReturnType<typeof api.bills.getForGuest>
>

type ActiveSeats = FunctionReturnType<
  typeof api.guestSessions.listActiveForBill
>

export interface GuestPayViewProps {
  billId: Id<'bills'>
  shareToken: string
  sessionToken: string
  data: GuestBillData
  payerId: Id<'participants'>
  mySeatIds: Id<'participants'>[]
  activeSeats: ActiveSeats | undefined
  labels: Record<string, string>
  readOnly: boolean
  /** The server confirmed lately that this phone still holds its seat. */
  sessionCheck: SessionCheck
  pendingCover: { payerName: string; coveredAmountCents: number } | null
  heldElsewhereIds: string[]
  transfers: GuestTransfers
}

/**
 * The slip the guest tore off the receipt: the amount first, then Revolut,
 * IBAN or cash. Opening Revolut, copying the IBAN or „Ще дам в брой“ records
 * the payment; the Host confirms it and the slip gets its „Платено“ stamp.
 */
export function GuestPayView({
  billId,
  shareToken,
  sessionToken,
  data,
  payerId,
  mySeatIds,
  activeSeats,
  labels,
  readOnly,
  sessionCheck,
  pendingCover,
  heldElsewhereIds,
  transfers,
}: GuestPayViewProps) {
  const navigate = useNavigate()
  const router = useRouter()
  const canGoBack = useCanGoBack()
  const [showLines, setShowLines] = useState(false)
  const payment = useGuestPayment({
    billId,
    shareToken,
    sessionToken,
    payerId,
    coveredSeatIds: mySeatIds.filter((id) => id !== payerId),
    balances: data.participantBalances,
    labels,
    restaurantName: data.bill.restaurantName,
    locked: readOnly || pendingCover !== null,
    heldElsewhereIds,
    waitingSeatIds: data.waitingTransferSeatIds,
    transfers,
  })

  const receipt = useGuestLiveReceipt(data, activeSeats)
  const { freeUnits } = receipt
  const owed = mySeatIds.reduce(
    (sum, id) => sum + (receipt.seat(id)?.owedCents ?? 0),
    0,
  )
  const remaining = mySeatIds.reduce(
    (sum, id) => sum + payment.remainingOf(id),
    0,
  )
  // The server shows this phone only the overpay that goes back to it.
  const { overpaidCents, returnedCents, overpaid } = moneyBackForPhone(
    receipt.seats,
    payerId,
  )
  const moneyMoved = overpaidCents > 0 || returnedCents > 0
  const nothingClaimed = owed === 0 && !moneyMoved
  const settled = remaining === 0 && (owed > 0 || moneyMoved)
  const pending = payment.transferInitiated
  const cash = payment.cashPromised
  const undelivered = readOnly || settled ? null : payment.undelivered
  /** Marked as a transfer: the bank app may still need its details again. */
  const bankAppMayAsk = !cash && payment.hasIban
  const stamped = settled || pending
  const waiting = !readOnly && !settled && payment.waitingIds.length > 0
  const seatNames = mySeatIds.map((id) =>
    id === payerId ? 'теб' : (labels[id] ?? 'Участник'),
  )
  // Another seat stays in the header only while it owes something or still
  // holds this phone's money; once that went back it is just „за теб“.
  const headerNames = seatNames.filter((_, index) => {
    const id = mySeatIds[index]
    const seat = receipt.seat(id)
    return (
      id === payerId ||
      (seat?.owedCents ?? 0) > 0 ||
      (seat?.overpaidCents ?? 0) > 0
    )
  })
  const hostName = data.hostParticipantId
    ? (labels[data.hostParticipantId] ?? 'Домакинът')
    : 'Домакинът'
  const settledNumber = settled
    ? settledBigNumber({
        sentByMeCents: data.sentByMeCents,
        returnedCents,
        seats: mySeatIds.map((id, index) => ({
          name: seatNames[index],
          owedCents: receipt.seat(id)?.owedCents ?? 0,
        })),
      })
    : null
  const bigLabel = settledNumber
    ? settledNumber.label
    : pending || undelivered
      ? cash
        ? PAY_COPY.cashLabel
        : PAY_COPY.transferLabel
      : readOnly
        ? 'Твоят дял'
        : waiting
          ? 'Още не е потвърдено'
          : 'За плащане'

  function backToReceipt() {
    // The slip was torn off the receipt: step back to it rather than stacking
    // another claim entry, so the phone's Back button then leaves the bill.
    if (canGoBack && router.state.location.state.fromReceipt) {
      router.history.back()
      return
    }
    void navigate({
      to: '/bills/$billId/claim',
      params: { billId },
      search: { t: shareToken },
      replace: true,
    })
  }

  // No amount to pay before the seat is known to be still this phone's, nor
  // before it is known whether a transfer is already on its way. A sent one
  // stays in view (the bank app may need its details again), and so do one the
  // Host has not heard of and a paid Slip: none of them asks for money.
  if (!readOnly && !pending && !undelivered && !settled) {
    if (sessionCheck === 'unconfirmed') {
      return <PayWaitsForConnection onBack={backToReceipt} />
    }
    if (sessionCheck === 'checking' || !payment.pendingLoaded) {
      return <ReceiptLoading />
    }
  }

  return (
    <SeatsProvider
      participants={data.participants}
      hostParticipantId={data.hostParticipantId}
    >
      <BillHeaderSlot>
        <Timeline phase="settle" final={readOnly} />
      </BillHeaderSlot>
      <div className="mx-auto w-full max-w-[460px] px-3 pt-3 pb-24 max-sm:overflow-x-clip sm:pt-8">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="mb-3"
          onClick={backToReceipt}
        >
          <ArrowLeftIcon className="size-4" strokeWidth={1.75} aria-hidden />
          Обратно към бележката
        </Button>

        <div className="mb-4 space-y-2 empty:hidden">
          <LostPaymentNotices
            payments={transfers}
            closed={readOnly}
            hostName={hostName}
          />
        </div>
        {!readOnly ? (
          <div className="mb-4 empty:hidden">
            <TransferRejectedNotice
              billId={billId}
              sessionToken={sessionToken}
              hostName={hostName}
            />
          </div>
        ) : null}
        {pendingCover ? (
          <div className="mb-4">
            <CombinedCoverNotice
              payerName={pendingCover.payerName}
              coveredAmountCents={pendingCover.coveredAmountCents}
            />
          </div>
        ) : null}

        <motion.div
          initial={{ y: 70, rotate: 4, opacity: 0 }}
          animate={{ y: 0, rotate: -1, opacity: 1 }}
          transition={{ type: 'spring', stiffness: 160, damping: 20 }}
          className="paper-shadow"
        >
          <div className="paper stub thermal relative px-5 pt-5 pb-6">
            <div className="flex items-baseline justify-between gap-3 text-[11px] text-ink-muted">
              <span className="min-w-0 truncate">
                {data.bill.restaurantName.trim() || 'Сметка'}
              </span>
              <span className="shrink-0">за {joinLabels(headerNames)}</span>
            </div>
            <Perforation className="-mx-5 my-2" />

            {/* With a stamp, the label goes under the number and the stamp
                sits in the row beside them (wrapping under when there is no
                room), so it never covers the number or the label. */}
            {stamped ? null : (
              <p className="text-[12px] text-ink-muted">{bigLabel}</p>
            )}
            <div
              className={cn(
                'flex flex-wrap items-center justify-between gap-x-3 gap-y-1',
                stamped ? 'mt-3' : 'mt-1',
              )}
            >
              <div className="min-w-0">
                <p
                  className="font-display text-[48px] leading-none font-extrabold tracking-[-0.03em] sm:text-[56px]"
                  data-testid="pay-total"
                >
                  {formatEur(
                    settledNumber
                      ? settledNumber.cents
                      : readOnly
                        ? owed
                        : payment.amountCents,
                  )}
                </p>
                {stamped ? (
                  <p
                    className="mt-1.5 text-[12px] text-ink-muted"
                    data-testid="pay-total-label"
                  >
                    {bigLabel}
                  </p>
                ) : null}
              </div>
              {!readOnly &&
              !settled &&
              !nothingClaimed &&
              !cash &&
              payment.hasIban &&
              payment.canCopyAmount ? (
                <Button
                  type="button"
                  variant="outline"
                  className="px-3 text-[12px]"
                  onClick={() => void payment.copyAmount()}
                >
                  <CopyIcon
                    className="size-3.5"
                    strokeWidth={1.75}
                    aria-hidden
                  />
                  Копирай сумата
                </Button>
              ) : null}
              {stamped ? (
                <div
                  className="pointer-events-none shrink-0 px-1 py-1"
                  data-testid="pay-stamp"
                >
                  {settled ? (
                    <Stamp key="paid" className="text-[18px]">
                      Платено
                    </Stamp>
                  ) : (
                    <Stamp key="wait" kind="wait" className="text-[16px]">
                      Чака
                    </Stamp>
                  )}
                </div>
              ) : null}
            </div>

            {/* Before everything else on the slip: with more people to pay for,
                or bank details, it would end up below the screen. */}
            {undelivered ? (
              <Undelivered
                payment={payment}
                hostName={hostName}
                refused={undelivered.refused}
                onRetry={undelivered.retry}
              />
            ) : null}

            {nothingClaimed ? (
              <div className="mt-4 space-y-3 text-[12px]">
                <p>Още нищо не е отбелязано.</p>
                <Button type="button" variant="outline" onClick={backToReceipt}>
                  Отбележи своето
                </Button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setShowLines((open) => !open)}
                  aria-expanded={showLines}
                  className="mt-3 flex min-h-11 items-center gap-1 text-[12px] font-semibold"
                >
                  Какво плащаш
                  <ChevronDownIcon
                    className={cn(
                      'size-4 transition-transform',
                      showLines && 'rotate-180',
                    )}
                    strokeWidth={1.75}
                    aria-hidden
                  />
                </button>
                <AnimatePresence initial={false}>
                  {showLines ? (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      className="overflow-hidden"
                    >
                      {mySeatIds.map((seatId) => (
                        <div key={seatId} className="pb-3">
                          {mySeatIds.length > 1 ? (
                            <p className="pt-1 pb-0.5 text-[12px] font-semibold">
                              {labels[seatId] ?? 'Участник'}
                            </p>
                          ) : null}
                          <ShareLines
                            breakdownInput={receipt.breakdownInput}
                            participantId={seatId}
                            labels={labels}
                          />
                        </div>
                      ))}
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </>
            )}

            {!readOnly &&
            freeUnits > 0 &&
            !settled &&
            !pending &&
            !undelivered ? (
              <p
                className="mt-2 flex items-start gap-2 text-[11px] leading-snug"
                data-testid="pay-free-units-warning"
              >
                <AlertTriangleIcon
                  className="mt-px size-3.5 shrink-0 text-stamp"
                  strokeWidth={2}
                  aria-hidden
                />
                {freeUnits}{' '}
                {freeUnits === 1
                  ? 'бройка още не е отбелязана'
                  : 'бройки още не са отбелязани'}{' '}
                от никого. Ако някоя е твоя, отбележи я преди да платиш.
              </p>
            ) : null}

            {!readOnly && !settled && !nothingClaimed ? (
              <>
                <Perforation className="-mx-5 my-3" />
                <PayFor
                  payment={payment}
                  payerId={payerId}
                  mySeatIds={mySeatIds}
                  labels={labels}
                />
              </>
            ) : null}

            {undelivered && !bankAppMayAsk ? null : (
              <Perforation className="-mx-5 my-3" />
            )}

            {settled ? (
              <div className="space-y-3 text-[12px]">
                {moneyMoved ? (
                  <>
                    <p className="leading-relaxed">
                      {hostName} потвърди плащането.
                    </p>
                    {overpaidCents > 0 ? (
                      <OverpaidNote items={overpaid} hostName={hostName} />
                    ) : null}
                    {returnedCents > 0 ? (
                      <ReturnedNote
                        cents={returnedCents}
                        sentCents={data.sentByMeCents}
                        settled={overpaidCents === 0}
                        hostName={hostName}
                      />
                    ) : null}
                  </>
                ) : (
                  <p className="leading-relaxed">
                    {hostName} потвърди плащането.
                    {/* Not while a notice above says to talk to the Host. */}
                    {transfers.lost.length > 0
                      ? null
                      : ' Сметката ти е чиста, можеш да затвориш страницата.'}
                  </p>
                )}
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={backToReceipt}
                >
                  Обратно към бележката
                </Button>
              </div>
            ) : readOnly ? (
              <p className="text-[12px] leading-relaxed">
                Сметката е приключена. Ако дължиш нещо, {hostName} ще ти пише.
              </p>
            ) : pending ? (
              <div className="space-y-4 text-[12px]">
                {bankAppMayAsk ? <BankDetails payment={payment} /> : null}
                <p className="leading-relaxed">
                  {payment.pendingStatusLabel}.{' '}
                  {cash ? PAY_COPY.cashNext(hostName) : PAY_COPY.next(hostName)}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  className="w-full text-[12px]"
                  onClick={() => void payment.cancelPending()}
                >
                  {cash ? PAY_COPY.cancelCash : PAY_COPY.cancelTransfer}
                </Button>
              </div>
            ) : undelivered ? (
              bankAppMayAsk ? (
                <BankDetails payment={payment} />
              ) : null
            ) : waiting ? (
              <TransferWaitingNote
                own={payment.waitingIds.includes(payerId)}
                names={payment.waitingIds.map((id) => labels[id] ?? 'Участник')}
                hostName={hostName}
              />
            ) : (
              <div className="space-y-4">
                {payment.revolutBlocked && payment.revolutUrl ? (
                  <RevolutLink payment={payment} url={payment.revolutUrl} />
                ) : payment.hasRevolut ? (
                  <Button
                    type="button"
                    size="lg"
                    className="min-h-14 w-full text-[15px]"
                    disabled={!payment.canPay || payment.busy}
                    onClick={payment.payWithRevolut}
                  >
                    <SendIcon
                      className="size-4"
                      strokeWidth={1.75}
                      aria-hidden
                    />
                    Плати с Revolut
                  </Button>
                ) : null}
                {payment.hasIban ? (
                  <div>
                    <p className="text-[11px] text-ink-muted">
                      {payment.hasRevolut
                        ? 'или по банков път'
                        : 'По банков път'}
                    </p>
                    <BankDetails payment={payment} />
                  </div>
                ) : null}
                {payment.settingsLoaded &&
                !payment.hasRevolut &&
                !payment.hasIban ? (
                  <p className="text-[12px] leading-relaxed">
                    {PAY_COPY.noDetails(hostName)}
                  </p>
                ) : payment.amountCents <= 0 ? (
                  <p className="text-[11px] text-ink-muted">
                    Няма оставащо за плащане.
                  </p>
                ) : null}
                {payment.settingsLoaded && payment.canPay ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    disabled={payment.busy}
                    onClick={payment.promiseCash}
                  >
                    <BanknoteIcon
                      className="size-4"
                      strokeWidth={1.75}
                      aria-hidden
                    />
                    {PAY_COPY.cash}
                  </Button>
                ) : null}
                {payment.amountCents > 0 ? (
                  <p className="text-[11px] leading-relaxed text-ink-muted">
                    После {hostName} потвърждава плащането.
                  </p>
                ) : null}
              </div>
            )}
          </div>
        </motion.div>
      </div>
    </SeatsProvider>
  )
}

/**
 * The browser blocked the Revolut window. A link the Guest taps themselves is
 * not a pop-up, so it goes through where `window.open` did not.
 */
function RevolutLink({
  payment,
  url,
}: {
  payment: ReturnType<typeof useGuestPayment>
  url: string
}) {
  const disabled = !payment.canPay || payment.busy
  return (
    <div role="alert" className="space-y-2">
      <p className="text-[12px] leading-relaxed">{PAY_COPY.revolutBlocked}</p>
      <Button
        asChild
        size="lg"
        className="min-h-14 w-full text-[15px] aria-disabled:pointer-events-none aria-disabled:opacity-45"
      >
        <a
          href={url}
          aria-disabled={disabled}
          target="_blank"
          rel="noreferrer"
          onClick={(event) => {
            if (disabled) event.preventDefault()
            else payment.followRevolutLink()
          }}
        >
          <SendIcon className="size-4" strokeWidth={1.75} aria-hidden />
          {PAY_COPY.revolutOpen}
        </a>
      </Button>
      <Button
        type="button"
        variant="outline"
        className="w-full"
        disabled={disabled}
        onClick={() => void payment.copyRevolutLink()}
      >
        <CopyIcon className="size-4" strokeWidth={1.75} aria-hidden />
        {PAY_COPY.revolutCopyLink}
      </Button>
    </div>
  )
}

/**
 * The payment is marked on this phone, but the Host's shows nothing yet: say
 * so plainly, since the Guest may already have paid.
 */
function Undelivered({
  payment,
  hostName,
  refused,
  onRetry,
}: {
  payment: ReturnType<typeof useGuestPayment>
  hostName: string
  /** The server's reason; without one it is only the connection. */
  refused: string | undefined
  onRetry: () => void
}) {
  const cash = payment.cashPromised
  return (
    <div
      className="mt-3 space-y-2.5 text-[12px]"
      data-testid="payment-undelivered"
    >
      <p
        role="status"
        className="border-l-[3px] border-stamp bg-paper-2 p-3 leading-relaxed"
      >
        {refused
          ? PAY_COPY.refused(hostName, refused, cash)
          : PAY_COPY.undelivered(hostName, cash)}
      </p>
      <Button
        type="button"
        // Refused again as long as the reason holds: nothing to push for.
        variant={refused ? 'outline' : 'default'}
        className="w-full"
        onClick={onRetry}
      >
        {PAY_COPY.retryNow}
      </Button>
      <Button
        type="button"
        variant="outline"
        className="w-full text-[12px]"
        onClick={() => void payment.cancelPending()}
      >
        {cash ? PAY_COPY.cancelCash : PAY_COPY.cancelTransfer}
      </Button>
    </div>
  )
}

/** IBAN, recipient and reason, each copied on its own for the bank's form. */
function BankDetails({
  payment,
}: {
  payment: ReturnType<typeof useGuestPayment>
}) {
  const { recipientName, paymentNote } = payment
  return (
    <div className="mt-1 space-y-1" data-testid="bank-details">
      <div className="flex items-center gap-2">
        {/* Groups of four, wrapping between groups; the copy stays raw. */}
        <span className="min-w-0 flex-1 text-[13px] font-semibold break-words">
          {formatIbanGroups(payment.iban)}
        </span>
        <Button
          type="button"
          variant="outline"
          className="shrink-0"
          disabled={!payment.canCopyIban || payment.busy}
          onClick={() => void payment.copyIban()}
        >
          <CopyIcon className="size-4" strokeWidth={1.75} aria-hidden />
          Копирай IBAN
        </Button>
      </div>
      {payment.copyFailed ? (
        <div role="alert" className="space-y-2 py-1 text-[12px]">
          <p className="leading-relaxed">
            {payment.canPay ? PAY_COPY.copyFailed : PAY_COPY.copyFailedSent}
          </p>
          {payment.canPay ? (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={payment.busy}
              onClick={payment.markTransfer}
            >
              {PAY_COPY.markTransfer}
            </Button>
          ) : null}
        </div>
      ) : null}
      {recipientName ? (
        <BankField
          label={PAY_COPY.recipient}
          value={recipientName}
          onCopy={() =>
            void payment.copyForBank(recipientName, PAY_COPY.recipientCopied)
          }
        />
      ) : null}
      {paymentNote ? (
        <BankField
          label={PAY_COPY.reason}
          value={paymentNote}
          onCopy={() =>
            void payment.copyForBank(paymentNote, PAY_COPY.reasonCopied)
          }
        />
      ) : null}
    </div>
  )
}

function BankField({
  label,
  value,
  onCopy,
}: {
  label: string
  value: string
  onCopy: () => void
}) {
  return (
    <div className="flex items-center gap-2 text-[12px]">
      <span className="min-w-0 flex-1 leading-snug break-words">
        <span className="block text-[11px] text-ink-muted">{label}</span>
        {value}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="shrink-0"
        aria-label={PAY_COPY.copyField(label)}
        onClick={onCopy}
      >
        <CopyIcon className="size-4" strokeWidth={1.75} aria-hidden />
      </Button>
    </div>
  )
}

/** „За кого плащаш“: own and Covered seats always, other guests optional. */
function PayFor({
  payment,
  payerId,
  mySeatIds,
  labels,
}: {
  payment: ReturnType<typeof useGuestPayment>
  payerId: string
  mySeatIds: string[]
  labels: Record<string, string>
}) {
  // Once sent, only who this payment is for: nobody can be added to it.
  const waiting =
    payment.transferInitiated ||
    payment.undelivered !== null ||
    payment.waitingIds.length > 0
  const extras = waiting
    ? payment.extraCandidates.filter((candidate) =>
        payment.coveredIds.includes(candidate.participantId),
      )
    : payment.extraCandidates

  return (
    <section aria-label="За кого плащаш" className="space-y-1">
      <p className="text-[12px] font-semibold">За кого плащаш</p>
      {mySeatIds.map((id) => (
        <PayForRow
          key={id}
          label={labels[id] ?? 'Участник'}
          hint={id === payerId ? 'ти' : 'от този телефон'}
          amountCents={payment.remainingOf(id)}
          selected
          locked
        />
      ))}
      {extras.length > 0 ? (
        <>
          {waiting ? null : (
            <p className="pt-2 text-[11px] text-ink-muted">
              Можеш да платиш и за:
            </p>
          )}
          {extras.map((candidate) => (
            <PayForRow
              key={candidate.participantId}
              label={labels[candidate.participantId] ?? candidate.name}
              amountCents={candidate.remainingCents}
              selected={payment.coveredIds.includes(candidate.participantId)}
              locked={payment.selectionLocked}
              onToggle={() => void payment.toggleExtra(candidate.participantId)}
            />
          ))}
        </>
      ) : null}
    </section>
  )
}

function PayForRow({
  label,
  hint,
  amountCents,
  selected,
  locked,
  onToggle,
}: {
  label: string
  hint?: string
  amountCents: number
  selected: boolean
  locked: boolean
  onToggle?: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={locked}
      onClick={onToggle}
      className={cn(
        'flex min-h-11 w-full items-center gap-2 text-left text-[12px]',
        locked && 'cursor-default',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'grid size-5 shrink-0 place-items-center rounded-[3px] border-2 border-ink',
          selected && 'bg-ink text-paper',
        )}
      >
        {selected ? <CheckIcon className="size-3.5" strokeWidth={3} /> : null}
      </span>
      <span className="min-w-0 truncate font-medium">{label}</span>
      {hint ? <span className="shrink-0 text-ink-muted">{hint}</span> : null}
      <span className="leader" aria-hidden />
      <span className="money shrink-0">{formatEur(amountCents)}</span>
    </button>
  )
}

/**
 * The phone lost the bill for longer than its seat is held: nothing to pay
 * until the server confirms the seat again, which it asks for by itself.
 */
function PayWaitsForConnection({ onBack }: { onBack: () => void }) {
  return (
    <>
      <BillHeaderSlot>
        <Timeline phase="settle" />
      </BillHeaderSlot>
      <ReceiptMessage
        title={PAY_COPY.waitsForConnection}
        action={
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={onBack}>
              <ArrowLeftIcon
                className="size-4"
                strokeWidth={1.75}
                aria-hidden
              />
              Обратно към бележката
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => window.location.reload()}
            >
              Презареди
            </Button>
          </div>
        }
      >
        <p role="status">{PAY_COPY.waitsForConnectionWhy}</p>
      </ReceiptMessage>
    </>
  )
}
